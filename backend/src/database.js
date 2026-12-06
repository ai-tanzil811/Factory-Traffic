const Database = require("better-sqlite3");
const fs = require("node:fs");
const path = require("node:path");

const SCHEMA_VERSION = 2;

function openDatabase(filename = process.env.DATABASE_PATH || path.join(__dirname, "..", "data", "interlock.db")) {
  if (filename !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  }

  const db = new Database(filename);
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.pragma("synchronous = NORMAL");
  db.pragma("temp_store = MEMORY");
  const journalMode = db.pragma("journal_mode = WAL", { simple: true });
  if (filename !== ":memory:" && String(journalMode).toLowerCase() !== "wal") {
    db.close();
    throw new Error(`Expected SQLite WAL mode, received: ${journalMode}`);
  }
  db.pragma("wal_autocheckpoint = 1000");

  const currentVersion = db.pragma("user_version", { simple: true });
  if (currentVersion > SCHEMA_VERSION) {
    db.close();
    throw new Error(`Database schema version ${currentVersion} is newer than supported version ${SCHEMA_VERSION}`);
  }

  if (currentVersion < 1) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS junctions (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          state_json TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS processed_events (
          junction_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          status TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          timestamp INTEGER NOT NULL,
          PRIMARY KEY (junction_id, event_id)
        );
        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          junction_id TEXT,
          event_type TEXT NOT NULL,
          direction TEXT,
          mode TEXT,
          from_state TEXT,
          to_state TEXT,
          desired_state TEXT,
          actual_state TEXT,
          reason TEXT,
          payload TEXT,
          timestamp INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS audit_log_junction_id_id
          ON audit_log (junction_id, id DESC);
        CREATE INDEX IF NOT EXISTS processed_events_timestamp
          ON processed_events (timestamp);
      `);
      db.pragma("user_version = 1");
    })();
  }

  if (currentVersion < 2) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS service_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      db.prepare(`
        INSERT INTO service_meta (key, value, updated_at)
        VALUES ('health_probe', 'ok', ?)
        ON CONFLICT(key) DO NOTHING
      `).run(Date.now());
      db.pragma(`user_version = ${SCHEMA_VERSION}`);
    })();
  }

  return db;
}

module.exports = { openDatabase, SCHEMA_VERSION };
