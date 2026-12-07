import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import databaseModule from "../src/database.js";
import backupModule from "../src/backup.js";

const { openDatabase } = databaseModule;
const { createBackup, restoreBackup, validateBackupFile } = backupModule;

describe("SQLite persistence operations", () => {
  let directory;
  let source;
  let destination;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "factory-traffic-db-"));
    source = path.join(directory, "source.db");
    destination = path.join(directory, "backups", "snapshot.db");
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it("enables WAL mode, NORMAL synchronous, foreign keys, and busy_timeout", () => {
    const db = openDatabase(source);
    expect(String(db.pragma("journal_mode", { simple: true })).toLowerCase()).toBe("wal");
    expect(db.pragma("synchronous", { simple: true })).toBe(1);
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
    db.close();
  });

  it("creates missing parent directories for the configured database path", () => {
    const nestedPath = path.join(directory, "missing", "nested", "interlock.db");
    const db = openDatabase(nestedPath);
    expect(fs.existsSync(nestedPath)).toBe(true);
    db.close();
  });

  it("creates a consistent online backup, validates it, and restores cleanly", async () => {
    const db = openDatabase(source);
    const validState = {
      id: "A",
      name: "Junction A",
      mode: "AUTOMATIC",
      desired_state: { NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" },
      actual_state: { NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" }
    };
    db.prepare("INSERT INTO junctions (id, name, state_json, version, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run("A", "Junction A", JSON.stringify(validState), 1, Date.now());
    db.close();

    await expect(createBackup(source, destination)).resolves.toBe(destination);
    const backup = new Database(destination, { readonly: true });
    expect(backup.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(backup.prepare("SELECT name FROM junctions WHERE id = ?").get("A").name).toBe("Junction A");
    backup.close();
    await expect(createBackup(source, destination)).rejects.toThrow("already exists");
    await expect(createBackup(source, source)).rejects.toThrow("must differ");

    const restoredTarget = path.join(directory, "restored.db");
    const restored = await restoreBackup(destination, restoredTarget);
    expect(restored.junctionCount).toBe(1);

    const invalidFile = path.join(directory, "not-sqlite.db");
    fs.writeFileSync(invalidFile, "not a sqlite file ".repeat(20));
    expect(() => validateBackupFile(invalidFile)).toThrow("not a valid SQLite");
  });
});
