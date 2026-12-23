import { readFileSync } from "node:fs";
import { z } from "zod";

const configSchema = z
  .object({
    endpoint: z.url().refine((value) => {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.hostname.endsWith(".openai.azure.com") &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash &&
        !url.username &&
        !url.password &&
        !url.port
      );
    }, "Use the Azure OpenAI HTTPS resource endpoint, with no path or credentials."),
    liveDeployment: z.string().regex(/^[\w.-]+$/),
    responsesDeployment: z.string().regex(/^[\w.-]+$/),
    voice: z.string().min(1).max(64),
    sessionTimeoutSeconds: z.number().int().min(30).max(3600),
    leaseTimeoutSeconds: z.number().int().min(30).max(120),
    connectTimeoutMs: z.number().int().min(1000).max(60000),
    closeTimeoutMs: z.number().int().min(1000).max(15000),
    maxSessions: z.number().int().min(1).max(20),
    port: z.number().int().min(1).max(65535),
    bindHost: z
      .string()
      .refine(
        (value) => value === "127.0.0.1" || value === "0.0.0.0",
        "bindHost must be 127.0.0.1 or 0.0.0.0.",
      )
      .default("127.0.0.1"),
    allowedHosts: z.array(z.string().min(1).max(253)).default([]),
    allowedOrigins: z
      .array(
        z
          .url()
          .refine((value) => {
            const url = new URL(value);
            return (
              (url.protocol === "http:" || url.protocol === "https:") &&
              (url.protocol === "http:"
                ? url.hostname === "localhost" || url.hostname === "127.0.0.1"
                : true) &&
              url.pathname === "/" &&
              !url.search &&
              !url.hash &&
              !url.username &&
              !url.password
            );
          }, "Allowed origins must be HTTPS URLs or loopback HTTP URLs.")
          .transform((value) => new URL(value).origin),
      )
      .default([]),
  })
  .strict();

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const file: unknown = JSON.parse(
    readFileSync("config/communication.json", "utf8"),
  );
  const base = configSchema.omit({ endpoint: true }).parse(file);
  if (!env.AZURE_OPENAI_ENDPOINT?.trim()) {
    throw new Error(
      "AZURE_OPENAI_ENDPOINT is required. Set it in your local .env or the server environment; see .env.example.",
    );
  }
  const bindHost =
    env.BIND_HOST ?? env.BIND_ADDRESS ?? env.HOST ?? base.bindHost;
  const port = env.PORT ? Number(env.PORT) : base.port;
  const allowedHosts = splitEnvironmentList(
    env.ALLOWED_HOSTS ?? env.APP_ALLOWED_HOSTS,
  );
  const allowedOrigins = splitEnvironmentList(
    env.ALLOWED_ORIGINS ??
      env.APP_ALLOWED_ORIGINS ??
      env.TRUSTED_ORIGINS ??
      env.HOSTED_ORIGIN,
  );

  if (bindHost === "0.0.0.0" && allowedOrigins.length === 0) {
    throw new Error(
      "BIND_HOST=0.0.0.0 requires an explicit ALLOWED_ORIGINS hosted origin.",
    );
  }
  if (bindHost === "0.0.0.0") {
    const originsAreHostedHttps = allowedOrigins.every((origin) => {
      const url = new URL(origin);
      return (
        url.protocol === "https:" &&
        url.hostname !== "localhost" &&
        url.hostname !== "127.0.0.1" &&
        url.hostname !== "[::1]" &&
        url.hostname !== "::1"
      );
    });
    if (!originsAreHostedHttps) {
      throw new Error(
        "A nonloopback bind requires HTTPS origins; HTTP localhost origins are not allowed.",
      );
    }
  }

  const derivedHosts =
    allowedHosts.length > 0
      ? allowedHosts
      : allowedOrigins.map((origin) => new URL(origin).host);
  const defaultOrigins =
    bindHost === "127.0.0.1"
      ? [`http://127.0.0.1:${port}`, `http://localhost:${port}`]
      : [];
  const parsed = configSchema.parse({
    ...base,
    bindHost,
    allowedHosts:
      bindHost === "127.0.0.1" && derivedHosts.length === 0
        ? [`127.0.0.1:${port}`, `localhost:${port}`]
        : derivedHosts,
    allowedOrigins:
      bindHost === "127.0.0.1" && allowedOrigins.length === 0
        ? defaultOrigins
        : allowedOrigins,
    endpoint: env.AZURE_OPENAI_ENDPOINT,
    liveDeployment: env.AZURE_LIVE_DEPLOYMENT ?? base.liveDeployment,
    responsesDeployment:
      env.AZURE_RESPONSES_DEPLOYMENT ?? base.responsesDeployment,
    port,
  });
  if (parsed.allowedOrigins.length === 0) {
    throw new Error("At least one allowed origin is required.");
  }
  return parsed;
}

function splitEnvironmentList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}
