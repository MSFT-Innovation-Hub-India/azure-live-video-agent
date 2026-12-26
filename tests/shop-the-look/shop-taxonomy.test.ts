import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const catalog = vi.hoisted(() => ({
  request: vi.fn(),
  create: vi.fn(),
  key: vi.fn(),
}));
vi.mock("../../src/scenarios/shop-the-look/catalog.ts", () => ({
  createCatalogFacetRequest: catalog.create,
  catalogTaxonomyKey: catalog.key,
}));

import {
  getTaxonomy,
  resolveCategory,
  type CatalogTaxonomy,
} from "../../src/scenarios/shop-the-look/taxonomy.ts";
import { complement } from "../../src/scenarios/shop-the-look/policy.ts";

const taxonomy: CatalogTaxonomy = {
  masterCategory: ["Apparel", "Footwear", "Accessories"],
  subCategory: ["Topwear", "Shoes", "Socks"],
  articleType: ["Jackets", "Socks", "Booties", "Sandals", "Future Garments"],
  hierarchy: [
    { masterCategory: "Apparel", subCategories: ["Topwear"] },
    { masterCategory: "Footwear", subCategories: ["Shoes"] },
    { masterCategory: "Accessories", subCategories: ["Socks"] },
  ],
};

function facets(fields: Record<string, unknown[]>) {
  return {
    "@search.facets": Object.fromEntries(
      Object.entries(fields).map(([field, values]) => [
        field,
        values.map((value) => ({ value, count: 1 })),
      ]),
    ),
  };
}

function provider(data: CatalogTaxonomy = taxonomy) {
  catalog.request.mockImplementation(async (body: { filter?: string }) => {
    if (!body.filter)
      return facets({
        masterCategory: data.masterCategory,
        subCategory: data.subCategory,
        articleType: data.articleType,
      });
    const parent = data.hierarchy.find(
      (entry) =>
        body.filter ===
        `masterCategory eq '${entry.masterCategory.replace(/'/g, "''")}'`,
    );
    return facets({ subCategory: parent?.subCategories ?? [] });
  });
}

let key = 0;
beforeEach(() => {
  catalog.request.mockReset();
  catalog.create
    .mockReset()
    .mockImplementation(
      async (signal: AbortSignal) => (body: unknown) =>
        catalog.request(body, signal),
    );
  catalog.key.mockReturnValue(`catalog-${++key}`);
  provider();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("dynamic catalog taxonomy", () => {
  it("returns observed facets and filtered parent-child relationships without documents or embeddings", async () => {
    const result = await getTaxonomy();
    expect(result).toEqual({
      ...taxonomy,
      masterCategory: ["Accessories", "Apparel", "Footwear"],
      subCategory: ["Shoes", "Socks", "Topwear"],
      articleType: [
        "Booties",
        "Future Garments",
        "Jackets",
        "Sandals",
        "Socks",
      ],
      hierarchy: [
        taxonomy.hierarchy[2],
        taxonomy.hierarchy[0],
        taxonomy.hierarchy[1],
      ],
    });
    expect(catalog.request).toHaveBeenCalledTimes(4);
    expect(catalog.create).toHaveBeenCalledOnce();
    expect(catalog.request.mock.calls[0]![0]).toEqual({
      search: "*",
      top: 0,
      facets: [
        "masterCategory,count:1001,sort:value",
        "subCategory,count:1001,sort:value",
        "articleType,count:1001,sort:value",
      ],
    });
    expect(
      catalog.request.mock.calls.slice(1).map(([body]) => body.filter),
    ).toEqual([
      "masterCategory eq 'Accessories'",
      "masterCategory eq 'Apparel'",
      "masterCategory eq 'Footwear'",
    ]);
  });

  it("escapes untrusted parent labels in scoped OData facets", async () => {
    const parent = "Maker's ' or true or masterCategory eq 'Other";
    provider({
      masterCategory: [parent],
      subCategory: ["New Child"],
      articleType: ["New Article"],
      hierarchy: [{ masterCategory: parent, subCategories: ["New Child"] }],
    });
    const result = await getTaxonomy();
    expect(result.masterCategory).toEqual([parent]);
    expect(catalog.request.mock.calls[1]![0].filter).toBe(
      "masterCategory eq 'Maker''s '' or true or masterCategory eq ''Other'",
    );
  });

  it("accepts 1000 labels, rejects the sentinel bound rather than returning a truncated list", async () => {
    const labels = Array.from({ length: 1000 }, (_, i) => `Type ${i}`);
    provider({ ...taxonomy, articleType: labels });
    expect((await getTaxonomy()).articleType).toHaveLength(1000);
    catalog.key.mockReturnValue("sentinel");
    provider({ ...taxonomy, articleType: [...labels, "Overflow"] });
    await expect(getTaxonomy()).rejects.toMatchObject({
      code: "shop_taxonomy",
    });
    expect(catalog.request).toHaveBeenCalledTimes(5);
  });

  it.each([
    ["empty", []],
    ["nonstring", [123]],
    ["blank", [" "]],
    ["control", ["Bad\u0000"]],
    ["too long", ["x".repeat(101)]],
    ["duplicate", ["Same", "Same"]],
  ])(
    "rejects %s global metadata without partial success",
    async (_label, values) => {
      catalog.request.mockResolvedValue(
        facets({
          masterCategory: ["Apparel"],
          subCategory: ["Topwear"],
          articleType: values,
        }),
      );
      await expect(getTaxonomy()).rejects.toMatchObject({
        code: "shop_taxonomy",
      });
      expect(catalog.request).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {},
    { "@search.facets": { masterCategory: [] } },
    {
      ...facets({
        masterCategory: ["Apparel"],
        subCategory: ["Topwear"],
        articleType: ["Jackets"],
      }),
      "@odata.nextLink": "next",
    },
    { "@search.facets": { masterCategory: [{ value: "Apparel", count: -1 }] } },
    {
      "@search.facets": { masterCategory: [{ value: "Apparel", count: 0.5 }] },
    },
  ])("rejects malformed or paginated facet responses", async (response) => {
    catalog.request.mockResolvedValue(response);
    await expect(getTaxonomy()).rejects.toMatchObject({
      code: "shop_taxonomy",
    });
  });

  it("bounds parent count before scoped requests", async () => {
    provider({
      ...taxonomy,
      masterCategory: Array.from({ length: 33 }, (_, i) => `Parent ${i}`),
    });
    await expect(getTaxonomy()).rejects.toMatchObject({
      code: "shop_taxonomy",
    });
    expect(catalog.request).toHaveBeenCalledOnce();
  });

  it("bounds scoped concurrency to four and cancels all sibling requests on failure", async () => {
    const parents = Array.from({ length: 8 }, (_, i) => `Parent ${i}`);
    let inFlight = 0;
    let maximum = 0;
    const signals: AbortSignal[] = [];
    catalog.request.mockImplementation(async (body, signal: AbortSignal) => {
      if (!body.filter)
        return facets({
          masterCategory: parents,
          subCategory: ["Child"],
          articleType: ["Article"],
        });
      signals.push(signal);
      inFlight++;
      maximum = Math.max(maximum, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return facets({ subCategory: ["Child"] });
    });
    expect((await getTaxonomy()).hierarchy).toHaveLength(8);
    expect(maximum).toBe(4);
    catalog.key.mockReturnValue("failing-parents");
    catalog.request.mockImplementation(async (body, signal: AbortSignal) => {
      if (!body.filter)
        return facets({
          masterCategory: parents,
          subCategory: ["Child"],
          articleType: ["Article"],
        });
      signals.push(signal);
      throw new Error("Scoped search failed");
    });
    await expect(getTaxonomy()).rejects.toMatchObject({
      code: "shop_taxonomy",
    });
    expect(signals.slice(8).every((signal) => signal.aborted)).toBe(true);
  });

  it.each([
    [[]],
    [["Unobserved Child"]],
    [Array.from({ length: 1001 }, (_, i) => `Child ${i}`)],
    [["Shoes", "Shoes"]],
  ])(
    "rejects empty, inconsistent, truncated or duplicate scoped facets",
    async (children) => {
      catalog.request
        .mockResolvedValueOnce(
          facets({
            masterCategory: ["Footwear"],
            subCategory: ["Shoes"],
            articleType: ["Sandals"],
          }),
        )
        .mockResolvedValue(facets({ subCategory: children }));
      await expect(getTaxonomy()).rejects.toMatchObject({
        code: "shop_taxonomy",
      });
    },
  );

  it("rejects a global child that has no observed parent", async () => {
    provider({ ...taxonomy, subCategory: [...taxonomy.subCategory, "Orphan"] });
    await expect(getTaxonomy()).rejects.toMatchObject({
      code: "shop_taxonomy",
    });
  });

  it("caches briefly, isolates callers from mutation and refuses stale success on refresh failure", async () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const first = await getTaxonomy();
    first.articleType.push("Injected");
    first.hierarchy[0]!.subCategories.push("Injected");
    const second = await getTaxonomy();
    expect(second.articleType).not.toContain("Injected");
    expect(second.hierarchy[0]!.subCategories).not.toContain("Injected");
    expect(catalog.request).toHaveBeenCalledTimes(4);
    now += 60_001;
    catalog.request.mockRejectedValue(new Error("Refresh failed"));
    await expect(getTaxonomy()).rejects.toMatchObject({
      code: "shop_taxonomy",
    });
    await expect(getTaxonomy()).rejects.toMatchObject({
      code: "shop_taxonomy",
    });
    expect(catalog.request).toHaveBeenCalledTimes(6);
  });

  it("honors cancellation before lookup and after an in-flight response", async () => {
    await expect(getTaxonomy(AbortSignal.abort())).rejects.toMatchObject({
      code: "shop_cancelled",
    });
    expect(catalog.request).not.toHaveBeenCalled();
    const controller = new AbortController();
    catalog.request.mockImplementation(async () => {
      controller.abort();
      return facets({
        masterCategory: ["Footwear"],
        subCategory: ["Shoes"],
        articleType: ["Sandals"],
      });
    });
    await expect(getTaxonomy(controller.signal)).rejects.toMatchObject({
      code: "shop_cancelled",
    });
  });

  it.each(["authentication", "facets"] as const)(
    "distinguishes the bounded 30-second deadline from cancellation during %s",
    async (stage) => {
      const timeout = new AbortController();
      const timeoutFactory = vi
        .spyOn(AbortSignal, "timeout")
        .mockReturnValue(timeout.signal);
      const waitForAbort = (signal: AbortSignal) =>
        new Promise<never>((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new Error("private abort details")),
            { once: true },
          ),
        );
      if (stage === "authentication")
        catalog.create.mockImplementation(waitForAbort);
      else
        catalog.request.mockImplementation((_body, signal: AbortSignal) =>
          waitForAbort(signal),
        );
      const pending = getTaxonomy();
      const result = expect(pending).rejects.toMatchObject({
        status: 504,
        code: "shop_timeout",
      });
      await vi.waitFor(() =>
        expect(
          stage === "authentication" ? catalog.create : catalog.request,
        ).toHaveBeenCalledOnce(),
      );
      expect(timeoutFactory).toHaveBeenCalledWith(30_000);
      timeout.abort();
      await result;
    },
  );

  it("reports caller cancellation separately, even when the deadline also expires", async () => {
    const timeout = new AbortController();
    const caller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    catalog.request.mockImplementation(
      (_body, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("abort")), {
            once: true,
          }),
        ),
    );
    const pending = getTaxonomy(caller.signal);
    const result = expect(pending).rejects.toMatchObject({
      status: 499,
      code: "shop_cancelled",
    });
    await vi.waitFor(() => expect(catalog.request).toHaveBeenCalledOnce());
    caller.abort();
    timeout.abort();
    await result;
  });
});

describe("observed category resolution", () => {
  it.each([
    ["future garment", "articleType", "Future Garments"],
    [" Future   GARMENTS ", "articleType", "Future Garments"],
    ["sock", "articleType", "Socks"],
    ["Socks", "articleType", "Socks"],
    ["Shoes", "subCategory", "Shoes"],
    ["shoe", "subCategory", "Shoes"],
    ["Footwear", "masterCategory", "Footwear"],
    ["subCategory:Socks", "subCategory", "Socks"],
  ])("resolves %s using observed labels only", (value, field, label) => {
    expect(resolveCategory(value, taxonomy)).toEqual({ field, value: label });
  });

  it("prefers exact article types but requires explicit disambiguation for other field collisions", () => {
    const data = { ...taxonomy, masterCategory: ["Shoes"] };
    expect(() => resolveCategory("Shoes", data)).toThrow("ambiguous");
    expect(resolveCategory("subCategory: Shoes", data)).toEqual({
      field: "subCategory",
      value: "Shoes",
    });
    expect(resolveCategory("Socks", taxonomy)).toEqual({
      field: "articleType",
      value: "Socks",
    });
    const exact = {
      ...taxonomy,
      articleType: [...taxonomy.articleType, "Shoes"],
    };
    expect(resolveCategory("Shoes", exact)).toEqual({
      field: "articleType",
      value: "Shoes",
    });
  });

  it("does not choose an ambiguous singular/plural or normalized duplicate", () => {
    expect(() => resolveCategory("sock", taxonomy)).not.toThrow();
    expect(
      resolveCategory("jacket", { ...taxonomy, subCategory: ["Jackets"] }),
    ).toEqual({ field: "articleType", value: "Jackets" });
    expect(() =>
      resolveCategory("axes", { ...taxonomy, articleType: ["Axe", "Ax"] }),
    ).toThrow("ambiguous");
    expect(() =>
      resolveCategory("Jackets", {
        ...taxonomy,
        articleType: ["Jackets", " JACKETS "],
      }),
    ).toThrow("ambiguous");
    expect(() =>
      resolveCategory("type", { ...taxonomy, articleType: ["Types", "Type"] }),
    ).not.toThrow();
  });

  it("supports conservative plural morphology without fixed aliases", () => {
    const data = { ...taxonomy, articleType: ["Boxes", "Batches", "Berries"] };
    expect(resolveCategory("box", data).value).toBe("Boxes");
    expect(resolveCategory("batch", data).value).toBe("Batches");
    expect(resolveCategory("berry", data).value).toBe("Berries");
    for (const value of [
      "tee",
      "pants",
      "glasses",
      "sports shoe",
      "Apparel' or true",
      "gender:Men",
    ])
      expect(() => resolveCategory(value, data)).toThrow();
  });

  it("allows observed literal apostrophes but rejects unobserved injection text", () => {
    const label = "Maker's ' or true";
    expect(
      resolveCategory(label, { ...taxonomy, articleType: [label] }),
    ).toEqual({ field: "articleType", value: label });
    expect(() => resolveCategory(label, taxonomy)).toThrow();
    expect(() => resolveCategory("Bad\u0000", taxonomy)).toThrow();
    expect(() =>
      resolveCategory("Jackets", { ...taxonomy, articleType: [123] } as never),
    ).toThrow("invalid");
  });

  it("keeps reviewed companions separate and resolves them only to current unique article labels", () => {
    const category = { field: "articleType" as const, value: "Sunglasses" };
    expect(complement(category, taxonomy)).toBeUndefined();
    expect(
      complement(category, {
        ...taxonomy,
        articleType: ["Sunglasses", "Tshirts"],
      }),
    ).toEqual({ field: "articleType", value: "Tshirts" });
    expect(
      complement(category, {
        ...taxonomy,
        articleType: ["Sunglasses", "Tshirts", " TSHIRTS "],
      }),
    ).toBeUndefined();
    expect(
      complement(
        { field: "subCategory", value: "Sunglasses" },
        { ...taxonomy, articleType: ["Sunglasses", "Tshirts"] },
      ),
    ).toBeUndefined();
  });
});
