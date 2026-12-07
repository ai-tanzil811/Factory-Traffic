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

function getDatabasePath(env = process.env) {
  if (env.DATABASE_PATH) return env.DATABASE_PATH;
  if (env.NODE_ENV === "production") return "/tmp/interlock.db";
  return path.join(__dirname, "..", "data", "interlock.db");
}

function loadConfig(env = process.env) {
  const production = env.NODE_ENV === "production";
  const databasePath = getDatabasePath(env);
  const apiToken = env.API_TOKEN || "";

  if (production && !path.isAbsolute(databasePath)) {
    throw new Error("Production requires DATABASE_PATH to be an absolute path");
  }
  if (production && Buffer.byteLength(apiToken) < 32) {
    throw new Error("Production requires API_TOKEN to contain at least 32 bytes");
  }

  const corsOrigins = env.CORS_ORIGINS
    ? env.CORS_ORIGINS.split(",").map(origin => origin.trim()).filter(Boolean)
    : production ? [] : ["http://localhost:5173", "http://localhost:8443"];
  if (corsOrigins.includes("*") && corsOrigins.length !== 1) {
    throw new Error("CORS_ORIGINS must use * alone or a comma-separated list of exact origins");
  }
  if (production && corsOrigins.some(origin => {
    if (origin === "*") return false;
    try {
      const parsed = new URL(origin);
      return origin.includes("*") || parsed.protocol !== "https:" || parsed.origin !== origin;
    } catch {
      return true;
    }
  })) {
    throw new Error("Production CORS_ORIGINS must contain * alone or exact HTTPS origins only");
  }
  if (corsOrigins.some(origin => origin !== "*" && origin.includes("*"))) {
    throw new Error("CORS_ORIGINS only supports * as a standalone value");
  }

  return {
    host: env.HOST || "0.0.0.0",
    port: requiredPort(env.PORT),
    databasePath,
    ephemeralDatabase: isEphemeralDatabasePath(databasePath),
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

module.exports = { getDatabasePath, loadConfig };
