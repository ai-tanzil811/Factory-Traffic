const os = require("node:os");
const path = require("node:path");

function requiredPort(value) {
  const port = Number(value || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }
  return port;
}

function isEphemeralDatabasePath(databasePath) {
  if (databasePath === ":memory:") return true;
  const resolved = path.resolve(databasePath);
  const tmpRoots = [os.tmpdir(), "/tmp", "/var/tmp"].map(dir => path.resolve(dir));
  return tmpRoots.some(tmp => resolved === tmp || resolved.startsWith(`${tmp}${path.sep}`));
}

function loadConfig(env = process.env) {
  const production = env.NODE_ENV === "production";
  const databasePath = env.DATABASE_PATH || path.join(__dirname, "..", "data", "interlock.db");
  const apiToken = env.API_TOKEN || "";

  if (production && (!env.DATABASE_PATH || !path.isAbsolute(databasePath) || isEphemeralDatabasePath(databasePath))) {
    throw new Error("Production requires DATABASE_PATH to point to an absolute path on persistent storage");
  }
  if (production && Buffer.byteLength(apiToken) < 32) {
    throw new Error("Production requires API_TOKEN to contain at least 32 bytes");
  }

  const corsOrigins = env.CORS_ORIGINS
    ? env.CORS_ORIGINS.split(",").map(origin => origin.trim()).filter(Boolean)
    : production ? [] : ["http://localhost:5173", "http://localhost:8443"];
  if (production && corsOrigins.some(origin => {
    try {
      const parsed = new URL(origin);
      return origin.includes("*") || parsed.protocol !== "https:" || parsed.origin !== origin;
    } catch {
      return true;
    }
  })) {
    throw new Error("Production CORS_ORIGINS must contain exact HTTPS origins only");
  }
  if (corsOrigins.some(origin => origin.includes("*"))) {
    throw new Error("CORS_ORIGINS must never contain wildcard origins");
  }

  return {
    host: env.HOST || "0.0.0.0",
    port: requiredPort(env.PORT),
    databasePath,
    apiToken,
    corsOrigins,
    logger: {
      level: env.LOG_LEVEL || (production ? "info" : "debug"),
      redact: {
        paths: ["req.headers.authorization", "req.headers.cookie"],
        censor: "[REDACTED]"
      }
    }
  };
}

module.exports = { loadConfig };
