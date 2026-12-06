import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import databaseModule from "../src/database.js";
import backupModule from "../src/backup.js";

const { openDatabase } = databaseModule;
const { createBackup } = backupModule;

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

  it("creates a consistent online backup and refuses to overwrite an existing file", async () => {
    const db = openDatabase(source);
    db.prepare("INSERT INTO junctions (id, name, state_json, version, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run("A", "Junction A", JSON.stringify({ mode: "AUTOMATIC" }), 1, Date.now());
    db.close();

    await expect(createBackup(source, destination)).resolves.toBe(destination);
    const backup = new Database(destination, { readonly: true });
    expect(backup.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(backup.prepare("SELECT name FROM junctions WHERE id = ?").get("A").name).toBe("Junction A");
    backup.close();
    await expect(createBackup(source, destination)).rejects.toThrow("already exists");
    await expect(createBackup(source, source)).rejects.toThrow("must differ");
  });
});
