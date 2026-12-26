import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";

const children: ChildProcess[] = [];

afterEach(async () => {
  await Promise.all(
    children.splice(0).map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
          }
          child.once("exit", () => resolve());
          child.kill();
        }),
    ),
  );
});

async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Could not allocate a loopback port.");
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

async function startDevelopmentServer() {
  const port = await unusedPort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["src/server/index.ts"], {
    env: {
      ...process.env,
      AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
      NODE_ENV: "development",
      BIND_HOST: "127.0.0.1",
      PORT: String(port),
      ALLOWED_HOSTS: `127.0.0.1:${port}`,
      ALLOWED_ORIGINS: origin,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error("Development server exited before becoming ready.");
    try {
      const response = await fetch(`${origin}/api/bootstrap`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) return { origin, output: () => output };
    } catch {
      await delay(100);
    }
  }
  throw new Error("Development server did not become ready.");
}

it("serves two development instances without a Vite WebSocket port conflict", async () => {
  const first = await startDevelopmentServer();
  const second = await startDevelopmentServer();
  for (const server of [first, second]) {
    const response = await fetch(`${server.origin}/main.ts`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("LiveSession");
    expect(server.output()).not.toContain("WebSocket server error");
  }
}, 40_000);
