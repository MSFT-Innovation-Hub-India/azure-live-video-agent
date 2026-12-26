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

const constraint = {
  currency: "INR",
  lower: null,
  upper: { amount: 100, inclusive: false },
};
const request = {
  query: "sunglasses",
  categories: ["sunglasses"],
  allowCompanions: true,
  recipient: "self",
  recipientSlot: "unknown",
  department: "all",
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
  const run = async (changes: Record<string, unknown> = {}) =>
    JSON.parse(
      (
        await executeTool(
          getScenario("shop-the-look"),
          "search_catalog",
          JSON.stringify({ ...request, ...changes }),
          context,
        )
      ).output,
    );
  return { controller, context, run };
}

beforeEach(() => {
  vi.mocked(searchCatalog).mockReset();
  vi.mocked(searchCatalog).mockImplementation(async ({ category }) => [
    {
      id: category.value,
      description: "demo",
      category: category.value,
      price: { amount: 50, currency: "INR" },
    },
  ]);
});

describe("per-item budget orchestration", () => {
  it("uses the same constraint for primary and companions and emits matching prices", async () => {
    const h = harness();
    const result = await h.run({
      budgetIntent: "set",
      priceConstraint: constraint,
    });
    expect(
      vi
        .mocked(searchCatalog)
        .mock.calls.map(([query]) => query.priceConstraint),
    ).toEqual([constraint, constraint]);
    expect(result.products).toHaveLength(2);
    expect(
      result.products.every(
        (product: { price: unknown }) =>
          JSON.stringify(product.price) ===
          JSON.stringify({ amount: 50, currency: "INR" }),
      ),
    ).toBe(true);
    const cards = h.context.emit.mock.calls
      .map(([event]) => event)
      .filter((event) => event.kind === "results")
      .flatMap((event) =>
        event.groups.flatMap(
          (group: { products: unknown[] }) => group.products,
        ),
      );
    expect(cards.map((card: { price: unknown }) => card.price)).toEqual([
      { amount: 50, currency: "INR" },
      { amount: 50, currency: "INR" },
    ]);
  });

  it("keeps, refines, isolates and explicitly clears recipient budgets", async () => {
    const h = harness();
    await h.run({
      budgetIntent: "set",
      priceConstraint: constraint,
      allowCompanions: false,
    });
    await h.run({ budgetIntent: "keep", allowCompanions: false });
    expect(vi.mocked(searchCatalog).mock.lastCall?.[0].priceConstraint).toEqual(
      constraint,
    );

    const refined = { ...constraint, lower: { amount: 10, inclusive: true } };
    await h.run({
      budgetIntent: "set",
      priceConstraint: refined,
      allowCompanions: false,
    });
    await h.run({ budgetIntent: "keep", allowCompanions: false });
    expect(vi.mocked(searchCatalog).mock.lastCall?.[0].priceConstraint).toEqual(
      refined,
    );
    const ambiguous = await h.run({ budgetIntent: "none" });
    expect(ambiguous.errors[0]).toContain("clarify");

    await h.run({ recipient: "spouse", allowCompanions: false });
    expect(
      vi.mocked(searchCatalog).mock.lastCall?.[0].priceConstraint,
    ).toBeUndefined();
    await h.run({ budgetIntent: "keep", allowCompanions: false });
    expect(vi.mocked(searchCatalog).mock.lastCall?.[0].priceConstraint).toEqual(
      refined,
    );
    await h.run({ budgetIntent: "clear", allowCompanions: false });
    expect(
      vi.mocked(searchCatalog).mock.lastCall?.[0].priceConstraint,
    ).toBeUndefined();
    await h.run({ budgetIntent: "none", allowCompanions: false });
    expect(
      vi.mocked(searchCatalog).mock.lastCall?.[0].priceConstraint,
    ).toBeUndefined();
    const otherSession = harness();
    const noMemory = await otherSession.run({ budgetIntent: "keep" });
    expect(noMemory.errors[0]).toContain("clarify");
  });

  it("does not reuse a budget for an unidentified recipient", async () => {
    const h = harness();
    await h.run({
      recipient: "friend",
      recipientSlot: "unknown",
      budgetIntent: "set",
      priceConstraint: constraint,
    });
    const result = await h.run({
      recipient: "friend",
      recipientSlot: "unknown",
      budgetIntent: "keep",
    });
    expect(result.errors[0]).toContain("clarify");
  });

  it.each([
    { budgetIntent: "clarify" },
    {
      budgetIntent: "set",
      priceConstraint: { ...constraint, currency: "USD" },
    },
    { budgetIntent: "set", priceConstraint: { ...constraint, currency: "" } },
    {
      budgetIntent: "set",
      priceConstraint: {
        ...constraint,
        upper: { amount: -1, inclusive: true },
      },
    },
    {
      budgetIntent: "set",
      priceConstraint: {
        ...constraint,
        lower: { amount: 100, inclusive: true },
      },
    },
    { budgetIntent: "set", priceConstraint: null },
    { budgetIntent: "none", priceConstraint: constraint },
    {
      budgetIntent: "set",
      priceConstraint: {
        ...constraint,
        upper: { amount: "50", inclusive: true },
      },
    },
  ])("rejects ambiguous or malformed budget input", async (changes) => {
    const h = harness();
    const result = await h.run(changes);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/clarify/i);
    expect(searchCatalog).not.toHaveBeenCalled();
  });

  it("omits invalid prices without a budget, but fails closed with one", async () => {
    vi.mocked(searchCatalog).mockImplementation(async ({ category }) => [
      {
        id: "valid",
        description: "demo",
        category: category.value,
        price: { amount: 0, currency: "INR" },
      },
      { id: "missing", description: "demo", category: category.value },
      {
        id: "bad",
        description: "demo",
        category: category.value,
        price: { amount: -1, currency: "INR" },
      },
      {
        id: "wrong",
        description: "demo",
        category: category.value,
        price: { amount: 1, currency: "USD" } as never,
      },
      {
        id: "over",
        description: "demo",
        category: category.value,
        price: { amount: 100, currency: "INR" },
      },
    ]);
    const h = harness();
    const unbudgeted = await h.run({ allowCompanions: false });
    expect(unbudgeted.products).toHaveLength(5);
    expect(unbudgeted.products[0].price).toEqual({
      amount: 0,
      currency: "INR",
    });
    expect(unbudgeted.products[1]).not.toHaveProperty("price");
    expect(unbudgeted.products[2]).not.toHaveProperty("price");
    expect(unbudgeted.products[3]).not.toHaveProperty("price");
    const budgeted = await h.run({
      allowCompanions: false,
      budgetIntent: "set",
      priceConstraint: constraint,
    });
    expect(
      budgeted.products.map((product: { id: string }) => product.id),
    ).toEqual(["valid"]);
  });

  it("does not persist a cancelled budget change or emit late results", async () => {
    const h = harness();
    await h.run({
      budgetIntent: "set",
      priceConstraint: constraint,
      allowCompanions: false,
    });
    let finish!: (value: never[]) => void;
    vi.mocked(searchCatalog).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = h.run({
      allowCompanions: false,
      budgetIntent: "clear",
    });
    await vi.waitFor(() => expect(finish).toBeDefined());
    h.controller.abort();
    const count = h.context.emit.mock.calls.length;
    finish([]);
    await pending;
    expect(h.context.emit.mock.calls).toHaveLength(count);
    expect(
      (h.context.state.get("shop:budgets") as Record<string, unknown>).self,
    ).toEqual(constraint);
  });
});
