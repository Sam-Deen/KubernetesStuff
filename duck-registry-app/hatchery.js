const crypto = require("crypto");
const { Pool } = require("pg");
const { initDatabase } = require("./db");

const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = Number(process.env.DB_PORT) || 5432;
const DB_USER = process.env.DB_USER || "duckuser";
const DB_PASSWORD = process.env.DB_PASSWORD || "duckpass";
const DB_NAME = process.env.DB_NAME || "duckdb";

const HATCH_MIN_MS = 5000;
const HATCH_MAX_MS = 10000;
const ALIVE_MIN_MS = 30000;
const ALIVE_MAX_MS = 90000;
const MAX_BATCH_REQUESTS = 50;

const pool = new Pool({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME
});

let shuttingDown = false;
let autoHatchRunning = false;

function requestShutdown(signal) {
    console.log(`${signal} received, hatchery will stop after the current job`);
    shuttingDown = true;
}

process.on("SIGTERM", () => requestShutdown("SIGTERM"));
process.on("SIGINT", () => requestShutdown("SIGINT"));

function randomBetweenMs(minMs, maxMs) {
    return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function claimHatchRequest() {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const request = await client.query(
            "SELECT id FROM duck_requests WHERE status = 'queued_for_hatch' ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED;"
        );

        if (request.rowCount === 0) {
            await client.query("COMMIT");
            return null;
        }

        const available = await client.query(
            "SELECT name FROM duck_names WHERE in_use = FALSE ORDER BY name ASC LIMIT 1 FOR UPDATE SKIP LOCKED;"
        );

        if (available.rowCount === 0) {
            await client.query("COMMIT");
            return null;
        }

        const requestId = request.rows[0].id;
        const name = available.rows[0].name;
        const hatchDelayMs = randomBetweenMs(HATCH_MIN_MS, HATCH_MAX_MS);

        await client.query("UPDATE duck_names SET in_use = TRUE WHERE name = $1;", [name]);
        await client.query(
            "UPDATE duck_requests SET status = 'hatching', name = $1, assigned_at = NOW(), hatch_started_at = NOW(), hatch_ready_at = NOW() + ($2::int * INTERVAL '1 millisecond') WHERE id = $3;",
            [name, hatchDelayMs, requestId]
        );
        await client.query("COMMIT");

        return { id: requestId, hatchDelayMs };
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("claimHatchRequest failed", error);
        return null;
    } finally {
        client.release();
    }
}

async function finishHatch(requestId) {
    const aliveDurationMs = randomBetweenMs(ALIVE_MIN_MS, ALIVE_MAX_MS);
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await client.query(
            "UPDATE duck_requests SET status = 'alive', hatched_at = NOW(), alive_until = NOW() + ($1::int * INTERVAL '1 millisecond') WHERE id = $2 AND status = 'hatching' RETURNING name, alive_until;",
            [aliveDurationMs, requestId]
        );

        if (result.rowCount > 0) {
            await client.query(
                "INSERT INTO registry (id, name, status, expires_at) VALUES ($1, $2, 'alive', $3) ON CONFLICT (id) DO UPDATE SET status = 'alive', expires_at = EXCLUDED.expires_at;",
                [requestId, result.rows[0].name, result.rows[0].alive_until]
            );
        }

        await client.query("COMMIT");
        return result.rowCount > 0;
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("finishHatch failed", error);
        return false;
    } finally {
        client.release();
    }
}

async function finishReadyHatch() {
    const result = await pool.query(
        "SELECT id FROM duck_requests WHERE status = 'hatching' AND hatch_ready_at <= NOW() ORDER BY hatch_ready_at ASC LIMIT 1;"
    );

    if (result.rowCount === 0) {
        return false;
    }

    return finishHatch(result.rows[0].id);
}

async function runAutoHatchTick() {
    if (shuttingDown || autoHatchRunning) {
        return;
    }

    autoHatchRunning = true;
    const client = await pool.connect();

    try {
        await client.query("BEGIN");
        const settings = await client.query(
            "SELECT enabled, interval_seconds, batch_size, next_run_at FROM auto_hatch_settings WHERE id = 1 FOR UPDATE;"
        );

        if (settings.rowCount === 0) {
            await client.query("COMMIT");
            return;
        }

        const row = settings.rows[0];
        const enabled = row.enabled;
        const intervalSeconds = Number(row.interval_seconds);
        const batchSize = Math.min(Number(row.batch_size), MAX_BATCH_REQUESTS);
        const nextRunAt = row.next_run_at ? new Date(row.next_run_at) : null;
        const now = new Date();

        if (!enabled || intervalSeconds <= 0 || batchSize <= 0) {
            await client.query("COMMIT");
            return;
        }

        if (nextRunAt && nextRunAt > now) {
            await client.query("COMMIT");
            return;
        }

        const requestIds = [];
        for (let i = 0; i < batchSize; i += 1) {
            const requestId = crypto.randomUUID();
            requestIds.push(requestId);
            await client.query(
                "INSERT INTO duck_requests (id, status) VALUES ($1, 'queued_for_hatch');",
                [requestId]
            );
        }

        await client.query(
            "UPDATE auto_hatch_settings SET next_run_at = NOW() + ($1::int * INTERVAL '1 second'), updated_at = NOW() WHERE id = 1;",
            [intervalSeconds]
        );
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("auto hatch tick failed", error);
    } finally {
        client.release();
        autoHatchRunning = false;
    }
}

async function hatchLoop() {
    while (!shuttingDown) {
        if (await finishReadyHatch()) {
            continue;
        }

        const job = await claimHatchRequest();
        if (!job) {
            await sleep(500);
            continue;
        }

        await sleep(job.hatchDelayMs);
        await finishHatch(job.id);
    }
}

async function start() {
    await initDatabase(pool);
    const autoHatchInterval = setInterval(runAutoHatchTick, 1000);
    await hatchLoop();
    clearInterval(autoHatchInterval);
    await pool.end();
}

start().catch((error) => {
    console.error("Hatchery failed to start", error);
    process.exit(1);
});
