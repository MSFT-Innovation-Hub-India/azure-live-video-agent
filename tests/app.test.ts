import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { Sessions } from "../src/server/sessions.ts";
import type { LiveConnection } from "../src/server/azure-live.ts";

describe("loopback session API", () => {
  const config = loadConfig({
    AZURE_OPENAI_ENDPOINT: "https://example-resource.openai.azure.com",
  });
  const host = `127.0.0.1:${config.port}`;
  let sessions: Sessions;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    const connection: LiveConnection = {
      id: "test",
      sdp: "answer",
      send: () => undefined,
      dispose: () => undefined,
      subscribe: () => undefined,
    };
    sessions = new Sessions({ create: async () => connection }, config);
    app = createApp(config, sessions);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("only proxies bounded image responses without following redirects", async () => {
    const bootstrap = await request(app)
      .get("/api/bootstrap")
      .set("Host", host);
    const cookies = bootstrap.headers["set-cookie"];
    if (!cookies) throw new Error("Missing browser identity cookie.");
    vi.spyOn(sessions, "image").mockReturnValue(
      "https://images.example.com/item.jpg",
    );
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("image", { headers: { "content-type": "image/jpeg" } }),
      )
      .mockRejectedValueOnce(new Error("redirect"))
      .mockResolvedValueOnce(
        new Response("text", { headers: { "content-type": "text/html" } }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array(2_000_001), {
          headers: { "content-type": "image/jpeg" },
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const getImage = () =>
      request(app)
        .get("/api/shop/images/token")
        .set("Host", host)
        .set("Cookie", cookies);
    await getImage()
      .expect(200)
      .expect("Content-Type", /image\/jpeg/);
    expect(fetch).toHaveBeenCalledWith(
      "https://images.example.com/item.jpg",
      expect.objectContaining({ redirect: "error" }),
    );
    await getImage().expect(502);
    await getImage().expect(502);
    await getImage().expect(502);
  });

  it("provides safe bootstrap and prevents cross-origin session creation", async () => {
    const result = await request(app)
      .get("/api/bootstrap")
      .set("Host", host)
      .expect(200);
    expect(result.headers["set-cookie"]?.[0]).not.toContain("Secure");
    expect(result.body.scenarios[0].id).toBe("live-questions");
    expect(result.headers["cache-control"]).toBe("no-store");
    await request(app)
      .post("/api/sessions")
      .set("Host", host)
      .set("Origin", "https://other.example")
      .send({})
      .expect(403);
    await request(app)
      .get("/api/bootstrap")
      .set("Host", "attacker.example")
      .expect(403);
  });

  it("rejects missing browser identity and arbitrary session configuration", async () => {
    await request(app)
      .post("/api/sessions")
      .set("Host", host)
      .set("Origin", `http://${host}`)
      .send({})
      .expect(401);
    const result = await request(app).get("/api/bootstrap").set("Host", host);
    const cookies = result.headers["set-cookie"];
    if (!cookies) throw new Error("Missing browser identity cookie.");
    await request(app)
      .post("/api/sessions")
      .set("Host", host)
      .set("Origin", `http://${host}`)
      .set("Cookie", cookies)
      .send({
        scenarioId: "live-questions",
        sdp: "v=0\r\nm=audio\r\nm=video\r\n",
        instructions: "override",
      })
      .expect(400);
  });

  it("supports an explicitly configured hosted HTTPS origin", async () => {
    const hostedConfig = loadConfig({
      AZURE_OPENAI_ENDPOINT: "https://example-resource.openai.azure.com",
      HOST: "0.0.0.0",
      PORT: "8080",
      ALLOWED_HOSTS: "app.example",
      ALLOWED_ORIGINS: "https://app.example",
    });
    const hostedApp = createApp(hostedConfig, sessions);

    const result = await request(hostedApp)
      .get("/api/bootstrap")
      .set("Host", "app.example")
      .expect(200);
    expect(result.headers["set-cookie"]?.[0]).toContain("Secure");
    expect(hostedConfig.allowedOrigins).toEqual(["https://app.example"]);

    await request(hostedApp)
      .post("/api/sessions")
      .set("Host", "attacker.example")
      .set("Origin", "https://app.example")
      .send({})
      .expect(403);

    const cookies = result.headers["set-cookie"];
    if (!cookies) throw new Error("Missing hosted browser identity cookie.");
    await request(hostedApp)
      .post("/api/sessions")
      .set("Host", "app.example")
      .set("Origin", "https://app.example/")
      .set("Cookie", cookies)
      .send({})
      .expect(400);
  });

  it("does not permit an implicit hosted bind without a trusted origin", () => {
    expect(() =>
      loadConfig({
        AZURE_OPENAI_ENDPOINT: "https://example-resource.openai.azure.com",
        HOST: "0.0.0.0",
      }),
    ).toThrow(/explicit ALLOWED_ORIGINS/);
  });

  it("rejects nonloopback binds with HTTP or loopback-only origins", () => {
    expect(() =>
      loadConfig({
        AZURE_OPENAI_ENDPOINT: "https://example-resource.openai.azure.com",
        HOST: "0.0.0.0",
        ALLOWED_ORIGINS: "http://localhost:3000",
      }),
    ).toThrow(/requires HTTPS origins/);
  });

  it("rejects cross-host requests even when both Host and Origin are allowlisted", async () => {
    const hostedConfig = loadConfig({
      AZURE_OPENAI_ENDPOINT: "https://example-resource.openai.azure.com",
      HOST: "0.0.0.0",
      ALLOWED_HOSTS: "app.example,other.example",
      ALLOWED_ORIGINS: "https://app.example,https://other.example",
    });
    const hostedApp = createApp(hostedConfig, sessions);

    await request(hostedApp)
      .post("/api/sessions")
      .set("Host", "other.example")
      .set("Origin", "https://app.example")
      .send({})
      .expect(403);
  });

  it("requires an explicit Azure endpoint rather than a checked-in environment default", () => {
    expect(() => loadConfig({})).toThrow(/AZURE_OPENAI_ENDPOINT is required/);
    expect(() => loadConfig({ AZURE_OPENAI_ENDPOINT: "   " })).toThrow(
      /AZURE_OPENAI_ENDPOINT is required/,
    );
    expect(config.endpoint).toBe("https://example-resource.openai.azure.com");
  });

  it.each([
    "https://<your-resource>.openai.azure.com",
    "http://example-resource.openai.azure.com",
    "https://example-resource.openai.azure.com/path",
    "https://example-resource.openai.azure.com.attacker.example",
  ])("rejects an invalid or unresolved endpoint: %s", (endpoint) => {
    expect(() => loadConfig({ AZURE_OPENAI_ENDPOINT: endpoint })).toThrow();
  });
});
