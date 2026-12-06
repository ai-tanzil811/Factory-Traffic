const Database = require("better-sqlite3");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SCHEMA_VERSION, openDatabase } = require("./database");
const { ensureSafeJunction } = require("./domain");

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "ascii");
const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
const REQUIRED_TABLES = ["junctions", "processed_events", "audit_log"];

function assertSqliteFileHeader(filePath) {
  const stats = fs.statSync(filePath);
  if (!stats.isFile() || stats.size < 100) {
    throw new Error("Backup file is empty or not a valid SQLite database");
  }
  if (stats.size > MAX_BACKUP_BYTES) {
    throw new Error("Backup file exceeds the 5 MiB safety limit");
  }
  const fd = fs.openSync(filePath, "r");
  try {
    const header = Buffer.alloc(SQLITE_HEADER.length);
    fs.readSync(fd, header, 0, SQLITE_HEADER.length, 0);
    if (!header.equals(SQLITE_HEADER)) {
      throw new Error("Uploaded file is not a valid SQLite 3 database");
    }
  } finally {
    fs.closeSync(fd);
  }
}

function validateBackupFile(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Backup file not found: ${resolved}`);
  }
  assertSqliteFileHeader(resolved);

  const candidate = new Database(resolved, { readonly: true, fileMustExist: true });
  try {
    candidate.pragma("busy_timeout = 5000");
    const integrity = candidate.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") {
      throw new Error(`Backup failed SQLite integrity check: ${integrity}`);
    }

    const version = candidate.pragma("user_version", { simple: true });
    if (version < 1 || version > SCHEMA_VERSION) {
      throw new Error(`Unsupported backup schema version: ${version}`);
    }

    const tables = new Set(
      candidate.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name)
    );
    for (const required of REQUIRED_TABLES) {
      if (!tables.has(required)) {
        throw new Error(`Backup is missing required table: ${required}`);
      }
    }

    const junctionRows = candidate.prepare("SELECT id, name, state_json FROM junctions").all();
    for (const row of junctionRows) {
      if (typeof row.id !== "string" || !row.id.trim() || typeof row.name !== "string" || !row.name.trim()) {
        throw new Error("Backup contains an invalid junction record");
      }
      const state = JSON.parse(row.state_json);
      if (state.id !== row.id) {
        throw new Error(`Backup junction state mismatch for ${row.id}`);
      }
      ensureSafeJunction(state);
    }

    const auditCount = candidate.prepare("SELECT COUNT(*) AS count FROM audit_log").get().count;
    return {
      schemaVersion: version,
      junctionCount: junctionRows.length,
      auditCount
    };
  } finally {
    candidate.close();
  }
}

async function createBackup(sourcePath, destinationPath) {
  if (!sourcePath || !destinationPath) {
    throw new Error("Usage: npm run db:backup -- <source-database> <destination-file>");
  }

  const source = path.resolve(sourcePath);
  const destination = path.resolve(destinationPath);
  if (source === destination) throw new Error("Backup destination must differ from the source database");
  if (fs.existsSync(destination)) throw new Error(`Backup destination already exists: ${destination}`);

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    await db.backup(destination);
    return destination;
  } finally {
    db.close();
  }
}

async function createLiveBackupBuffer(db, workingDirectory) {
  const safeDir = workingDirectory && workingDirectory !== ":memory:"
    ? path.join(workingDirectory, ".tmp-backups")
    : os.tmpdir();
  fs.mkdirSync(safeDir, { recursive: true });
  const tempPath = path.join(safeDir, `backup-${process.pid}-${randomUUID()}.db`);
  try {
    await db.backup(tempPath);
    fs.chmodSync(tempPath, 0o600);
    const summary = validateBackupFile(tempPath);
    const buffer = fs.readFileSync(tempPath);
    return { buffer, summary };
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      const candidate = `${tempPath}${suffix}`;
      if (fs.existsSync(candidate)) fs.rmSync(candidate, { force: true });
    }
  }
}

async function restoreBackup(backupPath, targetPath) {
  if (!backupPath || !targetPath) {
    throw new Error("Usage: npm run db:restore -- <backup-file> <target-database>");
  }
  const source = path.resolve(backupPath);
  const target = path.resolve(targetPath);
  if (source === target) throw new Error("Restore source must differ from the target database");

  const summary = validateBackupFile(source);
  fs.mkdirSync(path.dirname(target), { recursive: true });

  const sourceDb = new Database(source, { readonly: true, fileMustExist: true });
  try {
    sourceDb.pragma("busy_timeout = 5000");
    await sourceDb.backup(target);
  } finally {
    sourceDb.close();
  }

  const migrated = openDatabase(target);
  migrated.close();
  return { target, ...summary };
}

if (require.main === module) {
  const mode = process.argv[2] === "--restore" ? "restore" : "backup";
  const arg1 = mode === "restore" ? process.argv[3] : process.argv[2];
  const arg2 = mode === "restore" ? process.argv[4] : process.argv[3];

  if (mode === "restore") {
    restoreBackup(arg1, arg2)
      .then(result => console.log(`SQLite database restored to ${result.target} (${result.junctionCount} junctions)`))
      .catch(error => {
        console.error("SQLite restore failed", error.message);
        process.exitCode = 1;
      });
  } else {
    createBackup(arg1, arg2)
      .then(destination => console.log(`SQLite backup written to ${destination}`))
      .catch(error => {
        console.error("SQLite backup failed", error.message);
        process.exitCode = 1;
      });
  }
}

module.exports = {
  createBackup,
  createLiveBackupBuffer,
  restoreBackup,
  validateBackupFile,
  MAX_BACKUP_BYTES
};
