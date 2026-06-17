const DUCK_NAMES = require("./duck-names");

const DEFAULT_AUTO_HATCH_ENABLED = process.env.AUTO_HATCH_ENABLED === "true";
const DEFAULT_AUTO_HATCH_INTERVAL_SECONDS = Number(process.env.AUTO_HATCH_INTERVAL_SEC) || 30;
const DEFAULT_AUTO_HATCH_BATCH_SIZE = Number(process.env.AUTO_HATCH_BATCH) || 3;

function getDefaultAutoHatchSettings() {
    const intervalSeconds = Math.max(1, Math.floor(DEFAULT_AUTO_HATCH_INTERVAL_SECONDS));
    const batchSize = Math.max(1, Math.floor(DEFAULT_AUTO_HATCH_BATCH_SIZE));

    return {
        enabled: DEFAULT_AUTO_HATCH_ENABLED,
        intervalSeconds,
        batchSize
    };
}

async function initDatabase(pool) {
    await pool.query(
        "CREATE TABLE IF NOT EXISTS duck_names (name TEXT PRIMARY KEY, in_use BOOLEAN NOT NULL DEFAULT FALSE);"
    );
    await pool.query(
        "CREATE TABLE IF NOT EXISTS duck_requests (" +
        "id UUID PRIMARY KEY, " +
        "status TEXT NOT NULL, " +
        "name TEXT NULL, " +
        "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), " +
        "assigned_at TIMESTAMPTZ NULL" +
        ");"
    );

    await pool.query(
        "CREATE TABLE IF NOT EXISTS registry (" +
        "id UUID PRIMARY KEY, " +
        "name TEXT NOT NULL, " +
        "status TEXT NOT NULL, " +
        "expires_at TIMESTAMPTZ NULL, " +
        "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()" +
        ");"
    );
    await pool.query("CREATE INDEX IF NOT EXISTS registry_status_idx ON registry (status, expires_at);");

    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS hatch_started_at TIMESTAMPTZ NULL;");
    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS hatch_ready_at TIMESTAMPTZ NULL;");
    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS hatched_at TIMESTAMPTZ NULL;");
    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS alive_until TIMESTAMPTZ NULL;");
    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS pickup_started_at TIMESTAMPTZ NULL;");
    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS pickup_ready_at TIMESTAMPTZ NULL;");
    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS pickup_done_at TIMESTAMPTZ NULL;");
    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS funeral_started_at TIMESTAMPTZ NULL;");
    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS funeral_ready_at TIMESTAMPTZ NULL;");
    await pool.query("ALTER TABLE duck_requests ADD COLUMN IF NOT EXISTS funeral_done_at TIMESTAMPTZ NULL;");

    await pool.query(
        "CREATE TABLE IF NOT EXISTS auto_hatch_settings (" +
        "id INT PRIMARY KEY, " +
        "enabled BOOLEAN NOT NULL, " +
        "interval_seconds INT NOT NULL, " +
        "batch_size INT NOT NULL, " +
        "next_run_at TIMESTAMPTZ NULL, " +
        "updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()" +
        ");"
    );

    for (const name of DUCK_NAMES) {
        await pool.query(
            "INSERT INTO duck_names (name, in_use) VALUES ($1, FALSE) ON CONFLICT (name) DO NOTHING;",
            [name]
        );
    }

    const defaults = getDefaultAutoHatchSettings();
    await pool.query(
        "INSERT INTO auto_hatch_settings (id, enabled, interval_seconds, batch_size, next_run_at) " +
        "VALUES (1, $1, $2, $3, NOW() + ($2::int * INTERVAL '1 second')) " +
        "ON CONFLICT (id) DO NOTHING;",
        [defaults.enabled, defaults.intervalSeconds, defaults.batchSize]
    );
}

module.exports = {
    getDefaultAutoHatchSettings,
    initDatabase
};
