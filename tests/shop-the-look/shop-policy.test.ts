import { beforeEach, describe, expect, it, vi } from "vitest";
import { executeTool, getScenario } from "../../src/server/scenarios.ts";

vi.mock("../../src/scenarios/shop-the-look/catalog.ts", () => ({
  configuredImageHost: () => "images.example.com",
  createCatalogSearchScope: () => ({
    operationId: "test-operation",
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

const request = {
  query: "casual look",
  categories: ["Tshirts", "trousers"],
  allowCompanions: true,
  recipient: "self",
  recipientSlot: "unknown",
  department: "men",
  unisex: "unknown",
  season: "unknown",
  occasion: "",
  mode: "text",
  budgetIntent: "none",
  priceConstraint: null,
};

function harness() {
  const controller = new AbortController();
  const context = {
    signal: controller.signal,
    state: new Map<string, unknown>(),
    capture: vi.fn(),
    emit: vi.fn(),
    image: vi.fn(),
  };
  const run = (changes: Record<string, unknown> = {}) =>
    executeTool(
      getScenario("shop-the-look"),
      "search_catalog",
      JSON.stringify({ ...request, ...changes }),
      context,
    );
  return { controller, context, run };
}

beforeEach(() => {
  vi.mocked(getTaxonomy).mockReset();
  vi.mocked(getTaxonomy).mockResolvedValue(taxonomy);
  vi.mocked(searchCatalog).mockReset();
  vi.mocked(searchCatalog).mockImplementation(async ({ category }) => [
    {
      id: category.value,
      description: category.value,
      category: category.value,
    },
    { id: "unrelated", description: "wrong", category: "Sunglasses" },
  ]);
});

describe("shopping orchestration", () => {
  it("exposes catalog hierarchy only through the shopping scenario", async () => {
    const h = harness();
    const result = await executeTool(
      getScenario("shop-the-look"),
      "get_catalog_taxonomy",
      "{}",
      h.context,
    );
    expect(JSON.parse(result.output).hierarchy).toEqual(taxonomy.hierarchy);
    await expect(
      executeTool(
        getScenario("live-questions"),
        "get_catalog_taxonomy",
        "{}",
        h.context,
      ),
    ).rejects.toMatchObject({ code: "unknown_tool" });
  });

  it("resolves newly discovered product categories without code changes", async () => {
    vi.mocked(getTaxonomy).mockResolvedValueOnce({
      ...taxonomy,
      articleType: [...taxonomy.articleType, "Rain Jackets"],
    });
    const h = harness();
    const result = JSON.parse(
      (await h.run({ categories: ["Rain Jackets"], allowCompanions: false }))
        .output,
    );
    expect(result.products).toMatchObject([{ category: "Rain Jackets" }]);
    expect(searchCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        category: { field: "articleType", value: "Rain Jackets" },
      }),
      undefined,
      expect.any(AbortSignal),
      expect.objectContaining({ operationId: expect.any(String) }),
    );
  });

  it("reports taxonomy failure without broadening the search", async () => {
    vi.mocked(getTaxonomy).mockRejectedValueOnce(
      new Error("provider unavailable"),
    );
    const h = harness();
    const result = JSON.parse((await h.run({ categories: ["shoes"] })).output);
    expect(result.errors).toEqual([
      "The catalog search could not be completed.",
    ]);
    expect(searchCatalog).not.toHaveBeenCalled();
  });

  it("keeps dynamic shoes and socks in separate requested groups", async () => {
    const h = harness();
    const result = JSON.parse(
      (await h.run({ categories: ["shoes", "socks"] })).output,
    );
    expect(
      vi.mocked(searchCatalog).mock.calls.map(([q]) => q.category),
    ).toEqual([
      { field: "subCategory", value: "Shoes" },
      { field: "articleType", value: "Socks" },
    ]);
    expect(
      result.products.map((item: { category: string }) => item.category),
    ).toEqual(["Shoes", "Socks"]);
  });

  it("respects an explicit opt-out from companions for a single category", async () => {
    const h = harness();
    const result = JSON.parse(
      (
        await h.run({
          query: "only sunglasses, no other categories",
          categories: ["sunglasses"],
          allowCompanions: false,
        })
      ).output,
    );
    expect(searchCatalog).toHaveBeenCalledOnce();
    expect(vi.mocked(searchCatalog).mock.calls[0]![0].category).toEqual({
      field: "articleType",
      value: "Sunglasses",
    });
    expect(
      result.products.every(
        (product: { phase: string }) => product.phase === "primary",
      ),
    ).toBe(true);
    const events = h.context.emit.mock.calls.map(([event]) => event);
    expect(events.some((event) => event.phase === "secondary")).toBe(false);
    expect(events.at(-1)).toMatchObject({ kind: "complete" });
  });

  it("rejects a non-boolean companion flag before searching", async () => {
    const h = harness();
    const result = JSON.parse(
      (await h.run({ categories: ["sunglasses"], allowCompanions: "false" }))
        .output,
    );
    expect(result.errors).toHaveLength(1);
    expect(searchCatalog).not.toHaveBeenCalled();
    expect(h.context.emit.mock.calls.map(([event]) => event.kind)).toEqual([
      "searching",
      "error",
      "complete",
    ]);
  });

  it("asks for a style preference before searching shoes and socks", async () => {
    const h = harness();
    const result = JSON.parse(
      (
        await h.run({
          query: "shoes and socks",
          categories: ["shoes", "socks"],
          department: "unknown",
        })
      ).output,
    );
    expect(searchCatalog).not.toHaveBeenCalled();
    expect(result.errors[0]).toContain("confirm whether you want");
    expect(h.context.state.has("shop:departments")).toBe(false);
  });

  it("propagates a soft heat-related season cue while restricting the requested handbag category", async () => {
    const h = harness();
    await h.run({
      query: "lightweight bag for hot weather",
      categories: ["handbag"],
      season: "Summer",
      occasion: "outdoor event",
    });

    expect(searchCatalog).toHaveBeenCalledOnce();
    expect(searchCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "lightweight bag for hot weather Summer outdoor event",
        category: { field: "articleType", value: "Handbags" },
      }),
      undefined,
      expect.any(AbortSignal),
      expect.objectContaining({ operationId: expect.any(String) }),
    );
  });

  it("announces validated context before capture and completes a search without secondary", async () => {
    const h = harness();
    h.context.capture.mockImplementation(async () => {
      expect(h.context.emit.mock.calls.map(([event]) => event.kind)).toEqual([
        "searching",
        "context",
      ]);
      return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    });
    await h.run({ mode: "image", categories: ["handbag"] });
    const events = h.context.emit.mock.calls.map(([event]) => event);
    const id = events[0].requestId;
    expect(events[1]).toEqual({
      kind: "context",
      requestId: id,
      recipient: "self",
      department: "men",
      includeUnisex: true,
    });
    expect(events.at(-1)).toEqual({
      kind: "complete",
      requestId: id,
      recipient: "self",
    });
    expect(events.filter((event) => event.kind === "complete")).toHaveLength(1);
  });

  it("completes correlated validation failures without emitting context", async () => {
    for (const changes of [
      { categories: ["unknown product"] },
      { department: "invalid" },
    ]) {
      const h = harness();
      await h.run(changes);
      const events = h.context.emit.mock.calls.map(([event]) => event);
      expect(events.map((event) => event.kind)).toEqual([
        "searching",
        "error",
        "complete",
      ]);
      expect(events[1].requestId).toBe(events[0].requestId);
      expect(events[2].requestId).toBe(events[0].requestId);
    }
  });

  it("correlates malformed JSON errors without echoing untrusted arguments", async () => {
    const h = harness();
    const result = await executeTool(
      getScenario("shop-the-look"),
      "search_catalog",
      "{private",
      h.context,
    );
    const events = h.context.emit.mock.calls.map(([event]) => event);
    expect(events.map((event) => event.kind)).toEqual([
      "searching",
      "error",
      "complete",
    ]);
    expect(events[0].recipient).toBe("unknown");
    expect(events[2].recipient).toBe("unknown");
    expect(events[2].requestId).toBe(events[0].requestId);
    expect(result.output).not.toContain("private");
  });

  it("remembers and corrects explicit unisex exclusions without bleeding to another recipient", async () => {
    const h = harness();
    await h.run({
      categories: ["shirts"],
      department: "men",
      unisex: "exclude",
    });
    await h.run({
      categories: ["shirts"],
      department: "unknown",
      unisex: "unknown",
    });
    await h.run({
      categories: ["shirts"],
      recipient: "spouse",
      department: "women",
      unisex: "unknown",
    });
    await h.run({
      categories: ["shirts"],
      department: "unknown",
      unisex: "include",
    });
    expect(
      vi.mocked(searchCatalog).mock.calls.map(([query]) => query.includeUnisex),
    ).toEqual([false, false, true, true]);
    const contexts = h.context.emit.mock.calls
      .map(([event]) => event)
      .filter((event) => event.kind === "context");
    expect(
      contexts.map((event) => [
        event.recipient,
        event.department,
        event.includeUnisex,
      ]),
    ).toEqual([
      ["self", "men", false],
      ["self", "men", false],
      ["spouse", "women", true],
      ["self", "men", true],
    ]);
  });

  it("does not cache exclusions for an unidentified other recipient", async () => {
    const h = harness();
    await h.run({
      categories: ["shirts"],
      recipient: "other",
      unisex: "exclude",
    });
    await h.run({
      categories: ["shirts"],
      recipient: "other",
      unisex: "unknown",
    });
    expect(
      vi.mocked(searchCatalog).mock.calls.map(([query]) => query.includeUnisex),
    ).toEqual([false, true]);
  });

  it("asks to resolve a contradictory unisex-only exclusion", async () => {
    const h = harness();
    const result = JSON.parse(
      (
        await h.run({
          categories: ["shirts"],
          department: "unisex",
          unisex: "exclude",
        })
      ).output,
    );
    expect(result.errors[0]).toContain("cannot exclude");
    expect(searchCatalog).not.toHaveBeenCalled();
    expect(h.context.emit.mock.calls.map(([event]) => event.kind)).toEqual([
      "searching",
      "error",
      "complete",
    ]);
  });

  it("asks what glasses means rather than guessing sunglasses", async () => {
    const h = harness();
    const result = JSON.parse(
      (await h.run({ categories: ["glasses"] })).output,
    );
    expect(result.errors[0]).toContain("category observed in the catalog");
    expect(searchCatalog).not.toHaveBeenCalled();
  });
  it("only requests explicit categories, streams correlated primaries and does not add complements", async () => {
    const h = harness();
    const result = JSON.parse((await h.run()).output);
    expect(vi.mocked(searchCatalog).mock.calls.map(([q]) => q)).toEqual([
      expect.objectContaining({
        category: { field: "articleType", value: "Tshirts" },
        department: "men",
      }),
      expect.objectContaining({
        category: { field: "articleType", value: "Trousers" },
        department: "men",
      }),
    ]);
    expect(
      result.products.map((item: { category: string }) => item.category).sort(),
    ).toEqual(["Trousers", "Tshirts"]);
    const events = h.context.emit.mock.calls.map(([event]) => event);
    const id = events[0].requestId;
    expect(events[0]).toEqual({
      kind: "searching",
      recipient: "self",
      requestId: id,
    });
    expect(events.slice(1)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "results",
          requestId: id,
          recipient: "self",
          phase: "primary",
        }),
      ]),
    );
    expect(events.filter((event) => event.phase === "secondary")).toHaveLength(
      0,
    );
  });

  it("retains each recipient's explicit preference only in the owning session", async () => {
    const h = harness();
    await h.run({ categories: ["shirts"], department: "women" });
    await h.run({
      categories: ["shirts"],
      recipient: "spouse",
      department: "men",
    });
    await h.run({ categories: ["shirts"], department: "unknown" });
    await h.run({
      categories: ["shirts"],
      recipient: "spouse",
      department: "unknown",
    });
    expect(
      vi.mocked(searchCatalog).mock.calls.map(([q]) => q.department),
    ).toEqual(["women", "men", "women", "men"]);
    const other = harness();
    const result = JSON.parse(
      (await other.run({ categories: ["shirts"], department: "unknown" }))
        .output,
    );
    expect(result.errors[0]).toContain("confirm whether you want");
    expect(searchCatalog).toHaveBeenCalledTimes(4);
  });

  it("requires a choice for a new recipient and reuses a confirmed choice", async () => {
    const h = harness();
    const first = JSON.parse(
      (await h.run({ categories: ["shirts"], department: "unknown" })).output,
    );
    expect(first.errors[0]).toContain("confirm whether you want");
    expect(searchCatalog).not.toHaveBeenCalled();

    await h.run({ categories: ["shirts"], department: "men" });
    await h.run({ categories: ["shirts"], department: "unknown" });
    const spouse = JSON.parse(
      (
        await h.run({
          categories: ["shirts"],
          recipient: "spouse",
          department: "unknown",
        })
      ).output,
    );
    expect(spouse.errors[0]).toContain("confirm whether you want");
    expect(searchCatalog).toHaveBeenCalledTimes(2);
    await h.run({
      categories: ["shirts"],
      recipient: "spouse",
      department: "women",
    });
    await h.run({ categories: ["shirts"], department: "unknown" });
    expect(
      vi.mocked(searchCatalog).mock.calls.map(([q]) => q.department),
    ).toEqual(["men", "men", "women", "men"]);
  });

  it("never reuses an unspecified other recipient's preference and separates designated slots", async () => {
    const h = harness();
    await h.run({
      categories: ["shirts"],
      recipient: "other",
      department: "women",
    });
    const unknown = JSON.parse(
      (
        await h.run({
          categories: ["shirts"],
          recipient: "other",
          department: "unknown",
        })
      ).output,
    );
    expect(unknown.errors[0]).toContain("confirm whether you want");
    await h.run({
      categories: ["shirts"],
      recipient: "other",
      recipientSlot: "one",
      department: "women",
    });
    const other = JSON.parse(
      (
        await h.run({
          categories: ["shirts"],
          recipient: "other",
          recipientSlot: "two",
          department: "unknown",
        })
      ).output,
    );
    expect(other.errors[0]).toContain("confirm whether you want");
    await h.run({
      categories: ["shirts"],
      recipient: "other",
      recipientSlot: "two",
      department: "men",
    });
    await h.run({
      categories: ["shirts"],
      recipient: "other",
      recipientSlot: "one",
      department: "unknown",
    });
    expect(
      vi.mocked(searchCatalog).mock.calls.map(([q]) => q.department),
    ).toEqual(["women", "women", "men", "women"]);
    expect(h.context.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "searching", recipient: "other:one" }),
    );
    expect(h.context.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "searching", recipient: "other:two" }),
    );
  });

  it("rejects unknown categories without searching", async () => {
    const h = harness();
    expect(
      JSON.parse((await h.run({ categories: ["shirts", "spacesuit"] })).output)
        .errors[0],
    ).toContain("category observed in the catalog");
    expect(searchCatalog).not.toHaveBeenCalled();
    expect(
      h.context.emit.mock.calls.filter(([event]) => event.kind === "error"),
    ).toEqual(
      expect.arrayContaining([
        [
          expect.objectContaining({
            requestId: expect.any(String),
            phase: "primary",
          }),
        ],
      ]),
    );
  });

  it("publishes primary before querying reviewed complements and reports secondary failure", async () => {
    const h = harness();
    vi.mocked(searchCatalog).mockImplementation(async ({ category }) => {
      if (category.value === "Trousers") {
        expect(
          h.context.emit.mock.calls.some(
            ([event]) => event.kind === "results" && event.phase === "primary",
          ),
        ).toBe(true);
        throw new Error("private provider details");
      }
      return [{ id: "1", description: "A tee", category: category.value }];
    });
    const result = JSON.parse(
      (await h.run({ categories: ["Tshirts"] })).output,
    );
    expect(result.products).toEqual([
      { id: "1", description: "A tee", category: "Tshirts", phase: "primary" },
    ]);
    expect(result.errors).toEqual([
      "The secondary search for Trousers failed.",
    ]);
    expect(h.context.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "error",
        phase: "secondary",
        requestId: expect.any(String),
      }),
    );
    const events = h.context.emit.mock.calls.map(([event]) => event);
    expect(events.at(-1)).toEqual({
      kind: "complete",
      requestId: events[0].requestId,
      recipient: "self",
    });
  });

  it("retains a successful primary on partial multi-category failure", async () => {
    const h = harness();
    vi.mocked(searchCatalog).mockImplementation(async ({ category }) => {
      if (category.value === "Trousers") throw new Error("private");
      return [{ id: "1", description: "A tee", category: category.value }];
    });
    const result = JSON.parse((await h.run()).output);
    expect(result.products).toHaveLength(1);
    expect(result.errors).toEqual(["The primary search for Trousers failed."]);
  });

  it("suppresses late secondary events after cancellation following progress", async () => {
    const h = harness();
    let finish!: (value: Awaited<ReturnType<typeof searchCatalog>>) => void;
    vi.mocked(searchCatalog).mockImplementation(({ category }) =>
      category.value === "Tshirts"
        ? Promise.resolve([
            { id: "1", description: "A tee", category: category.value },
          ])
        : new Promise((resolve) => {
            finish = resolve;
          }),
    );
    const pending = h.run({ categories: ["Tshirts"] });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(h.context.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "results", phase: "primary" }),
    );
    h.controller.abort();
    finish([{ id: "2", description: "trousers", category: "Trousers" }]);
    await pending;
    expect(
      h.context.emit.mock.calls.some(([event]) => event.phase === "secondary"),
    ).toBe(false);
    expect(
      h.context.emit.mock.calls.some(([event]) => event.kind === "complete"),
    ).toBe(false);
  });
});
