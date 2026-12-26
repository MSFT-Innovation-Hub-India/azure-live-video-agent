import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { LiveConnection } from "../../src/server/azure-live.ts";
import { createApp } from "../../src/server/app.ts";
import { loadConfig } from "../../src/server/config.ts";
import { Sessions } from "../../src/server/sessions.ts";
import { validateJpeg } from "../../src/server/jpeg.ts";
import { executeTool, getScenario } from "../../src/server/scenarios.ts";

vi.mock("../../src/scenarios/shop-the-look/catalog.ts", () => ({
  configuredImageHost: () => "images.example.com",
  createCatalogSearchScope: (onActivity: unknown) => ({
    operationId: "test-operation",
    onActivity,
    textVectors: new Map(),
    imageVectors: new Map(),
  }),
  searchCatalog: vi.fn(),
}));
vi.mock(
  "../../src/scenarios/shop-the-look/taxonomy.ts",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../src/scenarios/shop-the-look/taxonomy.ts")
      >();
    const { taxonomy } = await import("./taxonomy-fixture.ts");
    return { ...actual, getTaxonomy: vi.fn(async () => taxonomy) };
  },
);

import { searchCatalog } from "../../src/scenarios/shop-the-look/catalog.ts";
import { getTaxonomy } from "../../src/scenarios/shop-the-look/taxonomy.ts";
import { taxonomy } from "./taxonomy-fixture.ts";

function fixture() {
  let handler: (value: unknown) => void = () => undefined;
  const connection: LiveConnection = {
    id: "provider-test",
    sdp: "test-answer",
    send: vi.fn(),
    dispose: vi.fn(),
    subscribe: (event) => {
      handler = event;
    },
  };
  const config = loadConfig({
    AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
  });
  const sessions = new Sessions(
    { create: vi.fn(async () => connection) },
    config,
  );
  const call = (
    id: string,
    mode: "text" | "image",
    query = "shirt",
    changes: Record<string, unknown> = {},
  ) =>
    handler({
      type: "response.event",
      delegation_id: `delegation-${id}`,
      event: {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          call_id: id,
          name: "search_catalog",
          arguments: JSON.stringify({
            mode,
            query,
            categories: ["shirt"],
            allowCompanions: true,
            recipient: "self",
            recipientSlot: "unknown",
            department: "all",
            unisex: "unknown",
            season: "unknown",
            occasion: "",
            budgetIntent: "none",
            priceConstraint: null,
            ...changes,
          }),
        },
      },
    });
  return {
    sessions,
    config,
    connection,
    call,
    emit: (value: unknown) => handler(value),
  };
}

const jpeg = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 32, 0, 32, 1, 1, 0x11, 0, 0xff, 0xda, 0,
  8, 1, 1, 0, 0, 63, 0, 0, 0xff, 0xd9,
]);

describe("shopping image validation", () => {
  it("accepts bounded JPEG headers and rejects malformed or oversized captures", () => {
    expect(() => validateJpeg(jpeg)).not.toThrow();
    expect(() => validateJpeg(Buffer.from("not jpeg"))).toThrow();
    expect(() => validateJpeg(jpeg.subarray(0, 15))).toThrow();
    const oversizedDimensions = Buffer.from(jpeg);
    oversizedDimensions[7] = 0x20;
    expect(() => validateJpeg(oversizedDimensions)).toThrow();
    expect(() => validateJpeg(Buffer.alloc(2 * 1024 * 1024 + 1))).toThrow();
  });
});

describe("shopping session isolation", () => {
  beforeEach(() => {
    vi.mocked(searchCatalog).mockReset();
    vi.mocked(getTaxonomy).mockReset().mockResolvedValue(taxonomy);
  });

  it("publishes correlated activity only to the owning session and suppresses it after close", async () => {
    let activity: (() => void) | undefined;
    vi.mocked(searchCatalog).mockImplementation(
      async (_query, _image, _signal, scope) => {
        activity = () =>
          scope?.onActivity?.({
            operationId: "operation",
            stage: "text_embedding",
            status: "started",
          });
        activity();
        return [];
      },
    );
    const f = fixture();
    const other = fixture();
    const first = await f.sessions.create("one", "shop-the-look", "offer");
    const second = await other.sessions.create("two", "shop-the-look", "offer");
    const firstNotices = vi.fn();
    const secondNotices = vi.fn();
    f.sessions.subscribe("one", first.id, firstNotices);
    other.sessions.subscribe("two", second.id, secondNotices);
    f.call("activity", "text");
    await vi.waitFor(() =>
      expect(firstNotices).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({
            kind: "activity",
            requestId: expect.any(String),
            operationId: "operation",
            stage: "text_embedding",
            status: "started",
          }),
        }),
      ),
    );
    expect(
      secondNotices.mock.calls.some(
        ([notice]) => notice.event?.kind === "activity",
      ),
    ).toBe(false);
    f.sessions.close("one", first.id);
    firstNotices.mockClear();
    activity?.();
    expect(firstNotices).not.toHaveBeenCalled();
    other.sessions.close("two", second.id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
    other.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("starts taxonomy warming without delaying session creation and cancels it on close", async () => {
    let warmSignal: AbortSignal | undefined;
    vi.mocked(getTaxonomy).mockImplementation((signal) => {
      warmSignal = signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => reject(new Error("cancelled")),
          {
            once: true,
          },
        );
      });
    });
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    await vi.waitFor(() => expect(warmSignal).toBeDefined());
    expect(warmSignal?.aborted).toBe(false);
    f.sessions.close("owner", id);
    expect(warmSignal?.aborted).toBe(true);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("does not fail session startup if warming fails", async () => {
    vi.mocked(getTaxonomy).mockRejectedValue(new Error("private failure"));
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    await vi.waitFor(() => expect(getTaxonomy).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(logged).toHaveBeenCalledWith(
        JSON.stringify({
          event: "scenario_preparation_failed",
          scenario: "shop-the-look",
        }),
      ),
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain("private failure");
    expect(() => f.sessions.heartbeat("owner", id)).not.toThrow();
    f.sessions.close("owner", id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
    logged.mockRestore();
  });

  it("cancels only the warmup belonging to the closed session", async () => {
    const signals: AbortSignal[] = [];
    vi.mocked(getTaxonomy).mockImplementation((signal) => {
      signals.push(signal!);
      return new Promise((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => reject(new Error("cancelled")),
          {
            once: true,
          },
        );
      });
    });
    const f = fixture();
    const first = await f.sessions.create("one", "shop-the-look", "offer");
    const second = await f.sessions.create("two", "shop-the-look", "offer");
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    f.sessions.close("one", first.id);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    f.sessions.close("two", second.id);
    expect(signals[1]?.aborted).toBe(true);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("does not warm shopping taxonomy for other scenarios", async () => {
    const f = fixture();
    const { id } = await f.sessions.create("owner", "live-questions", "offer");
    await Promise.resolve();
    expect(getTaxonomy).not.toHaveBeenCalled();
    f.sessions.close("owner", id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("returns catalog taxonomy to the delegated model through the sideband", async () => {
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    f.emit({
      type: "response.event",
      event: {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          call_id: "taxonomy-call",
          name: "get_catalog_taxonomy",
          arguments: "{}",
        },
      },
    });
    await vi.waitFor(() =>
      expect(f.connection.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "response.item.create",
          item: expect.objectContaining({
            type: "function_call_output",
            call_id: "taxonomy-call",
            output: expect.any(String),
          }),
        }),
      ),
    );
    const call = vi
      .mocked(f.connection.send)
      .mock.calls.find(([event]) => event.type === "response.item.create")?.[0];
    expect(call?.item).toBeDefined();
    const item = call?.item as { output: string };
    expect(JSON.parse(item.output).hierarchy).toEqual(
      expect.arrayContaining([
        { masterCategory: "Footwear", subCategories: ["Shoes"] },
      ]),
    );
    expect(searchCatalog).not.toHaveBeenCalled();
    vi.mocked(searchCatalog).mockResolvedValueOnce([
      { id: "shoe", description: "Shoe", category: "Shoes" },
    ]);
    f.call("shoe-search", "text", "shoe", {
      categories: ["shoes"],
      allowCompanions: false,
    });
    await vi.waitFor(() =>
      expect(searchCatalog).toHaveBeenCalledWith(
        expect.objectContaining({
          category: { field: "subCategory", value: "Shoes" },
        }),
        undefined,
        expect.any(AbortSignal),
        expect.objectContaining({ operationId: expect.any(String) }),
      ),
    );
    f.sessions.close("owner", id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("keeps a budget inside one session and does not carry it to the next", async () => {
    vi.mocked(searchCatalog).mockResolvedValue([
      {
        id: "1",
        description: "shirt",
        category: "Shirts",
        price: { amount: 25, currency: "INR" },
      },
    ]);
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    const notice = vi.fn();
    f.sessions.subscribe("owner", id, notice);
    const priceConstraint = {
      currency: "INR",
      lower: null,
      upper: { amount: 100, inclusive: false },
    };
    f.call("price-set", "text", "shirt", {
      budgetIntent: "set",
      priceConstraint,
    });
    await vi.waitFor(() =>
      expect(
        notice.mock.calls.some(([item]) => item.event?.kind === "complete"),
      ).toBe(true),
    );
    f.call("price-keep", "text", "shirt", { budgetIntent: "keep" });
    await vi.waitFor(() => expect(searchCatalog).toHaveBeenCalledTimes(2));
    expect(vi.mocked(searchCatalog).mock.lastCall?.[0].priceConstraint).toEqual(
      priceConstraint,
    );
    await vi.waitFor(() =>
      expect(
        notice.mock.calls.filter(([item]) => item.event?.kind === "complete"),
      ).toHaveLength(2),
    );
    expect(
      notice.mock.calls.some(
        ([item]) =>
          item.event?.kind === "results" &&
          item.event.groups[0]?.products[0]?.price?.amount === 25,
      ),
    ).toBe(true);
    f.sessions.close("owner", id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });

    const next = await f.sessions.create("owner", "shop-the-look", "offer");
    const nextNotice = vi.fn();
    f.sessions.subscribe("owner", next.id, nextNotice);
    f.call("new-session", "text", "shirt", { budgetIntent: "keep" });
    await vi.waitFor(() =>
      expect(
        nextNotice.mock.calls.some(([item]) => item.event?.kind === "error"),
      ).toBe(true),
    );
    expect(searchCatalog).toHaveBeenCalledTimes(2);
    f.sessions.close("owner", next.id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("accepts a consented JPEG through the owned session API", async () => {
    vi.mocked(searchCatalog).mockResolvedValueOnce([]);
    const f = fixture();
    const app = createApp(f.config, f.sessions);
    const host = `127.0.0.1:${f.config.port}`;
    const bootstrap = await request(app)
      .get("/api/bootstrap")
      .set("Host", host);
    const cookies = bootstrap.headers["set-cookie"];
    if (!cookies) throw new Error("Missing browser identity cookie.");
    const owner = String(cookies[0]).match(/live_owner=([a-f0-9-]{36})/)?.[1];
    if (!owner) throw new Error("Missing browser identity.");
    const created = await request(app)
      .post("/api/sessions")
      .set("Host", host)
      .set("Origin", `http://${host}`)
      .set("Cookie", cookies)
      .send({
        scenarioId: "shop-the-look",
        sdp: "v=0\r\nm=audio\r\nm=video\r\n",
      })
      .expect(201);
    const id: string = created.body.id;
    const notice = vi.fn();
    f.sessions.subscribe(owner, id, notice);
    f.call("capture-api", "image");
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ kind: "capture" }),
        }),
      ),
    );
    const capture = notice.mock.calls
      .map(([item]) => item.event)
      .find((event) => event?.kind === "capture");
    await request(app)
      .post(`/api/sessions/${id}/captures/${capture.requestId}`)
      .set("Host", host)
      .set("Origin", `http://${host}`)
      .set("Cookie", cookies)
      .set("Content-Type", "image/jpeg")
      .send(jpeg)
      .expect(204);
    await vi.waitFor(() =>
      expect(searchCatalog).toHaveBeenCalledWith(
        expect.objectContaining({ mode: "image" }),
        expect.any(Uint8Array),
        expect.any(AbortSignal),
        expect.objectContaining({ operationId: expect.any(String) }),
      ),
    );
    f.sessions.close(owner, id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("cancels a capture without sending an image or replaying the request", async () => {
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    const notice = vi.fn();
    f.sessions.subscribe("owner", id, notice);
    f.call("cancel", "image");
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ kind: "capture" }),
        }),
      ),
    );
    const capture = notice.mock.calls
      .map(([item]) => item.event)
      .find((event) => event?.kind === "capture");
    f.sessions.provideCapture("owner", id, capture.requestId, null);
    await vi.waitFor(() => expect(f.connection.send).toHaveBeenCalledTimes(2));
    expect(searchCatalog).not.toHaveBeenCalled();
    const replay = vi.fn();
    f.sessions.subscribe("owner", id, replay);
    expect(replay).not.toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({ kind: "capture" }),
      }),
    );
    f.sessions.close("owner", id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("expires unanswered capture requests without searching", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
      const notice = vi.fn();
      f.sessions.subscribe("owner", id, notice);
      f.call("timeout", "image");
      await vi.advanceTimersByTimeAsync(0);
      const capture = notice.mock.calls
        .map(([item]) => item.event)
        .find((event) => event?.kind === "capture");
      expect(capture).toBeDefined();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(searchCatalog).not.toHaveBeenCalled();
      expect(() =>
        f.sessions.provideCapture("owner", id, capture.requestId, jpeg),
      ).toThrow();
      f.sessions.close("owner", id);
      f.emit({ type: "session.closed", usage: { seconds: 1 } });
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("shopping scenario tools", () => {
    it("runs independent exact primary searches for explicit categories", async () => {
      const products = [
        {
          id: "1",
          description: "A tee",
          category: "Tshirts",
          categoryLabels: ["Tshirts", "Topwear", "Apparel"],
        },
        {
          id: "2",
          description: "Sunglasses",
          category: "Sunglasses",
          categoryLabels: ["Sunglasses", "Accessories"],
        },
      ];
      vi.mocked(searchCatalog).mockResolvedValue(products);
      const emit = vi.fn();
      const context = {
        signal: new AbortController().signal,
        state: new Map(),
        capture: vi.fn(),
        emit,
        image: vi.fn(),
      };
      const scenario = getScenario("shop-the-look");
      const run = (categories: string[]) =>
        executeTool(
          scenario,
          "search_catalog",
          JSON.stringify({
            query: "casual look",
            categories,
            allowCompanions: true,
            mode: "text",
            recipient: "self",
            recipientSlot: "unknown",
            department: "all",
            unisex: "unknown",
            season: "unknown",
            occasion: "",
            budgetIntent: "none",
            priceConstraint: null,
          }),
          context,
        );
      const result = await run(["Tshirts", "sunglasses"]);
      expect(JSON.parse(result.output).products).toEqual(
        expect.arrayContaining([
          {
            id: "1",
            description: "A tee",
            category: "Tshirts",
            phase: "primary",
          },
          {
            id: "2",
            description: "Sunglasses",
            category: "Sunglasses",
            phase: "primary",
          },
        ]),
      );
      expect(searchCatalog).toHaveBeenCalledTimes(2);
      expect(
        emit.mock.calls.filter(([event]) => event.kind === "results"),
      ).toHaveLength(2);
      await expect(
        executeTool(getScenario("live-questions"), "search_catalog", "{}"),
      ).rejects.toMatchObject({ code: "unknown_tool" });
    });
  });

  it("requires ownership and a single-use pending capture", async () => {
    vi.mocked(searchCatalog).mockResolvedValueOnce([]);
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    const notice = vi.fn();
    f.sessions.subscribe("owner", id, notice);
    f.call("image", "image");
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ kind: "capture" }),
        }),
      ),
    );
    const capture = notice.mock.calls
      .map(([item]) => item.event)
      .find((event) => event?.kind === "capture");
    expect(() =>
      f.sessions.provideCapture("other", id, capture.requestId, jpeg),
    ).toThrow();
    expect(() =>
      f.sessions.provideCapture(
        "owner",
        id,
        capture.requestId,
        Buffer.from("bad"),
      ),
    ).toThrow();
    f.sessions.provideCapture("owner", id, capture.requestId, jpeg);
    expect(() =>
      f.sessions.provideCapture("owner", id, capture.requestId, jpeg),
    ).toThrow();
    await vi.waitFor(() => expect(searchCatalog).toHaveBeenCalled());
    f.sessions.close("owner", id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("does not publish an older search after a newer search succeeds", async () => {
    let resolveOld!: (value: Awaited<ReturnType<typeof searchCatalog>>) => void;
    vi.mocked(searchCatalog)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce([
        { id: "new", description: "New shirt", category: "Shirts" },
      ]);
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    const notice = vi.fn();
    f.sessions.subscribe("owner", id, notice);
    f.call("old", "text", "old shirt");
    await vi.waitFor(() => expect(resolveOld).toBeTypeOf("function"));
    f.call("new", "text", "new shirt");
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({
            kind: "results",
            groups: expect.arrayContaining([
              expect.objectContaining({
                products: expect.arrayContaining([
                  expect.objectContaining({ id: "new" }),
                ]),
              }),
            ]),
          }),
        }),
      ),
    );
    resolveOld([{ id: "old", description: "Old shirt", category: "Shirts" }]);
    await vi.waitFor(() => expect(f.connection.send).toHaveBeenCalledTimes(3));
    expect(
      vi
        .mocked(f.connection.send)
        .mock.calls.filter(([event]) => event.type === "response.create"),
    ).toHaveLength(1);
    const results = notice.mock.calls
      .map(([item]) => item.event)
      .filter((event) => event?.kind === "results");
    expect(results).toHaveLength(1);
    f.sessions.close("owner", id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("retains and deduplicates images across searches, while enforcing ownership and close", async () => {
    vi.mocked(searchCatalog)
      .mockResolvedValueOnce([
        {
          id: "one",
          description: "A shirt",
          category: "Shirts",
          imageUrl: "https://images.example.com/item.jpg",
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "two",
          description: "A hat",
          category: "Shirts",
          imageUrl: "https://images.example.com/hat.jpg",
        },
        {
          id: "one",
          description: "A shirt",
          category: "Shirts",
          imageUrl: "https://images.example.com/item.jpg",
        },
      ])
      .mockRejectedValueOnce(new Error("Catalog unavailable"));
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    const notice = vi.fn();
    f.sessions.subscribe("owner", id, notice);
    f.call("result", "text");
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ kind: "results" }),
        }),
      ),
    );
    const first = notice.mock.calls
      .map(([item]) => item.event)
      .find((item) => item?.kind === "results");
    const firstPath = first.groups[0].products[0].imageUrl;
    const firstToken = firstPath.split("/").pop();
    f.call("second", "text", "hat");
    await vi.waitFor(() =>
      expect(
        notice.mock.calls.filter(([item]) => item.event?.kind === "results"),
      ).toHaveLength(2),
    );
    const second = notice.mock.calls
      .map(([item]) => item.event)
      .filter((item) => item?.kind === "results")[1];
    const products = second.groups.flatMap(
      (group: { products: { id: string; imageUrl: string }[] }) =>
        group.products,
    );
    const secondToken = products
      .find((product: { id: string }) => product.id === "two")
      .imageUrl.split("/")
      .pop();
    expect(
      products.find((product: { id: string }) => product.id === "one").imageUrl,
    ).toBe(firstPath);
    expect(f.sessions.image("owner", firstToken)).toBe(
      "https://images.example.com/item.jpg",
    );
    expect(f.sessions.image("owner", secondToken)).toBe(
      "https://images.example.com/hat.jpg",
    );
    expect(() => f.sessions.image("other", firstToken)).toThrow();
    expect(() => f.sessions.image("other", secondToken)).toThrow();
    f.call("failure", "text", "unavailable");
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ kind: "error" }),
        }),
      ),
    );
    expect(f.sessions.image("owner", firstToken)).toBe(
      "https://images.example.com/item.jpg",
    );
    expect(f.sessions.image("owner", secondToken)).toBe(
      "https://images.example.com/hat.jpg",
    );
    f.sessions.close("owner", id);
    expect(() => f.sessions.image("owner", firstToken)).toThrow();
    expect(() => f.sessions.image("owner", secondToken)).toThrow();
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("keeps all images available for the full tool-call budget", async () => {
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    const tokens: string[] = [];
    type Result = { groups: { products: { imageUrl: string }[] }[] };
    let resolveResult: (value: Result) => void = () => undefined;
    f.sessions.subscribe("owner", id, (notice) => {
      if (
        notice.type === "scenario" &&
        (notice.event as { kind?: string })?.kind === "results"
      )
        resolveResult(notice.event as Result);
    });
    for (let search = 0; search < 50; search++) {
      vi.mocked(searchCatalog).mockResolvedValueOnce(
        Array.from({ length: 20 }, (_, item) => ({
          id: `${search}-${item}`,
          description: "A product",
          category: "Shirts",
          imageUrl: `https://images.example.com/${search}-${item}.jpg`,
        })),
      );
      const result = new Promise<Result>((resolve) => {
        resolveResult = resolve;
      });
      f.call(`search-${search}`, "text");
      const event = await result;
      const group = event.groups[0];
      if (!group) throw new Error("Missing product group.");
      tokens.push(
        ...group.products.map((product) =>
          product.imageUrl.slice(product.imageUrl.lastIndexOf("/") + 1),
        ),
      );
    }
    expect(tokens).toHaveLength(1000);
    expect(new Set(tokens).size).toBe(1000);
    for (const [index, token] of tokens.entries()) {
      expect(f.sessions.image("owner", token)).toBe(
        `https://images.example.com/${Math.floor(index / 20)}-${index % 20}.jpg`,
      );
    }
    f.sessions.close("owner", id);
    expect(() => f.sessions.image("owner", tokens[0]!)).toThrow();
    expect(() => f.sessions.image("owner", tokens[999]!)).toThrow();
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });

  it("bounds each category result without invalidating earlier images", async () => {
    const first = {
      id: "first",
      description: "A product",
      category: "Shirts",
      imageUrl: "https://images.example.com/first.jpg",
    };
    vi.mocked(searchCatalog)
      .mockResolvedValueOnce([first])
      .mockResolvedValueOnce([
        ...Array.from({ length: 999 }, (_, item) => ({
          id: `${item}`,
          description: "A product",
          category: "Shirts",
          imageUrl: `https://images.example.com/${item}.jpg`,
        })),
        { ...first, id: "duplicate-url" },
        {
          ...first,
          id: "overflow",
          imageUrl: "https://images.example.com/overflow.jpg",
        },
      ]);
    const f = fixture();
    const { id } = await f.sessions.create("owner", "shop-the-look", "offer");
    const notice = vi.fn();
    f.sessions.subscribe("owner", id, notice);
    f.call("first", "text");
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ kind: "results" }),
        }),
      ),
    );
    const token = notice.mock.calls
      .map(([item]) => item.event)
      .find((event) => event?.kind === "results")
      .groups[0].products[0].imageUrl.split("/")
      .pop();
    f.call("overflow", "text");
    await vi.waitFor(() =>
      expect(
        notice.mock.calls.filter(([item]) => item.event?.kind === "results"),
      ).toHaveLength(2),
    );
    const second = notice.mock.calls.filter(
      ([item]) => item.event?.kind === "results",
    )[1]![0].event;
    expect(second.groups[0].products).toHaveLength(20);
    expect(f.sessions.image("owner", token)).toBe(first.imageUrl);
    f.sessions.close("owner", id);
    f.emit({ type: "session.closed", usage: { seconds: 1 } });
  });
});
