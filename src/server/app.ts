import { randomUUID } from "node:crypto";
import express from "express";
import type { ErrorRequestHandler } from "express";
import { z } from "zod";
import type { Config } from "./config.ts";
import { AppError, log } from "./errors.ts";
import { listScenarios, registerScenarioRoutes } from "./scenarios.ts";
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
  const normalizeHost = (host: string): string =>
    host
      .trim()
      .toLowerCase()
      .replace(/:(80|443)$/, "");
  const hosts = new Set(config.allowedHosts.map((host) => normalizeHost(host)));
  const origins = new Set(
    config.allowedOrigins.map((origin) => origin.toLowerCase()),
  );
  const secureCookie = config.allowedOrigins.every((origin) =>
    origin.startsWith("https://"),
  );
  const requestHost = (host: string | undefined): string =>
    normalizeHost(host ?? "");
  const originByHost = new Map(
    config.allowedOrigins.map((origin) => [
      normalizeHost(new URL(origin).host),
      origin.toLowerCase(),
    ]),
  );
  const allowedHost = (host: string | undefined): boolean =>
    hosts.has(requestHost(host));
  const normalizeOrigin = (origin: string): string => {
    const url = new URL(origin);
    return url.origin.toLowerCase();
  };
  const associatedOrigin = (host: string | undefined): boolean => {
    const normalizedHost = requestHost(host);
    return originByHost.has(normalizedHost);
  };
  const owner = (cookie: string | undefined): string | undefined =>
    cookie?.match(/(?:^|;\s*)live_owner=([a-f0-9-]{36})(?:;|$)/)?.[1];
  app.use((req, res, next) => {
    const path = req.path.toLowerCase();
    const isApi = /^\/api(?:\/|$)/.test(path);
    if (isApi) res.set("Cache-Control", "no-store");
    const headerHost = req.headers.host;
    if (!allowedHost(headerHost) || !associatedOrigin(headerHost))
      return next(
        new AppError(403, "host_denied", "Use a configured application host."),
      );
    const rawOrigin = req.headers.origin;
    let normalizedRequestOrigin: string | undefined;
    if (rawOrigin) {
      try {
        normalizedRequestOrigin = normalizeOrigin(rawOrigin);
      } catch {
        return next(
          new AppError(
            403,
            "origin_denied",
            "Session controls require a same-origin request.",
          ),
        );
      }
      const normalizedHost = requestHost(headerHost);
      const hostOrigin = originByHost.get(normalizedHost);
      if (
        !origins.has(normalizedRequestOrigin) ||
        hostOrigin !== normalizedRequestOrigin
      ) {
        return next(
          new AppError(
            403,
            "origin_denied",
            "Session controls require a same-origin request.",
          ),
        );
      }
    }
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(self), microphone=(self)",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    if (isApi) {
      if (
        req.method !== "GET" &&
        (!normalizedRequestOrigin || !origins.has(normalizedRequestOrigin))
      ) {
        return next(
          new AppError(
            403,
            "origin_denied",
            "Session controls require a same-origin request.",
          ),
        );
      }
      if (path !== "/api/bootstrap" && !owner(req.headers.cookie)) {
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
        secure: secureCookie,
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
  registerScenarioRoutes(app);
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
  app.post(
    "/api/sessions/:id/captures/:requestId",
    express.raw({ type: "image/jpeg", limit: "2mb" }),
    (req, res) => {
      if (!Buffer.isBuffer(req.body))
        throw new AppError(400, "invalid_image", "Send a JPEG image.");
      sessions.provideCapture(
        owner(req.headers.cookie)!,
        req.params.id,
        req.params.requestId,
        req.body,
      );
      res.sendStatus(204);
    },
  );
  app.delete("/api/sessions/:id/captures/:requestId", (req, res) => {
    sessions.provideCapture(
      owner(req.headers.cookie)!,
      req.params.id,
      req.params.requestId,
      null,
    );
    res.sendStatus(204);
  });
  app.get("/api/shop/images/:token", async (req, res) => {
    const url = sessions.image(owner(req.headers.cookie)!, req.params.token);
    let response: Response;
    try {
      response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: { Accept: "image/jpeg,image/png,image/webp" },
      });
    } catch {
      throw new AppError(
        502,
        "image_unavailable",
        "The product image is unavailable.",
      );
    }
    const type = response.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    const length = Number(response.headers.get("content-length"));
    if (
      !response.ok ||
      !type ||
      !["image/jpeg", "image/png", "image/webp"].includes(type) ||
      (Number.isFinite(length) && length > 2_000_000) ||
      !response.body
    )
      throw new AppError(
        502,
        "invalid_product_image",
        "The product image is unavailable.",
      );
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2_000_000) {
          await reader.cancel();
          throw new AppError(
            502,
            "invalid_product_image",
            "The product image is unavailable.",
          );
        }
        chunks.push(value);
      }
    } catch {
      throw new AppError(
        502,
        "invalid_product_image",
        "The product image is unavailable.",
      );
    } finally {
      reader.releaseLock();
    }
    res.type(type).send(Buffer.concat(chunks));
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
