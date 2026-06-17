const { Pool } = require("pg");
const { initDatabase } = require("./db");

const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = Number(process.env.DB_PORT) || 5432;
const DB_USER = process.env.DB_USER || "duckuser";
const DB_PASSWORD = process.env.DB_PASSWORD || "duckpass";
const DB_NAME = process.env.DB_NAME || "duckdb";

const PICKUP_MIN_MS = 1000;
const PICKUP_MAX_MS = 3000;

const pool = new Pool({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME
});

let shuttingDown = false;

function requestShutdown(signal) {
    console.log(`${signal} received, pickup will stop after the current job`);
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

async function claimPickup() {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const request = await client.query(
            "SELECT id FROM duck_requests WHERE status = 'alive' AND alive_until <= NOW() ORDER BY alive_until ASC LIMIT 1 FOR UPDATE SKIP LOCKED;"
        );

        if (request.rowCount === 0) {
            await client.query("COMMIT");
            return null;
        }

        const requestId = request.rows[0].id;
        const pickupDelayMs = randomBetweenMs(PICKUP_MIN_MS, PICKUP_MAX_MS);
        await client.query(
            "UPDATE duck_requests SET status = 'picking_up', pickup_started_at = NOW(), pickup_ready_at = NOW() + ($1::int * INTERVAL '1 millisecond') WHERE id = $2;",
            [pickupDelayMs, requestId]
        );
        await client.query(
            "UPDATE registry SET status = 'picked_up' WHERE id = $1;",
            [requestId]
        );
        await client.query("COMMIT");

        return { id: requestId, pickupDelayMs };
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("claimPickup failed", error);
        return null;
    } finally {
        client.release();
    }
}

async function finishPickup(requestId) {
    const result = await pool.query(
        "UPDATE duck_requests SET status = 'funeral_pending', pickup_done_at = NOW() WHERE id = $1 AND status = 'picking_up';",
        [requestId]
    );

    return result.rowCount > 0;
}

async function finishReadyPickup() {
    const result = await pool.query(
        "SELECT id FROM duck_requests WHERE status = 'picking_up' AND pickup_ready_at <= NOW() ORDER BY pickup_ready_at ASC LIMIT 1;"
    );

    if (result.rowCount === 0) {
        return false;
    }

    return finishPickup(result.rows[0].id);
}

async function pickupLoop() {
    while (!shuttingDown) {
        if (await finishReadyPickup()) {
            continue;
        }

        const job = await claimPickup();
        if (!job) {
            await sleep(500);
            continue;
        }

        await sleep(job.pickupDelayMs);
        await finishPickup(job.id);
    }
}

async function start() {
    await initDatabase(pool);
    await pickupLoop();
    await pool.end();
}

start().catch((error) => {
    console.error("Pickup service failed to start", error);
    process.exit(1);
});
