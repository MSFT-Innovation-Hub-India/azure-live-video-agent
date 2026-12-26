import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const catalog = vi.hoisted(() => ({ articles: vi.fn() }));
vi.mock("../../src/scenarios/shop-the-look/taxonomy.ts", () => ({
  getCatalogArticles: catalog.articles,
  getTaxonomy: vi.fn(),
  resolveCategory: vi.fn(),
  normalizeCategory: vi.fn(),
}));
import { createApp } from "../../src/server/app.ts";
import { loadConfig } from "../../src/server/config.ts";
import { AppError } from "../../src/server/errors.ts";
import type { Sessions } from "../../src/server/sessions.ts";

describe("optional catalog browsing API", () => {
  const config = loadConfig({
    AZURE_OPENAI_ENDPOINT: "https://example-resource.openai.azure.com",
  });
  const host = `127.0.0.1:${config.port}`;
  const route = "/api/shop/catalog-articles";
  let app: ReturnType<typeof createApp>;
  let cookies: string[];
  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    catalog.articles.mockReset().mockResolvedValue({
      articleTypes: [{ name: "Tshirts", count: 7070 }],
    });
    app = createApp(config, {} as Sessions);
    const bootstrap = await request(app)
      .get("/api/bootstrap")
      .set("Host", host)
      .expect(200);
    cookies = bootstrap.headers["set-cookie"] as unknown as string[];
  });
  afterEach(() => vi.restoreAllMocks());

  const get = () =>
    request(app).get(route).set("Host", host).set("Cookie", cookies);

  it("returns only article names/counts after bootstrap before any live session", async () => {
    const result = await get().set("Sec-Fetch-Site", "same-origin").expect(200);
    expect(result.body).toEqual({
      articleTypes: [{ name: "Tshirts", count: 7070 }],
    });
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(result.headers["access-control-allow-origin"]).toBeUndefined();
    expect(catalog.articles.mock.calls[0]![0]).toBeInstanceOf(AbortSignal);
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
      "Tshirts",
    );
  });

  it("denies missing owner cookies, unconfigured hosts and cross-origin requests without retrieval", async () => {
    await request(app)
      .get(route)
      .set("Host", host)
      .expect(401)
      .expect("Cache-Control", "no-store");
    await get()
      .set("Host", "attacker.example")
      .expect(403)
      .expect("Cache-Control", "no-store");
    await get().set("Origin", "https://attacker.example").expect(403);
    await get().set("Origin", "not an origin").expect(403);
    expect(catalog.articles).not.toHaveBeenCalled();
  });

  it.each(["/API/shop/catalog-articles", "/Api/Shop/Catalog-Articles"])(
    "protects mixed-case route %s with owner, host, origin and no-store checks",
    async (path) => {
      await request(app)
        .get(path)
        .set("Host", host)
        .expect(401)
        .expect("Cache-Control", "no-store");
      await request(app)
        .get(path)
        .set("Host", "attacker.example")
        .set("Cookie", cookies)
        .expect(403)
        .expect("Cache-Control", "no-store");
      await request(app)
        .get(path)
        .set("Host", host)
        .set("Cookie", cookies)
        .set("Origin", "https://attacker.example")
        .expect(403)
        .expect("Cache-Control", "no-store");
      expect(catalog.articles).not.toHaveBeenCalled();
      await request(app)
        .get(path)
        .set("Host", host)
        .set("Cookie", cookies)
        .expect(200)
        .expect("Cache-Control", "no-store");
    },
  );

  it("keeps mixed-case bootstrap available without an existing owner cookie", async () => {
    const response = await request(app)
      .get("/API/BOOTSTRAP")
      .set("Host", host)
      .expect(200)
      .expect("Cache-Control", "no-store");
    expect(response.headers["set-cookie"]?.[0]).toContain("live_owner=");
  });

  it.each(["cross-site", "same-site", "none"])(
    "denies Fetch Metadata %s without retrieval",
    async (site) => {
      await get().set("Sec-Fetch-Site", site).expect(403);
      expect(catalog.articles).not.toHaveBeenCalled();
    },
  );

  it("rejects query text instead of sending it to Search or logs", async () => {
    await get().query({ query: "private user text" }).expect(400);
    expect(catalog.articles).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
      "private user text",
    );
  });

  it.each([
    [
      new Error("private provider endpoint and credential"),
      503,
      "shop_catalog_unavailable",
    ],
    [
      new AppError(502, "shop_taxonomy", "private provider details"),
      503,
      "shop_catalog_unavailable",
    ],
    [new AppError(504, "shop_timeout", "private details"), 504, "shop_timeout"],
    [new AppError(429, "shop_busy", "private details"), 429, "shop_busy"],
  ])(
    "sanitizes failures and lets a subsequent request retry",
    async (error, status, code) => {
      catalog.articles.mockRejectedValueOnce(error);
      const failed = await get()
        .expect(status as number)
        .expect("Cache-Control", "no-store");
      expect(failed.body.code).toBe(code);
      expect(
        JSON.stringify([failed.body, vi.mocked(console.log).mock.calls]),
      ).not.toContain("private");
      await get().expect(200);
      expect(catalog.articles).toHaveBeenCalledTimes(2);
    },
  );

  it("cancels a disconnected browser's waiter and allows retry", async () => {
    let signal!: AbortSignal;
    catalog.articles.mockImplementationOnce((requestSignal: AbortSignal) => {
      signal = requestSignal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new AppError(499, "shop_cancelled", "cancelled")),
          { once: true },
        );
      });
    });
    const server = app.listen(0);
    try {
      const pending = request(server)
        .get(route)
        .set("Host", host)
        .set("Cookie", cookies);
      pending.end(() => {});
      await vi.waitFor(() => expect(signal).toBeDefined());
      pending.abort();
      await vi.waitFor(() => expect(signal.aborted).toBe(true));
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
    await get().expect(200);
  });
});
