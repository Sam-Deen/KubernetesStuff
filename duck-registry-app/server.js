const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");
const { Pool } = require("pg");
const { initDatabase } = require("./db");

const PORT = Number(process.env.PORT) || 3000;
const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = Number(process.env.DB_PORT) || 5432;
const DB_USER = process.env.DB_USER || "duckuser";
const DB_PASSWORD = process.env.DB_PASSWORD || "duckpass";
const DB_NAME = process.env.DB_NAME || "duckdb";

const MAX_BATCH_REQUESTS = 50;

const HATCHERY_LABEL_SELECTOR = process.env.HATCHERY_LABEL_SELECTOR || "app=duck-hatchery";
const PICKUP_LABEL_SELECTOR = process.env.PICKUP_LABEL_SELECTOR || "app=duck-pickup";
const FUNERAL_LABEL_SELECTOR = process.env.FUNERAL_LABEL_SELECTOR || "app=duck-funeral";

const pool = new Pool({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME
});

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

function getK8sNamespace() {
    if (process.env.POD_NAMESPACE) {
        return process.env.POD_NAMESPACE;
    }

    const namespacePath = "/var/run/secrets/kubernetes.io/serviceaccount/namespace";
    try {
        return fs.readFileSync(namespacePath, "utf8").trim();
    } catch (error) {
        return "default";
    }
}

async function getPodCount(labelSelector) {
    const host = process.env.KUBERNETES_SERVICE_HOST;
    if (!host) {
        return null;
    }

    const tokenPath = "/var/run/secrets/kubernetes.io/serviceaccount/token";
    const caPath = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt";
    let token;
    let ca;

    try {
        token = fs.readFileSync(tokenPath, "utf8").trim();
    } catch (error) {
        return null;
    }

    try {
        ca = fs.readFileSync(caPath);
    } catch (error) {
        ca = null;
    }

    const namespace = getK8sNamespace();
    const requestPath = `/api/v1/namespaces/${namespace}/pods?labelSelector=${encodeURIComponent(labelSelector)}`;

    return new Promise((resolve) => {
        const options = {
            host,
            port: process.env.KUBERNETES_SERVICE_PORT || 443,
            path: requestPath,
            method: "GET",
            headers: {
                Authorization: `Bearer ${token}`
            }
        };

        if (ca) {
            options.ca = ca;
        }

        const request = https.request(options, (response) => {
            let data = "";
            response.on("data", (chunk) => {
                data += chunk;
            });
            response.on("end", () => {
                if (response.statusCode < 200 || response.statusCode >= 300) {
                    resolve(null);
                    return;
                }

                try {
                    const payload = JSON.parse(data);
                    resolve(Array.isArray(payload.items) ? payload.items.length : null);
                } catch (error) {
                    resolve(null);
                }
            });
        });

        request.on("error", () => resolve(null));
        request.end();
    });
}

async function createEggRequests(count) {
    const requestIds = [];
    const safeCount = Math.min(Math.floor(count), MAX_BATCH_REQUESTS);

    for (let i = 0; i < safeCount; i += 1) {
        const requestId = crypto.randomUUID();
        requestIds.push(requestId);
        await pool.query(
            "INSERT INTO duck_requests (id, status) VALUES ($1, 'queued_for_hatch');",
            [requestId]
        );
    }

    return requestIds;
}

async function getAutoHatchSettings() {
    const result = await pool.query(
        "SELECT enabled, interval_seconds, batch_size FROM auto_hatch_settings WHERE id = 1;"
    );

    if (result.rowCount === 0) {
        return { enabled: false, intervalSeconds: 30, batchSize: 3 };
    }

    return {
        enabled: result.rows[0].enabled,
        intervalSeconds: Number(result.rows[0].interval_seconds),
        batchSize: Number(result.rows[0].batch_size)
    };
}

async function updateAutoHatchSettings(payload) {
    const enabled = Boolean(payload.enabled);
    const intervalSeconds = Math.max(1, Math.floor(Number(payload.intervalSeconds) || 1));
    const batchSize = Math.max(1, Math.floor(Number(payload.batchSize) || 1));

    await pool.query(
        "UPDATE auto_hatch_settings SET enabled = $1, interval_seconds = $2, batch_size = $3, next_run_at = NOW() + ($2::int * INTERVAL '1 second'), updated_at = NOW() WHERE id = 1;",
        [enabled, intervalSeconds, batchSize]
    );

    return { enabled, intervalSeconds, batchSize };
}

app.get("/api", (req, res) => {
    res.json({
        service: "Government Department of Duck Registration",
        status: "quacking"
    });
});

app.get("/health", async (req, res) => {
    try {
        await pool.query("SELECT 1;");
        res.json({ ok: true });
    } catch (error) {
        res.status(500).json({ ok: false });
    }
});

app.post("/requests", async (req, res) => {
    const requestIds = await createEggRequests(1);
    res.status(202).json({ requestId: requestIds[0] });
});

app.post("/requests/batch", async (req, res) => {
    const count = Number(req.body?.count);
    if (!Number.isFinite(count) || count <= 0) {
        res.status(400).json({ error: "Count must be a positive number." });
        return;
    }

    const requestIds = await createEggRequests(count);
    res.status(202).json({ requestIds, requested: requestIds.length });
});

app.get("/requests/:id", async (req, res) => {
    const { id } = req.params;
    const result = await pool.query(
        "SELECT id, status, name, created_at, assigned_at, hatch_started_at, hatch_ready_at, hatched_at, alive_until, pickup_started_at, pickup_ready_at, pickup_done_at, funeral_started_at, funeral_ready_at, funeral_done_at FROM duck_requests WHERE id = $1;",
        [id]
    );

    if (result.rowCount === 0) {
        res.status(404).json({ error: "Request not found" });
        return;
    }

    res.json(result.rows[0]);
});

app.get("/ducks", async (req, res) => {
    const result = await pool.query(
        "SELECT id, name, status, expires_at FROM registry WHERE status = 'alive' ORDER BY expires_at ASC;"
    );

    res.json({ ducks: result.rows });
});

app.get("/events", async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT id, name, 'hatched' AS type, hatched_at AS occurred_at " +
            "FROM duck_requests " +
            "WHERE hatched_at IS NOT NULL AND name IS NOT NULL " +
            "UNION ALL " +
            "SELECT id, name, 'passed' AS type, funeral_done_at AS occurred_at " +
            "FROM duck_requests " +
            "WHERE funeral_done_at IS NOT NULL AND name IS NOT NULL " +
            "ORDER BY occurred_at DESC " +
            "LIMIT 30;"
        );

        res.json({ events: result.rows });
    } catch (error) {
        console.error("events failed", error);
        res.status(500).json({ error: "Failed to load events" });
    }
});

app.get("/stats", async (req, res) => {
    try {
        const counts = await pool.query(
            "SELECT " +
            "COUNT(*) FILTER (WHERE status = 'queued_for_hatch') AS queued_for_hatch, " +
            "COUNT(*) FILTER (WHERE status = 'hatching') AS hatching, " +
            "COUNT(*) FILTER (WHERE status = 'alive') AS alive, " +
            "COUNT(*) FILTER (WHERE status = 'alive' AND alive_until <= NOW()) AS ready_for_pickup, " +
            "COUNT(*) FILTER (WHERE status = 'picking_up') AS picking_up, " +
            "COUNT(*) FILTER (WHERE status = 'funeral_pending') AS funeral_pending, " +
            "COUNT(*) FILTER (WHERE status = 'funeral') AS funeral, " +
            "COUNT(*) FILTER (WHERE status = 'buried') AS buried " +
            "FROM duck_requests;"
        );
        const aliveStats = await pool.query(
            "SELECT COUNT(*) AS alive FROM registry WHERE status = 'alive';"
        );
        const [hatcheryPods, pickupPods, funeralPods] = await Promise.all([
            getPodCount(HATCHERY_LABEL_SELECTOR),
            getPodCount(PICKUP_LABEL_SELECTOR),
            getPodCount(FUNERAL_LABEL_SELECTOR)
        ]);

        res.json({
            queuedToBeBorn: Number(counts.rows[0].queued_for_hatch),
            hatching: Number(counts.rows[0].hatching),
            alive: Number(aliveStats.rows[0].alive),
            readyForPickup: Number(counts.rows[0].ready_for_pickup),
            pickingUp: Number(counts.rows[0].picking_up),
            pendingFuneral: Number(counts.rows[0].funeral_pending),
            funeral: Number(counts.rows[0].funeral),
            buried: Number(counts.rows[0].buried),
            hatcheryPods,
            pickupPods,
            funeralPods
        });
    } catch (error) {
        console.error("stats failed", error);
        res.status(500).json({ error: "Failed to load stats" });
    }
});

app.get("/auto-hatch", async (req, res) => {
    try {
        const settings = await getAutoHatchSettings();
        res.json(settings);
    } catch (error) {
        res.status(500).json({ error: "Failed to load auto hatch settings" });
    }
});

app.post("/auto-hatch", async (req, res) => {
    try {
        const settings = await updateAutoHatchSettings(req.body || {});
        res.json(settings);
    } catch (error) {
        res.status(500).json({ error: "Failed to update auto hatch settings" });
    }
});

async function start() {
    await initDatabase(pool);
    app.listen(PORT, () => {
        console.log(`Duck registry API listening on ${PORT}`);
    });
}

start().catch((error) => {
    console.error("Failed to start", error);
    process.exit(1);
});
