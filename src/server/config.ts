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
    port: z.number().int().min(1024).max(65535),
  })
  .strict();

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const file: unknown = JSON.parse(
    readFileSync("config/communication.json", "utf8"),
  );
  const base = configSchema.parse(file);
  return configSchema.parse({
    ...base,
    endpoint: env.AZURE_OPENAI_ENDPOINT ?? base.endpoint,
    liveDeployment: env.AZURE_LIVE_DEPLOYMENT ?? base.liveDeployment,
    responsesDeployment:
      env.AZURE_RESPONSES_DEPLOYMENT ?? base.responsesDeployment,
    port: env.PORT ? Number(env.PORT) : base.port,
  });
}
