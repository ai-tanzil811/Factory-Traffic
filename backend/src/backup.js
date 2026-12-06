const Database = require("better-sqlite3");
const fs = require("node:fs");
const path = require("node:path");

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
    await db.backup(destination);
    return destination;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  createBackup(process.argv[2], process.argv[3])
    .then(destination => console.log(`SQLite backup written to ${destination}`))
    .catch(error => {
      console.error("SQLite backup failed", error.message);
      process.exitCode = 1;
    });
}

module.exports = { createBackup };
