const { createApp } = require("./app");
const { loadConfig } = require("./config");

let app;
let shuttingDown = false;

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (exitCode !== 0) process.exitCode = exitCode;

  const forceExitTimer = setTimeout(() => {
    console.error("Graceful shutdown timed out; forcing exit");
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  if (app) {
    app.log.info({ signal }, "Graceful shutdown started");
    try {
      await app.close();
      app.log.info({ signal }, "Graceful shutdown complete");
    } catch (error) {
      app.log.error({ err: error, signal }, "Graceful shutdown failed");
      process.exitCode = 1;
    }
  }
  clearTimeout(forceExitTimer);
}

async function start() {
  const config = loadConfig();
  app = createApp({
    filename: config.databasePath,
    logger: config.logger,
    apiToken: config.apiToken,
    corsOrigins: config.corsOrigins
  });
  if (config.ephemeralDatabase) {
    app.log.warn(
      { databasePath: config.databasePath },
      "Database is on ephemeral storage; data can be lost when the service restarts, redeploys, or spins down"
    );
  }

  process.once("SIGINT", () => { void shutdown("SIGINT"); });
  process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
  process.on("unhandledRejection", error => {
    console.error("Unhandled promise rejection", error);
    void shutdown("unhandledRejection", 1);
  });
  process.on("uncaughtException", error => {
    console.error("Uncaught exception", error);
    void shutdown("uncaughtException", 1);
  });

  const address = await app.listen({ port: config.port, host: config.host });
  app.log.info({ address }, "Factory Traffic API listening");
}

start().catch(error => {
  console.error("Factory Traffic API failed to start", error);
  process.exitCode = 1;
});
