const { createApp } = require("./app");
const { loadConfig } = require("./config");

let app;
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "Graceful shutdown started");
  try {
    await app.close();
    app.log.info({ signal }, "Graceful shutdown complete");
  } catch (error) {
    app.log.error({ err: error, signal }, "Graceful shutdown failed");
    process.exitCode = 1;
  }
}

async function start() {
  const config = loadConfig();
  app = createApp({
    filename: config.databasePath,
    logger: config.logger,
    apiToken: config.apiToken,
    corsOrigins: config.corsOrigins
  });

  process.once("SIGINT", () => { void shutdown("SIGINT"); });
  process.once("SIGTERM", () => { void shutdown("SIGTERM"); });

  const address = await app.listen({ port: config.port, host: config.host });
  app.log.info({ address }, "Factory Traffic API listening");
}

start().catch(error => {
  console.error("Factory Traffic API failed to start", error);
  process.exitCode = 1;
});
