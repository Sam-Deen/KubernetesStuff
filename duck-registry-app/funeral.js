const { Pool } = require("pg");
const { initDatabase } = require("./db");

const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = Number(process.env.DB_PORT) || 5432;
const DB_USER = process.env.DB_USER || "duckuser";
const DB_PASSWORD = process.env.DB_PASSWORD || "duckpass";
const DB_NAME = process.env.DB_NAME || "duckdb";

const FUNERAL_MIN_MS = 5000;
const FUNERAL_MAX_MS = 10000;

const pool = new Pool({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME
});

let shuttingDown = false;

function requestShutdown(signal) {
    console.log(`${signal} received, funeral will stop after the current job`);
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

async function claimFuneral() {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const request = await client.query(
            "SELECT id, name FROM duck_requests WHERE status = 'funeral_pending' ORDER BY pickup_done_at ASC NULLS LAST LIMIT 1 FOR UPDATE SKIP LOCKED;"
        );

        if (request.rowCount === 0) {
            await client.query("COMMIT");
            return null;
        }

        const requestId = request.rows[0].id;
        const funeralDelayMs = randomBetweenMs(FUNERAL_MIN_MS, FUNERAL_MAX_MS);
        await client.query(
            "UPDATE duck_requests SET status = 'funeral', funeral_started_at = NOW(), funeral_ready_at = NOW() + ($1::int * INTERVAL '1 millisecond') WHERE id = $2;",
            [funeralDelayMs, requestId]
        );
        await client.query("COMMIT");

        return { id: requestId, funeralDelayMs };
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("claimFuneral failed", error);
        return null;
    } finally {
        client.release();
    }
}

async function finishFuneral(requestId) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await client.query(
            "UPDATE duck_requests SET status = 'buried', funeral_done_at = NOW() WHERE id = $1 AND status = 'funeral' RETURNING name;",
            [requestId]
        );

        if (result.rowCount > 0) {
            await client.query("UPDATE duck_names SET in_use = FALSE WHERE name = $1;", [result.rows[0].name]);
            await client.query("UPDATE registry SET status = 'buried' WHERE id = $1;", [requestId]);
        }

        await client.query("COMMIT");
        return result.rowCount > 0;
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("finishFuneral failed", error);
        return false;
    } finally {
        client.release();
    }
}

async function finishReadyFuneral() {
    const result = await pool.query(
        "SELECT id FROM duck_requests WHERE status = 'funeral' AND funeral_ready_at <= NOW() ORDER BY funeral_ready_at ASC LIMIT 1;"
    );

    if (result.rowCount === 0) {
        return false;
    }

    return finishFuneral(result.rows[0].id);
}

async function funeralLoop() {
    while (!shuttingDown) {
        if (await finishReadyFuneral()) {
            continue;
        }

        const job = await claimFuneral();
        if (!job) {
            await sleep(500);
            continue;
        }

        await sleep(job.funeralDelayMs);
        await finishFuneral(job.id);
    }
}

async function start() {
    await initDatabase(pool);
    await funeralLoop();
    await pool.end();
}

start().catch((error) => {
    console.error("Funeral service failed to start", error);
    process.exit(1);
});
