import { fileURLToPath } from "node:url";
import express from "express";
import { createApp } from "./app.ts";
import { AzureLiveGateway } from "./azure-live.ts";
import { loadConfig } from "./config.ts";
import { Sessions } from "./sessions.ts";
import { log } from "./errors.ts";

const config = loadConfig();
const sessions = new Sessions(new AzureLiveGateway(config), config);
const app = createApp(config, sessions);

if (
  process.env.NODE_ENV === "production" ||
  process.argv.includes("--production")
) {
  app.use(
    express.static(fileURLToPath(new URL("../client/", import.meta.url))),
  );
} else {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "spa",
  });
  app.use(vite.middlewares);
}

const server = app.listen(config.port, config.bindHost, () => {
  log("server_ready", {
    bindHost: config.bindHost,
    port: config.port,
    model: config.liveDeployment,
  });
});
server.on("error", (error) => {
  console.error("Could not start the local server:", error.message);
  process.exitCode = 1;
});

function shutdown(): void {
  sessions.shutdown();
  server.close();
  setTimeout(() => process.exit(0), config.closeTimeoutMs + 1000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
