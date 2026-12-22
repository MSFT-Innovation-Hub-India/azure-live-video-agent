import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { Sessions } from "../src/server/sessions.ts";
import type { LiveConnection } from "../src/server/azure-live.ts";

describe("loopback session API", () => {
  const config = loadConfig({});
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

  it("provides safe bootstrap and prevents cross-origin session creation", async () => {
    const result = await request(app)
      .get("/api/bootstrap")
      .set("Host", host)
      .expect(200);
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
});
