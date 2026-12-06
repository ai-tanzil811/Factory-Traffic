const Database = require("better-sqlite3");
const fs = require("fs");
const path = require("path");

function openDatabase(filename = path.join(__dirname, "..", "data", "interlock.db")) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new Database(filename);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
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
  `);
  return db;
}

module.exports = { openDatabase };
