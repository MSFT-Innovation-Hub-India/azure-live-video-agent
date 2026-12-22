import { randomUUID } from "node:crypto";
import express from "express";
import type { ErrorRequestHandler } from "express";
import { z } from "zod";
import type { Config } from "./config.ts";
import { AppError, log } from "./errors.ts";
import { listScenarios } from "./scenarios.ts";
import type { Sessions } from "./sessions.ts";

const requestSchema = z
  .object({
    scenarioId: z.string().min(1).max(64),
    sdp: z
      .string()
      .min(1)
      .max(65536)
      .refine(
        (value) =>
          value.startsWith("v=0") &&
          value.includes("m=audio") &&
          value.includes("m=video"),
        "SDP must offer audio and video.",
      ),
  })
  .strict();

export function createApp(config: Config, sessions: Sessions) {
  const app = express();
  app.disable("x-powered-by");
  const hosts = new Set([
    `127.0.0.1:${config.port}`,
    `localhost:${config.port}`,
  ]);
  const owner = (cookie: string | undefined): string | undefined =>
    cookie?.match(/(?:^|;\s*)live_owner=([a-f0-9-]{36})(?:;|$)/)?.[1];
  app.use((req, res, next) => {
    if (!hosts.has(req.headers.host ?? ""))
      return next(
        new AppError(
          403,
          "host_denied",
          "Use the configured localhost address.",
        ),
      );
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(self), microphone=(self)",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    if (req.path.startsWith("/api/")) {
      res.set("Cache-Control", "no-store");
      if (
        req.method !== "GET" &&
        req.headers.origin !== `http://${req.headers.host}`
      ) {
        return next(
          new AppError(
            403,
            "origin_denied",
            "Session controls require a same-origin request.",
          ),
        );
      }
      if (req.path !== "/api/bootstrap" && !owner(req.headers.cookie)) {
        return next(
          new AppError(
            401,
            "browser_identity",
            "Reload the app to initialize this browser session.",
          ),
        );
      }
    }
    next();
  });
  app.use(express.json({ limit: "72kb" }));
  app.get("/api/bootstrap", (req, res) => {
    if (!owner(req.headers.cookie))
      res.cookie("live_owner", randomUUID(), {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
      });
    res.json({
      scenarios: listScenarios(),
      model: config.liveDeployment,
      voice: config.voice,
      connectTimeoutMs: config.connectTimeoutMs,
      closeTimeoutMs: config.closeTimeoutMs,
    });
  });
  app.post("/api/sessions", async (req, res) => {
    const body = requestSchema.safeParse(req.body);
    if (!body.success)
      throw new AppError(
        400,
        "invalid_session",
        "Send a registered scenario and a bounded SDP offer including audio and video.",
      );
    const browser = owner(req.headers.cookie)!;
    let abandoned = false;
    res.on("close", () => {
      if (!res.writableEnded) abandoned = true;
    });
    const created = await sessions.create(
      browser,
      body.data.scenarioId,
      body.data.sdp,
    );
    if (abandoned) {
      sessions.close(browser, created.id);
      return;
    }
    res.status(201).json(created);
  });
  app.get("/api/sessions/:id/events", (req, res) => {
    const notices: string[] = [];
    let ready = false;
    const unsubscribe = sessions.subscribe(
      owner(req.headers.cookie)!,
      req.params.id,
      (notice) => {
        const data = `data: ${JSON.stringify(notice)}\n\n`;
        if (ready) res.write(data);
        else notices.push(data);
        if (ready && notice.type === "closed") res.end();
      },
    );
    res.status(200).set({
      "Content-Type": "text/event-stream",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    ready = true;
    for (const data of notices) res.write(data);
    if (notices.some((data) => data.includes('"type":"closed"'))) res.end();
    const timer = setInterval(() => res.write(": keepalive\n\n"), 15000);
    timer.unref();
    res.on("close", () => {
      clearInterval(timer);
      unsubscribe();
    });
  });
  app.post("/api/sessions/:id/heartbeat", (req, res) => {
    sessions.heartbeat(owner(req.headers.cookie)!, req.params.id);
    res.sendStatus(204);
  });
  app.post("/api/sessions/:id/close", (req, res) => {
    sessions.close(owner(req.headers.cookie)!, req.params.id);
    res.sendStatus(202);
  });
  app.use("/api", (_req, _res, next) =>
    next(new AppError(404, "not_found", "Unknown API route.")),
  );
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const known =
      error instanceof AppError
        ? error
        : error instanceof SyntaxError
          ? new AppError(400, "invalid_json", "Send a valid JSON request.")
          : typeof error === "object" &&
              error !== null &&
              "type" in error &&
              error.type === "entity.too.large"
            ? new AppError(
                413,
                "payload_limit",
                "The request exceeds the session payload limit.",
              )
            : undefined;
    log("request_failed", {
      code: known?.code ?? "request_error",
      status: known?.status ?? 500,
    });
    if (!res.headersSent)
      res.status(known?.status ?? 500).json({
        error:
          known?.message ??
          "The request failed. See the server status and retry.",
        code: known?.code ?? "request_error",
      });
    else res.end();
  };
  app.use(errors);
  return app;
}
