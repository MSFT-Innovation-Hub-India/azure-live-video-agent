import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/server/errors.ts";

const identity = vi.hoisted(() => ({
  getToken: vi.fn(),
  defaultCredential: vi.fn(),
  managedCredential: vi.fn(),
}));
vi.mock("@azure/identity", () => ({
  DefaultAzureCredential: class {
    constructor() {
      identity.defaultCredential();
    }
    getToken = identity.getToken;
  },
  ManagedIdentityCredential: class {
    constructor(options: unknown) {
      identity.managedCredential(options);
    }
    getToken = identity.getToken;
  },
}));

import {
  createCatalogFacetRequest,
  configuredImageHost,
  createCatalogSearchScope,
  searchCatalog,
  type CatalogActivity,
} from "../../src/scenarios/shop-the-look/catalog.ts";

const text = {
  mode: "text" as const,
  query: "blue jacket",
  category: { field: "articleType" as const, value: "Jackets" },
  department: "all" as const,
  includeUnisex: true,
};
const image = new Uint8Array([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
const vision = () => ({
  modelVersion: "2023-04-15",
  vector: Array(1024).fill(0.1),
});
const embedding = () => ({
  data: [{ index: 0, embedding: Array(1536).fill(0.2) }],
});
const product = {
  id: "123A",
  description: "A jacket",
  articleType: "Jackets",
  gender: "Men",
  imageUrl: "https://images.example.com/items/123.jpg",
};

function providerFetch(
  results: unknown[] = [vision(), embedding(), { value: [product] }],
) {
  return vi.fn(async () => Response.json(results.shift()));
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("SHOP_SEARCH_ENDPOINT", "https://search-unit.search.windows.net");
  vi.stubEnv("SHOP_SEARCH_INDEX", "catalog");
  vi.stubEnv(
    "SHOP_VISION_ENDPOINT",
    "https://vision-unit.cognitiveservices.azure.com",
  );
  vi.stubEnv(
    "SHOP_FOUNDRY_ENDPOINT",
    "https://foundry-unit.services.ai.azure.com/openai/v1",
  );
  vi.stubEnv("SHOP_TEXT_EMBEDDING_DEPLOYMENT", "text-embedding-3-small");
  vi.stubEnv("SHOP_IMAGE_HOST", "images.example.com");
  vi.stubEnv("AZURE_CLIENT_ID", "");
  identity.getToken.mockResolvedValue({
    token: "test-token",
    expiresOnTimestamp: Date.now() + 3_600_000,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("Shop the Look catalog", () => {
  it("acquires distinct token scopes in parallel and reuses them only within one request", async () => {
    const pending = new Map<string, (value: unknown) => void>();
    identity.getToken.mockImplementation(
      (resource: string) =>
        new Promise((resolve) => {
          pending.set(resource, resolve);
        }),
    );
    const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
      url.includes("vectorizeText")
        ? Response.json(vision())
        : url.endsWith("/embeddings")
          ? Response.json(embedding())
          : Response.json({ value: [] }),
    );
    vi.stubGlobal("fetch", fetch);
    const scope = createCatalogSearchScope();
    const searches = ["Jackets", "Shirts"].map((value) =>
      searchCatalog(
        { ...text, category: { field: "articleType", value } },
        undefined,
        undefined,
        scope,
      ),
    );
    await vi.waitFor(() => {
      expect(identity.getToken).toHaveBeenCalledTimes(2);
      expect(
        [...scope.tokens.values()].every((work) => work.waiters === 2),
      ).toBe(true);
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(pending.size).toBe(2);
    for (const [resource, resolve] of pending)
      resolve({
        token: resource.includes("search.azure")
          ? "search-token"
          : "cognitive-token",
        expiresOnTimestamp: Date.now() + 3_600_000,
      });
    await Promise.all(searches);
    await searchCatalog(text, undefined, undefined, scope);
    expect(identity.getToken).toHaveBeenCalledTimes(2);
    expect(identity.defaultCredential).toHaveBeenCalledOnce();
    const headers = fetch.mock.calls.map(([url, init]) => [
      url.includes("/docs/search"),
      (init!.headers as Record<string, string>).Authorization,
    ]);
    expect(
      headers.every(
        ([isSearch, authorization]) =>
          authorization ===
          (isSearch ? "Bearer search-token" : "Bearer cognitive-token"),
      ),
    ).toBe(true);
    identity.getToken.mockResolvedValue({
      token: "new-request-token",
      expiresOnTimestamp: Date.now() + 3_600_000,
    });
    await searchCatalog(text, undefined, undefined, createCatalogSearchScope());
    expect(identity.getToken).toHaveBeenCalledTimes(4);
    expect(identity.defaultCredential).toHaveBeenCalledTimes(2);
  });

  it("refreshes expired scoped tokens and never falls back to invalid credentials", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    identity.getToken.mockImplementation(async () => ({
      token: "private-token",
      expiresOnTimestamp: now + 21_000,
    }));
    const fetch = vi.fn(async (url: string) =>
      url.includes("vectorizeText")
        ? Response.json(vision())
        : url.endsWith("/embeddings")
          ? Response.json(embedding())
          : Response.json({ value: [] }),
    );
    vi.stubGlobal("fetch", fetch);
    const scope = createCatalogSearchScope();
    await searchCatalog(text, undefined, undefined, scope);
    now += 2_000;
    await searchCatalog(text, undefined, undefined, scope);
    expect(identity.getToken).toHaveBeenCalledTimes(4);
    now += 2_000;
    identity.getToken.mockResolvedValue({
      token: "expired-private-token",
      expiresOnTimestamp: now - 1,
    });
    await expect(
      searchCatalog(text, undefined, undefined, scope),
    ).rejects.toMatchObject({
      code: "shop_identity",
    });
    identity.getToken.mockResolvedValue({
      token: "fresh-token",
      expiresOnTimestamp: now + 3_600_000,
    });
    await expect(
      searchCatalog(text, undefined, undefined, scope),
    ).resolves.toEqual([]);
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
      "private-token",
    );
  });

  it("evicts failed authentication and aborts the other pending scope before retry", async () => {
    let searchSignal: AbortSignal | undefined;
    identity.getToken.mockImplementation(
      (resource: string, options: { abortSignal: AbortSignal }) => {
        if (resource.includes("cognitiveservices"))
          return Promise.reject(new Error("private provider error"));
        searchSignal = options.abortSignal;
        return new Promise(() => {});
      },
    );
    const fetch = vi.fn(async (url: string) =>
      url.includes("vectorizeText")
        ? Response.json(vision())
        : url.endsWith("/embeddings")
          ? Response.json(embedding())
          : Response.json({ value: [] }),
    );
    vi.stubGlobal("fetch", fetch);
    const scope = createCatalogSearchScope();
    await expect(
      searchCatalog(text, undefined, undefined, scope),
    ).rejects.toMatchObject({
      code: "shop_identity",
    });
    expect(searchSignal?.aborted).toBe(true);
    expect(scope.tokens.size).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    identity.getToken.mockResolvedValue({
      token: "fresh-token",
      expiresOnTimestamp: Date.now() + 3_600_000,
    });
    await expect(
      searchCatalog(text, undefined, undefined, scope),
    ).resolves.toEqual([]);
    expect(identity.getToken).toHaveBeenCalledTimes(4);
  });

  it("keeps shared token acquisition alive for another consumer after one cancels", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const scope = createCatalogSearchScope();
    const pending = new Map<string, (value: unknown) => void>();
    const authSignals: AbortSignal[] = [];
    identity.getToken.mockImplementation(
      (resource: string, options: { abortSignal: AbortSignal }) => {
        authSignals.push(options.abortSignal);
        return new Promise((resolve) => pending.set(resource, resolve));
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("vectorizeText")
          ? Response.json(vision())
          : url.endsWith("/embeddings")
            ? Response.json(embedding())
            : Response.json({ value: [] }),
      ),
    );
    const a = searchCatalog(text, undefined, first.signal, scope);
    const aResult = expect(a).rejects.toMatchObject({ code: "shop_cancelled" });
    const b = searchCatalog(text, undefined, second.signal, scope);
    await vi.waitFor(() => {
      expect(identity.getToken).toHaveBeenCalledTimes(2);
      expect(
        [...scope.tokens.values()].every((work) => work.waiters === 2),
      ).toBe(true);
    });
    first.abort();
    await aResult;
    expect(authSignals.every((authSignal) => !authSignal.aborted)).toBe(true);
    for (const resolve of pending.values())
      resolve({
        token: "test-token",
        expiresOnTimestamp: Date.now() + 3_600_000,
      });
    await expect(b).resolves.toEqual([]);
  });

  it("aborts pending token acquisition when all consumers cancel", async () => {
    const controller = new AbortController();
    const scope = createCatalogSearchScope();
    const authSignals: AbortSignal[] = [];
    identity.getToken.mockImplementation(
      (_resource: string, options: { abortSignal: AbortSignal }) => {
        authSignals.push(options.abortSignal);
        return new Promise(() => {});
      },
    );
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const searches = [1, 2].map(() =>
      searchCatalog(text, undefined, controller.signal, scope),
    );
    const results = Promise.all(
      searches.map((pending) =>
        expect(pending).rejects.toMatchObject({ code: "shop_cancelled" }),
      ),
    );
    await vi.waitFor(() => {
      expect(identity.getToken).toHaveBeenCalledTimes(2);
      expect(
        [...scope.tokens.values()].every((work) => work.waiters === 2),
      ).toBe(true);
    });
    controller.abort();
    await results;
    expect(authSignals.every((authSignal) => authSignal.aborted)).toBe(true);
    expect(scope.tokens.size).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("starts independent text vectorizations concurrently", async () => {
    let releaseVision: ((response: Response) => void) | undefined;
    let releaseText: ((response: Response) => void) | undefined;
    const fetch = vi.fn((input: string) => {
      if (input.includes("vectorizeText"))
        return new Promise<Response>((resolve) => {
          releaseVision = resolve;
        });
      if (input.endsWith("/embeddings"))
        return new Promise<Response>((resolve) => {
          releaseText = resolve;
        });
      return Promise.resolve(Response.json({ value: [] }));
    });
    vi.stubGlobal("fetch", fetch);
    const pending = searchCatalog(text);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch.mock.calls.map(([url]) => url).join(" ")).toContain(
      "vectorizeText",
    );
    expect(fetch.mock.calls.map(([url]) => url).join(" ")).toContain(
      "/embeddings",
    );
    releaseVision!(Response.json(vision()));
    releaseText!(Response.json(embedding()));
    await pending;
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("deduplicates compatible text vectors only within the request scope", async () => {
    const fetch = vi.fn(async (input: string, _init?: RequestInit) =>
      input.includes("vectorizeText")
        ? Response.json(vision())
        : input.endsWith("/embeddings")
          ? Response.json(embedding())
          : Response.json({ value: [] }),
    );
    vi.stubGlobal("fetch", fetch);
    const scope = createCatalogSearchScope();
    await Promise.all(
      ["Jackets", "Shirts"].map((value) =>
        searchCatalog(
          { ...text, category: { field: "articleType", value } },
          undefined,
          undefined,
          scope,
        ),
      ),
    );
    const urls = fetch.mock.calls.map(([url]) => url);
    expect(urls.filter((url) => url.includes("vectorizeText"))).toHaveLength(1);
    expect(urls.filter((url) => url.endsWith("/embeddings"))).toHaveLength(1);
    expect(urls.filter((url) => url.includes("/docs/search"))).toHaveLength(2);
    const searchBodies = fetch.mock.calls
      .filter(([url]) => url.includes("/docs/search"))
      .map(([, init]) => JSON.parse(init?.body as string));
    expect(searchBodies.map((body) => body.filter)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("articleType eq 'Jackets'"),
        expect.stringContaining("articleType eq 'Shirts'"),
      ]),
    );
    const events = vi
      .mocked(console.log)
      .mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(new Set(events.map((event) => event.operationId))).toEqual(
      new Set([scope.operationId]),
    );

    await searchCatalog(text, undefined, undefined, createCatalogSearchScope());
    expect(
      fetch.mock.calls.filter(([url]) => url.includes("vectorizeText")),
    ).toHaveLength(2);
    expect(
      fetch.mock.calls.filter(([url]) => url.endsWith("/embeddings")),
    ).toHaveLength(2);
  });

  it("keeps shared vector work alive when only one consumer cancels", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const scope = createCatalogSearchScope();
    const releases: ((response: Response) => void)[] = [];
    const providerSignals: AbortSignal[] = [];
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("vectorizeText") || url.endsWith("/embeddings")) {
        providerSignals.push(init!.signal as AbortSignal);
        return new Promise<Response>((resolve) => releases.push(resolve));
      }
      return Promise.resolve(Response.json({ value: [] }));
    });
    vi.stubGlobal("fetch", fetch);
    const a = searchCatalog(text, undefined, first.signal, scope);
    const aResult = expect(a).rejects.toMatchObject({ code: "shop_cancelled" });
    const b = searchCatalog(
      { ...text, category: { field: "articleType", value: "Shirts" } },
      undefined,
      second.signal,
      scope,
    );
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(
        [...scope.textVectors.values()].every((work) => work.waiters === 2),
      ).toBe(true);
    });
    first.abort();
    await aResult;
    expect(
      providerSignals.every((providerSignal) => !providerSignal.aborted),
    ).toBe(true);
    releases[0]!(Response.json(vision()));
    releases[1]!(Response.json(embedding()));
    await expect(b).resolves.toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("aborts shared provider work when the whole request cancels", async () => {
    const controller = new AbortController();
    const scope = createCatalogSearchScope();
    const providerSignals: AbortSignal[] = [];
    const fetch = vi.fn((_url: string, init?: RequestInit) => {
      providerSignals.push(init!.signal as AbortSignal);
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetch);
    const searches = ["Jackets", "Shirts"].map((value) =>
      searchCatalog(
        { ...text, category: { field: "articleType", value } },
        undefined,
        controller.signal,
        scope,
      ),
    );
    const results = Promise.all(
      searches.map((pending) =>
        expect(pending).rejects.toMatchObject({ code: "shop_cancelled" }),
      ),
    );
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(
        [...scope.textVectors.values()].every((work) => work.waiters === 2),
      ).toBe(true);
    });
    controller.abort();
    await results;
    expect(
      providerSignals.every((providerSignal) => providerSignal.aborted),
    ).toBe(true);
    expect(scope.textVectors.size).toBe(0);
  });

  it("aborts remaining vector work when a search fails", async () => {
    let remainingSignal: AbortSignal | undefined;
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("vectorizeText"))
        return Promise.resolve(new Response(null, { status: 503 }));
      remainingSignal = init!.signal as AbortSignal;
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetch);
    await expect(
      searchCatalog(text, undefined, undefined, createCatalogSearchScope()),
    ).rejects.toMatchObject({ code: "shop_provider" });
    expect(remainingSignal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not retain failed vectors in the request scope", async () => {
    let visionCalls = 0;
    const fetch = vi.fn(async (input: string, _init?: RequestInit) => {
      if (input.includes("vectorizeText") && ++visionCalls === 1)
        return new Response("private details", { status: 503 });
      if (input.includes("vectorizeText")) return Response.json(vision());
      if (input.endsWith("/embeddings")) return Response.json(embedding());
      return Response.json({ value: [] });
    });
    vi.stubGlobal("fetch", fetch);
    const scope = createCatalogSearchScope();
    await expect(
      searchCatalog(text, undefined, undefined, scope),
    ).rejects.toMatchObject({
      code: "shop_provider",
    });
    await expect(
      searchCatalog(text, undefined, undefined, scope),
    ).resolves.toEqual([]);
    expect(visionCalls).toBe(2);
    expect(
      fetch.mock.calls.filter(([url]) => url.includes("/docs/search")),
    ).toHaveLength(1);
    const events = vi
      .mocked(console.log)
      .mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(events.some((event) => event.outcome === "failure")).toBe(true);
    expect(
      events.every((event) => !("query" in event) && !("url" in event)),
    ).toBe(true);
  });

  it("shares an image vector but keeps category-specific image text vectors", async () => {
    vi.stubEnv("SHOP_FOUNDRY_ENDPOINT", "");
    vi.stubEnv("SHOP_TEXT_EMBEDDING_DEPLOYMENT", "");
    const fetch = vi.fn(async (input: string, _init?: RequestInit) => {
      if (input.includes("vectorizeImage")) return Response.json(vision());
      if (input.includes("vectorizeText")) return Response.json(vision());
      return Response.json({ value: [] });
    });
    vi.stubGlobal("fetch", fetch);
    const scope = createCatalogSearchScope();
    await Promise.all(
      ["Jackets", "Sunglasses"].map((value) =>
        searchCatalog(
          {
            mode: "image",
            query: "similar",
            category: { field: "articleType", value },
            department: "all",
            includeUnisex: true,
          },
          image,
          undefined,
          scope,
        ),
      ),
    );
    expect(
      fetch.mock.calls.filter(([url]) => url.includes("vectorizeImage")),
    ).toHaveLength(1);
    const targetCalls = fetch.mock.calls.filter(([url]) =>
      url.includes("vectorizeText"),
    );
    expect(targetCalls).toHaveLength(2);
    expect(
      targetCalls.map(([, init]) => JSON.parse(init?.body as string).text),
    ).toEqual(["similar Jackets", "similar Sunglasses"]);
  });

  it("logs only fixed stage names, outcomes, duration and an ephemeral operation ID", async () => {
    vi.stubGlobal("fetch", providerFetch());
    await searchCatalog(text);
    const events = vi
      .mocked(console.log)
      .mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(events.map(({ stage }) => stage)).toEqual(
      expect.arrayContaining([
        "cognitive_auth",
        "search_auth",
        "vision_text_vectorization",
        "text_vectorization",
        "search",
      ]),
    );
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(
        ["durationMs", "event", "operationId", "outcome", "stage"].sort(),
      );
      expect(event.event).toBe("shop.catalog.stage");
      expect(typeof event.durationMs).toBe("number");
      expect(["success", "failure", "cancelled"]).toContain(event.outcome);
      expect(event.operationId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
    }
    expect(JSON.stringify(events)).not.toContain(text.query);
  });

  it("reports sanitized telemetry failures without changing search results", async () => {
    vi.stubGlobal("fetch", providerFetch());
    vi.mocked(console.log).mockImplementation(() => {
      throw new Error("private diagnostic detail");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(searchCatalog(text)).resolves.toHaveLength(1);
    expect(error).toHaveBeenCalledWith("shop.catalog.stage logging failed");
    expect(JSON.stringify(error.mock.calls)).not.toContain("private");
  });

  it("logs authentication failure and cancellation without sensitive details", async () => {
    identity.getToken.mockRejectedValueOnce(new Error("private credential"));
    await expect(searchCatalog(text)).rejects.toMatchObject({
      code: "shop_identity",
    });
    const controller = new AbortController();
    identity.getToken.mockImplementationOnce(() => new Promise(() => {}));
    const pending = searchCatalog(text, undefined, controller.signal);
    const result = expect(pending).rejects.toMatchObject({
      code: "shop_cancelled",
    });
    await vi.waitFor(() => expect(identity.getToken).toHaveBeenCalledTimes(4));
    controller.abort();
    await result;
    const events = vi
      .mocked(console.log)
      .mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(events.map(({ stage, outcome }) => [stage, outcome])).toEqual(
      expect.arrayContaining([
        ["cognitive_auth", "failure"],
        ["cognitive_auth", "cancelled"],
      ]),
    );
    expect(JSON.stringify(events)).not.toContain("private");
  });

  it.each(["articleType", "subCategory", "masterCategory"] as const)(
    "filters a dynamic %s label and validates that exact returned field",
    async (field) => {
      const label = "Future Category";
      const records = [
        { ...product, id: "match", [field]: " future   CATEGORY " },
        { ...product, id: "wrong", articleType: label, [field]: "Other" },
        { ...product, id: "missing", [field]: null },
        { ...product, id: "invalid", [field]: 123 },
        { ...product, id: "control", [field]: `${label}\u0000` },
      ];
      const fetch = providerFetch([vision(), embedding(), { value: records }]);
      vi.stubGlobal("fetch", fetch);
      const result = await searchCatalog({
        ...text,
        category: { field, value: label },
      });
      expect(result.map(({ id, category }) => [id, category])).toEqual([
        ["match", label],
      ]);
      const [, init] = fetch.mock.calls[2] as unknown as [string, RequestInit];
      expect(JSON.parse(init.body as string).filter).toContain(
        `${field} eq '${label}'`,
      );
    },
  );

  it("escapes a verified apostrophe-containing label as an OData literal", async () => {
    const label = "Maker's ' or true or articleType eq 'Collection";
    const fetch = providerFetch([
      vision(),
      embedding(),
      { value: [{ ...product, articleType: label }] },
    ]);
    vi.stubGlobal("fetch", fetch);
    expect(
      await searchCatalog({
        ...text,
        category: { field: "articleType", value: label },
      }),
    ).toHaveLength(1);
    const [, init] = fetch.mock.calls[2] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).filter).toBe(
      "articleType eq 'Maker''s '' or true or articleType eq ''Collection' and (gender eq 'Men' or gender eq 'Women' or gender eq 'Unisex' or gender eq 'Boys' or gender eq 'Girls')",
    );
  });

  it.each([
    { field: "articleType or true", value: "Jackets" },
    { field: "gender", value: "Men" },
    { field: "articleType", value: "" },
    { field: "articleType", value: "   " },
    { field: "articleType", value: "x".repeat(101) },
    { field: "articleType", value: "Jackets", filter: "true" },
    { field: "articleType", value: "Jackets\u0000" },
  ])("rejects an invalid selector before any providers", async (category) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      searchCatalog({ ...text, category } as never),
    ).rejects.toMatchObject({
      code: "shop_input",
    });
    expect(identity.getToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses Search Entra scope only for bounded facets, without embeddings", async () => {
    const fetch = providerFetch([{ "@search.facets": {} }]);
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("SHOP_VISION_ENDPOINT", "");
    vi.stubEnv("SHOP_FOUNDRY_ENDPOINT", "");
    const request = await createCatalogFacetRequest(
      new AbortController().signal,
    );
    await request({
      search: "*",
      top: 0,
      facets: ["masterCategory,count:1001,sort:value"],
    });
    expect(identity.getToken.mock.calls.map(([scope]) => scope)).toEqual([
      "https://search.azure.com/.default",
    ]);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(
      "/indexes/catalog/docs/search?api-version=2024-07-01",
    );
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-token" });
    expect(init.redirect).toBe("error");
  });

  it.each([false, true])(
    "reuses one credential and token across concurrent facet requests (managed: %s)",
    async (managed) => {
      if (managed) vi.stubEnv("AZURE_CLIENT_ID", "managed-client");
      const fetch = vi.fn(async () => Response.json({ "@search.facets": {} }));
      vi.stubGlobal("fetch", fetch);
      const request = await createCatalogFacetRequest(
        new AbortController().signal,
      );
      await request({
        search: "*",
        top: 0,
        facets: ["masterCategory,count:1001"],
      });
      await Promise.all(
        ["Parent A", "Parent B", "Parent C", "Parent D"].map((parent) =>
          request({
            search: "*",
            top: 0,
            facets: ["subCategory,count:1001"],
            filter: `masterCategory eq '${parent}'`,
          }),
        ),
      );
      expect(identity.getToken).toHaveBeenCalledOnce();
      expect(
        managed ? identity.managedCredential : identity.defaultCredential,
      ).toHaveBeenCalledOnce();
      expect(
        managed ? identity.defaultCredential : identity.managedCredential,
      ).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(5);
      for (const [, init] of fetch.mock.calls as unknown as [
        string,
        RequestInit,
      ][])
        expect(init.headers).toMatchObject({
          Authorization: "Bearer test-token",
        });
    },
  );

  it("cancels a facet operation while obtaining its single token", async () => {
    const controller = new AbortController();
    identity.getToken.mockImplementationOnce(() => new Promise(() => {}));
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const pending = createCatalogFacetRequest(controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "shop_cancelled" });
    expect(identity.getToken).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("prefilters and validates the observed Shoes subcategory and budget without guessing article types", async () => {
    const records = [
      {
        ...product,
        id: "shoe1",
        articleType: "Casual Shoes",
        subCategory: "Shoes",
        price: 99,
        currency: "INR",
      },
      {
        ...product,
        id: "shoe2",
        articleType: "Formal Shoes",
        subCategory: "Shoes",
        price: 50,
        currency: "INR",
      },
      {
        ...product,
        id: "shoe3",
        articleType: "Sports Shoes",
        subCategory: "Shoes",
        price: 100,
        currency: "INR",
      },
      {
        ...product,
        id: "sock",
        articleType: "Socks",
        price: 50,
        currency: "INR",
      },
      {
        ...product,
        id: "sandals",
        articleType: "Sandals",
        subCategory: "Shoes",
        price: 50,
        currency: "INR",
      },
      {
        ...product,
        id: "wronggender",
        articleType: "Flats",
        subCategory: "Shoes",
        gender: "Women",
        price: 50,
        currency: "INR",
      },
    ];
    const fetch = providerFetch([vision(), embedding(), { value: records }]);
    vi.stubGlobal("fetch", fetch);
    const result = await searchCatalog({
      ...text,
      query: "shoes and socks",
      category: { field: "subCategory", value: "Shoes" },
      department: "men",
      priceConstraint: {
        currency: "INR",
        lower: null,
        upper: { amount: 100, inclusive: false },
      },
    });
    expect(result.map(({ id, category }) => [id, category])).toEqual([
      ["shoe1", "Shoes"],
      ["shoe2", "Shoes"],
      ["sandals", "Shoes"],
    ]);
    const [, init] = fetch.mock.calls[2] as unknown as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.filter).toContain("subCategory eq 'Shoes'");
    expect(body.filter).toContain("(gender eq 'Men' or gender eq 'Unisex')");
    expect(body.filter).toContain("currency eq 'INR' and price le 99");
  });

  it("retrieves only socks for the socks category", async () => {
    const fetch = providerFetch([
      vision(),
      embedding(),
      {
        value: [
          { ...product, id: "sock", articleType: "Socks" },
          {
            ...product,
            id: "bootie",
            articleType: "Booties",
            subCategory: "Socks",
          },
          { ...product, id: "shoe", articleType: "Casual Shoes" },
        ],
      },
    ]);
    vi.stubGlobal("fetch", fetch);
    const result = await searchCatalog({
      ...text,
      category: { field: "articleType", value: "Socks" },
    });
    expect(result.map(({ id, category }) => [id, category])).toEqual([
      ["sock", "Socks"],
    ]);
    const [, init] = fetch.mock.calls[2] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).filter).toContain(
      "articleType eq 'Socks'",
    );
  });

  it.each([
    ["under", null, { amount: 10, inclusive: false }, "price le 9", [0, 9]],
    ["up to", null, { amount: 10, inclusive: true }, "price le 10", [0, 9, 10]],
    ["above", { amount: 10, inclusive: false }, null, "price ge 11", [11]],
    [
      "at least",
      { amount: 10, inclusive: true },
      null,
      "price ge 10",
      [10, 11],
    ],
    [
      "decimal upper",
      null,
      { amount: 10.5, inclusive: false },
      "price le 10",
      [0, 9, 10],
    ],
    [
      "decimal lower",
      { amount: 9.5, inclusive: true },
      null,
      "price ge 10",
      [10, 11],
    ],
    [
      "range",
      { amount: 9, inclusive: false },
      { amount: 11, inclusive: true },
      "price ge 10 and price le 11",
      [10, 11],
    ],
    [
      "exact",
      { amount: 10, inclusive: true },
      { amount: 10, inclusive: true },
      "price ge 10 and price le 10",
      [10],
    ],
    [
      "zero",
      { amount: 0, inclusive: true },
      { amount: 0, inclusive: true },
      "price ge 0 and price le 0",
      [0],
    ],
    [
      "under zero",
      null,
      { amount: 0, inclusive: false },
      "price ge 2147483647 and price le -1",
      [],
    ],
    [
      "fractional range without integers",
      { amount: 9.1, inclusive: true },
      { amount: 9.9, inclusive: true },
      "price ge 2147483647 and price le -1",
      [],
    ],
    [
      "above maximum",
      { amount: 2147483647, inclusive: false },
      null,
      "price ge 2147483647 and price le -1",
      [],
    ],
  ] as const)(
    "prefilters and independently validates %s prices",
    async (_name, lower, upper, expression, expected) => {
      const records = [0, 9, 10, 11].map((price) => ({
        ...product,
        id: `P${price}`,
        price,
        currency: "INR",
      }));
      const fetch = providerFetch([vision(), embedding(), { value: records }]);
      vi.stubGlobal("fetch", fetch);
      const result = await searchCatalog({
        ...text,
        priceConstraint: { currency: "INR", lower, upper },
      });
      expect(result.map((item) => item.price?.amount)).toEqual(expected);
      const body = JSON.parse(
        (fetch.mock.calls[2] as unknown as [string, RequestInit])[1]
          .body as string,
      );
      expect(body.select).toContain("price,currency");
      expect(body.vectorFilterMode).toBe("preFilter");
      expect(body.filter).toBe(
        `articleType eq 'Jackets' and (gender eq 'Men' or gender eq 'Women' or gender eq 'Unisex' or gender eq 'Boys' or gender eq 'Girls') and currency eq 'INR' and ${expression}`,
      );
    },
  );

  it("omits malformed prices when unbudgeted and excludes them when currency is constrained", async () => {
    const records = [
      { price: 0, currency: "INR" },
      { price: 10, currency: "INR" },
      { price: null, currency: "INR" },
      { currency: "INR" },
      { price: "10", currency: "INR" },
      { price: -1, currency: "INR" },
      { price: 1.5, currency: "INR" },
      { price: 2147483648, currency: "INR" },
      { price: 10, currency: "USD" },
      { price: 10, currency: null },
    ].map((entry, index) => ({ ...product, ...entry, id: `P${index}` }));
    let fetch = providerFetch([vision(), embedding(), { value: records }]);
    vi.stubGlobal("fetch", fetch);
    const unbudgeted = await searchCatalog(text);
    expect(unbudgeted).toHaveLength(records.length);
    expect(unbudgeted.slice(0, 2).map((item) => item.price)).toEqual([
      { amount: 0, currency: "INR" },
      { amount: 10, currency: "INR" },
    ]);
    expect(unbudgeted.slice(2).every((item) => !("price" in item))).toBe(true);

    fetch = providerFetch([vision(), embedding(), { value: records }]);
    vi.stubGlobal("fetch", fetch);
    const constrained = await searchCatalog({
      ...text,
      priceConstraint: { currency: "INR", lower: null, upper: null },
    });
    expect(constrained.map((item) => item.id)).toEqual(["P0", "P1"]);
    const body = JSON.parse(
      (fetch.mock.calls[2] as unknown as [string, RequestInit])[1]
        .body as string,
    );
    expect(body.filter).toContain(" and currency eq 'INR'");
  });

  it.each([
    { currency: "USD", lower: null, upper: null },
    { currency: "INR' or true", lower: null, upper: null },
    { currency: "INR", lower: { amount: -1, inclusive: true }, upper: null },
    { currency: "INR", lower: { amount: 1e100, inclusive: true }, upper: null },
    { currency: "INR", lower: { amount: NaN, inclusive: true }, upper: null },
    {
      currency: "INR",
      lower: { amount: 10, inclusive: false },
      upper: { amount: 10, inclusive: true },
    },
  ])(
    "rejects invalid constraints without contacting providers",
    async (priceConstraint) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(
        searchCatalog({ ...text, priceConstraint } as never),
      ).rejects.toMatchObject({ code: "shop_input" });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("uses keyless text hybrid search with both compatible vector fields", async () => {
    const fetch = providerFetch();
    vi.stubGlobal("fetch", fetch);
    expect(await searchCatalog(text)).toEqual([
      {
        id: "123A",
        description: "A jacket",
        category: "Jackets",
        categoryLabels: ["Jackets"],
        imageUrl: product.imageUrl,
      },
    ]);
    expect(identity.defaultCredential).toHaveBeenCalledOnce();
    expect(identity.getToken.mock.calls.map(([scope]) => scope)).toEqual([
      "https://cognitiveservices.azure.com/.default",
      "https://search.azure.com/.default",
    ]);
    expect(fetch).toHaveBeenCalledTimes(3);
    const [visionUrl, visionInit] = fetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(visionUrl).toContain(
      "vectorizeText?api-version=2024-02-01&model-version=2023-04-15",
    );
    expect(JSON.parse(visionInit.body as string)).toEqual({
      text: "blue jacket",
    });

    const [foundryUrl, foundryInit] = fetch.mock.calls[1] as unknown as [
      string,
      RequestInit,
    ];
    expect(foundryUrl.endsWith("/openai/v1/embeddings")).toBe(true);
    expect(JSON.parse(foundryInit.body as string)).toMatchObject({
      model: "text-embedding-3-small",
      input: ["blue jacket"],
      dimensions: 1536,
    });
    const [, searchInit] = fetch.mock.calls[2] as unknown as [
      string,
      RequestInit,
    ];
    const search = JSON.parse(searchInit.body as string);
    expect(search).toMatchObject({ search: "blue jacket", top: 20 });
    expect(
      search.vectorQueries.map((v: { fields: string }) => v.fields),
    ).toEqual(["imageVector", "textVector"]);
    expect(search.filter).toContain("articleType eq ");
    for (const [, init] of fetch.mock.calls as unknown as [
      string,
      RequestInit,
    ][]) {
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it.each(["text", "image"] as const)(
    "reports only actual %s embedding and hybrid-search operations, including reuse",
    async (mode) => {
      const activities: CatalogActivity[] = [];
      const scope = createCatalogSearchScope((activity) =>
        activities.push(activity),
      );
      const fetch = vi.fn(async (url: string) =>
        url.includes("vectorizeImage") || url.includes("vectorizeText")
          ? Response.json(vision())
          : url.endsWith("/embeddings")
            ? Response.json(embedding())
            : Response.json({ value: [] }),
      );
      vi.stubGlobal("fetch", fetch);
      const query = { ...text, mode };
      await searchCatalog(
        query,
        mode === "image" ? image : undefined,
        undefined,
        scope,
      );
      await searchCatalog(
        query,
        mode === "image" ? image : undefined,
        undefined,
        scope,
      );
      const starts = activities.filter(
        (activity) => activity.status === "started",
      );
      expect(starts.map((activity) => activity.stage).sort()).toEqual(
        [
          mode === "image" ? "image_embedding" : "text_embedding",
          "visual_text_embedding",
          "catalog_search",
          "catalog_search",
        ].sort(),
      );
      expect(new Set(starts.map((activity) => activity.operationId)).size).toBe(
        starts.length,
      );
      for (const start of starts) {
        expect(
          activities.filter(
            (activity) => activity.operationId === start.operationId,
          ),
        ).toEqual([start, { ...start, status: "completed" }]);
      }
      expect(JSON.stringify(activities)).not.toContain(text.query);
    },
  );

  it("reports embedding failure without claiming a catalog search", async () => {
    const activities: CatalogActivity[] = [];
    const scope = createCatalogSearchScope((activity) =>
      activities.push(activity),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("vectorizeText")
          ? new Response("", { status: 503 })
          : Response.json(embedding()),
      ),
    );
    await expect(
      searchCatalog(text, undefined, undefined, scope),
    ).rejects.toBeDefined();
    expect(activities).toContainEqual(
      expect.objectContaining({
        stage: "visual_text_embedding",
        status: "failed",
      }),
    );
    expect(
      activities.some((activity) => activity.stage === "catalog_search"),
    ).toBe(false);
  });

  it("announces image embedding while the provider request is still in flight", async () => {
    const activities: CatalogActivity[] = [];
    let finishImage: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("vectorizeImage"))
          return new Promise<Response>((resolve) => {
            finishImage = resolve;
          });
        return Promise.resolve(
          url.includes("vectorizeText")
            ? Response.json(vision())
            : Response.json({ value: [] }),
        );
      }),
    );
    const scope = createCatalogSearchScope((activity) =>
      activities.push(activity),
    );
    const running = searchCatalog(
      { ...text, mode: "image" },
      image,
      undefined,
      scope,
    );
    await vi.waitFor(() => {
      expect(finishImage).toBeDefined();
      expect(activities).toContainEqual(
        expect.objectContaining({
          stage: "image_embedding",
          status: "started",
        }),
      );
    });
    expect(
      activities.some((activity) => activity.stage === "catalog_search"),
    ).toBe(false);
    finishImage!(Response.json(vision()));
    await running;
    expect(activities).toContainEqual(
      expect.objectContaining({
        stage: "image_embedding",
        status: "completed",
      }),
    );
  });

  it("reports a failed catalog request and does not let an activity listener break search", async () => {
    const activities: CatalogActivity[] = [];
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    const scope = createCatalogSearchScope((activity) => {
      activities.push(activity);
      if (activity.stage === "text_embedding") throw new Error("private");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("vectorizeText")
          ? Response.json(vision())
          : url.endsWith("/embeddings")
            ? Response.json(embedding())
            : new Response("", { status: 503 }),
      ),
    );
    await expect(
      searchCatalog(text, undefined, undefined, scope),
    ).rejects.toBeDefined();
    expect(activities).toContainEqual(
      expect.objectContaining({ stage: "catalog_search", status: "failed" }),
    );
    expect(activities).not.toContainEqual(
      expect.objectContaining({ stage: "catalog_search", status: "completed" }),
    );
    expect(logError).toHaveBeenCalledWith(
      "Shop search activity delivery failed.",
    );
    expect(JSON.stringify(logError.mock.calls)).not.toContain("private");
  });

  it.each([
    ["men", "(gender eq 'Men' or gender eq 'Unisex')", ["Men", "Unisex"]],
    ["women", "(gender eq 'Women' or gender eq 'Unisex')", ["Women", "Unisex"]],
    ["unisex", "(gender eq 'Unisex')", ["Unisex"]],
    [
      "all",
      "(gender eq 'Men' or gender eq 'Women' or gender eq 'Unisex' or gender eq 'Boys' or gender eq 'Girls')",
      ["Men", "Women", "Unisex", "Boys", "Girls"],
    ],
  ] as const)(
    "prefilters and revalidates exact metadata for %s",
    async (department, filter, eligible) => {
      const records = [
        "Men",
        "Women",
        "Unisex",
        "Boys",
        "Girls",
        "Unknown",
        "",
      ].map((gender, index) => ({
        ...product,
        id: `${index}`,
        gender,
      }));
      records.push({
        ...product,
        id: "8",
        gender: "Men",
        articleType: "Shirts",
      });
      records.push({
        ...product,
        id: "9",
        gender: undefined as unknown as string,
      });
      const fetch = providerFetch([vision(), embedding(), { value: records }]);
      vi.stubGlobal("fetch", fetch);
      const result = await searchCatalog({ ...text, department });
      expect(result.map((item) => records[Number(item.id)]!.gender)).toEqual(
        eligible,
      );
      const [, init] = fetch.mock.calls[2] as unknown as [string, RequestInit];
      const body = JSON.parse(init.body as string);
      expect(body.filter).toBe(`articleType eq 'Jackets' and ${filter}`);
      expect(body.vectorFilterMode).toBe("preFilter");
      expect(body.filter).not.toContain("season");
    },
  );

  it("rejects unsupported category metadata or filter injection before provider calls", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      searchCatalog({ ...text, category: "Jackets' or true" } as never),
    ).rejects.toMatchObject({ code: "shop_input" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses season as text relevance only, not a hard filter", async () => {
    const fetch = providerFetch([
      vision(),
      embedding(),
      { value: [{ ...product, articleType: "Handbags", gender: "Women" }] },
    ]);
    vi.stubGlobal("fetch", fetch);
    await searchCatalog({
      mode: "text",
      query: "lightweight handbag Summer",
      category: { field: "articleType", value: "Handbags" },
      department: "women",
      includeUnisex: true,
    });

    const [, visionInit] = fetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    const [, searchInit] = fetch.mock.calls[2] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(visionInit.body as string).text).toBe(
      "lightweight handbag Summer",
    );
    const body = JSON.parse(searchInit.body as string);
    expect(body.search).toBe("lightweight handbag Summer");
    expect(body.filter).toBe(
      "articleType eq 'Handbags' and (gender eq 'Women' or gender eq 'Unisex')",
    );
    expect(body.filter).not.toContain("season");
  });

  it.each([
    ["men", "(gender eq 'Men')", ["Men"]],
    ["women", "(gender eq 'Women')", ["Women"]],
    [
      "all",
      "(gender eq 'Men' or gender eq 'Women' or gender eq 'Boys' or gender eq 'Girls')",
      ["Men", "Women", "Boys", "Girls"],
    ],
  ] as const)(
    "excludes unisex from %s filter and returned records",
    async (department, filter, eligible) => {
      const records = ["Men", "Women", "Unisex", "Boys", "Girls"].map(
        (gender, index) => ({
          ...product,
          id: `${index}`,
          gender,
        }),
      );
      const fetch = providerFetch([vision(), embedding(), { value: records }]);
      vi.stubGlobal("fetch", fetch);
      const result = await searchCatalog({
        ...text,
        department,
        includeUnisex: false,
      });
      expect(result.map((item) => records[Number(item.id)]!.gender)).toEqual(
        eligible,
      );
      const [, init] = fetch.mock.calls[2] as unknown as [string, RequestInit];
      expect(JSON.parse(init.body as string).filter).toBe(
        `articleType eq 'Jackets' and ${filter}`,
      );
    },
  );

  it("combines a full-frame image with the described item and category", async () => {
    vi.stubEnv("AZURE_CLIENT_ID", "managed-client");
    vi.stubEnv("SHOP_FOUNDRY_ENDPOINT", "");
    vi.stubEnv("SHOP_TEXT_EMBEDDING_DEPLOYMENT", "");
    const targetVector = { ...vision(), vector: Array(1024).fill(0.7) };
    const fetch = providerFetch([vision(), targetVector, { value: [product] }]);
    vi.stubGlobal("fetch", fetch);
    await searchCatalog(
      {
        mode: "image",
        query: "black sunglasses on the table",
        category: { field: "articleType", value: "Sunglasses" },
        department: "all",
        includeUnisex: true,
      },
      image,
    );
    expect(identity.managedCredential).toHaveBeenCalledWith({
      clientId: "managed-client",
    });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("vectorizeImage");
    expect(new Uint8Array(init.body as ArrayBuffer)).toEqual(image);
    expect(init.headers).toMatchObject({
      "Content-Type": "application/octet-stream",
    });
    const [targetUrl, targetInit] = fetch.mock.calls[1] as unknown as [
      string,
      RequestInit,
    ];
    expect(targetUrl).toContain("vectorizeText");
    expect(JSON.parse(targetInit.body as string)).toEqual({
      text: "black sunglasses on the table Sunglasses",
    });
    const [, searchInit] = fetch.mock.calls[2] as unknown as [
      string,
      RequestInit,
    ];
    const search = JSON.parse(searchInit.body as string);
    expect(search.search).toBe("black sunglasses on the table Sunglasses");
    expect(
      search.vectorQueries.map((v: { fields: string }) => v.fields),
    ).toEqual(["imageVector", "imageVector"]);
    expect(search.vectorQueries[0].vector).toEqual(vision().vector);
    expect(search.vectorQueries[1].vector).toEqual(targetVector.vector);
    expect(search.filter).toContain("articleType eq ");
  });

  it.each([
    ["black sunglasses", "black sunglasses Sunglasses"],
    ["", "Sunglasses"],
  ])(
    "uses image target query and category when present",
    async (query, target) => {
      const fetch = providerFetch([vision(), vision(), { value: [] }]);
      vi.stubGlobal("fetch", fetch);
      await searchCatalog(
        {
          mode: "image",
          query,
          category: { field: "articleType", value: "Sunglasses" },
          department: "all",
          includeUnisex: true,
        },
        image,
      );
      const [, targetInit] = fetch.mock.calls[1] as unknown as [
        string,
        RequestInit,
      ];
      const [, searchInit] = fetch.mock.calls[2] as unknown as [
        string,
        RequestInit,
      ];
      expect(JSON.parse(targetInit.body as string).text).toBe(target);
      expect(JSON.parse(searchInit.body as string).search).toBe(target);
    },
  );

  it("uses different targets for the same multi-item frame", async () => {
    const fetch = providerFetch([
      vision(),
      vision(),
      { value: [] },
      vision(),
      vision(),
      { value: [] },
    ]);
    vi.stubGlobal("fetch", fetch);
    await searchCatalog(
      {
        mode: "image",
        query: "black sunglasses",
        category: { field: "articleType", value: "Sunglasses" },
        department: "all",
        includeUnisex: true,
      },
      image,
    );
    await searchCatalog(
      {
        mode: "image",
        query: "blue jacket",
        category: { field: "articleType", value: "Jackets" },
        department: "all",
        includeUnisex: true,
      },
      image,
    );
    const target = (index: number) => {
      const [, init] = fetch.mock.calls[index] as unknown as [
        string,
        RequestInit,
      ];
      return JSON.parse(init.body as string).text;
    };
    expect(target(1)).toBe("black sunglasses Sunglasses");
    expect(target(4)).toBe("blue jacket Jackets");
  });

  it("uses the required category to target an image-only query", async () => {
    const fetch = providerFetch([vision(), vision(), { value: [] }]);
    vi.stubGlobal("fetch", fetch);
    expect(
      await searchCatalog(
        {
          mode: "image",
          query: "",
          category: { field: "articleType", value: "Jackets" },
          department: "all",
          includeUnisex: true,
        },
        image,
      ),
    ).toEqual([]);
    const [, init] = fetch.mock.calls[2] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).search).toBe("Jackets");
  });

  it("rejects invalid input without calling providers", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const input of [
      { ...text, query: " " },
      { ...text, query: "word ".repeat(71) },
      { ...text, query: "x".repeat(513) },
      { ...text, mode: "image" as const },
    ])
      await expect(searchCatalog(input)).rejects.toMatchObject({
        code: "shop_input",
      });
    await expect(
      searchCatalog({ ...text, mode: "image" }, new Uint8Array([1, 2, 3, 4])),
    ).rejects.toMatchObject({
      code: "shop_input",
    });
    await expect(
      searchCatalog({ ...text, mode: "image" }, new Uint8Array(4_000_001)),
    ).rejects.toMatchObject({
      code: "shop_input",
    });
    await expect(
      searchCatalog(
        {
          mode: "image",
          query: "word ".repeat(70),
          category: { field: "articleType", value: "Jackets" },
          department: "all",
          includeUnisex: true,
        },
        image,
      ),
    ).rejects.toMatchObject({ code: "shop_input" });
    expect(fetch).not.toHaveBeenCalled();
    expect(identity.getToken).not.toHaveBeenCalled();
  });

  it.each([
    [
      "SHOP_SEARCH_ENDPOINT",
      "https://search-unit.search.windows.net.evil.example",
    ],
    ["SHOP_SEARCH_ENDPOINT", "https://search-unit.search.windows.net/path"],
    ["SHOP_SEARCH_ENDPOINT", "https://user@search-unit.search.windows.net"],
    ["SHOP_VISION_ENDPOINT", "http://vision-unit.cognitiveservices.azure.com"],
    ["SHOP_FOUNDRY_ENDPOINT", "https://foundry-unit.openai.azure.com/other"],
    ["SHOP_SEARCH_INDEX", "../index"],
    ["SHOP_SEARCH_INDEX", "bad--index"],
    ["SHOP_TEXT_EMBEDDING_DEPLOYMENT", "x/y"],
    ["SHOP_IMAGE_HOST", "https://images.example.com"],
    ["SHOP_IMAGE_HOST", "images.example.com:443"],
    ["SHOP_IMAGE_HOST", ""],
  ])("rejects unsafe configuration in %s", async (name, value) => {
    vi.stubEnv(name, value);
    await expect(searchCatalog(text)).rejects.toMatchObject({
      code: "shop_config",
    });
    expect(identity.getToken).not.toHaveBeenCalled();
  });

  it("validates the image host independently and accepts origin Foundry endpoints", async () => {
    expect(configuredImageHost()).toBe("images.example.com");
    vi.stubEnv(
      "SHOP_FOUNDRY_ENDPOINT",
      "https://foundry-unit.openai.azure.com",
    );
    const fetch = providerFetch();
    vi.stubGlobal("fetch", fetch);
    await searchCatalog(text);
    expect(
      (fetch.mock.calls[1] as unknown as [string])[0].endsWith(
        "/openai/v1/embeddings",
      ),
    ).toBe(true);
  });

  it("normalizes a Foundry v1 trailing slash and accepts an Azure index underscore", async () => {
    vi.stubEnv(
      "SHOP_FOUNDRY_ENDPOINT",
      "https://foundry-unit.openai.azure.com/openai/v1/",
    );
    vi.stubEnv("SHOP_SEARCH_INDEX", "catalog_index");
    const fetch = providerFetch();
    vi.stubGlobal("fetch", fetch);
    await searchCatalog(text);
    expect(
      (fetch.mock.calls[1] as unknown as [string])[0].endsWith(
        "/openai/v1/embeddings",
      ),
    ).toBe(true);
  });

  it("drops malformed records and image URLs but preserves valid products", async () => {
    const fetch = providerFetch([
      vision(),
      embedding(),
      {
        value: [
          { ...product, imageUrl: "https://images.example.com.evil.example/a" },
          {
            ...product,
            id: "2",
            description: null,
            productDisplayName: "Scarf",
            articleType: null,
            subCategory: "Accessories",
            imageUrl: "https://user@images.example.com/a",
          },
          {
            ...product,
            id: "3",
            articleType: "",
            subCategory: "",
            masterCategory: null,
            imageUrl: null,
          },
          { ...product, id: "../bad" },
          { ...product, id: "2" },
        ],
      },
    ]);
    vi.stubGlobal("fetch", fetch);
    expect(await searchCatalog(text)).toEqual([
      {
        id: "123A",
        description: "A jacket",
        category: "Jackets",
        categoryLabels: ["Jackets"],
      },
      {
        id: "2",
        description: "A jacket",
        category: "Jackets",
        categoryLabels: ["Jackets"],
        imageUrl: product.imageUrl,
      },
    ]);
  });

  it("preserves nonempty category labels and bounds descriptions without splitting characters", async () => {
    const fetch = providerFetch([
      vision(),
      embedding(),
      {
        value: [
          {
            ...product,
            description: `${"a".repeat(499)}😀${"z".repeat(2000)}`,
            articleType: "Jackets",
            subCategory: " Topwear ",
            masterCategory: " Apparel ",
          },
          {
            ...product,
            id: "2",
            articleType: " ",
            subCategory: null,
            masterCategory: " Apparel ",
          },
          {
            ...product,
            id: "3",
            articleType: null,
            subCategory: " ",
            masterCategory: "",
          },
        ],
      },
    ]);
    vi.stubGlobal("fetch", fetch);
    const items = await searchCatalog(text);
    expect(items[0]).toMatchObject({
      description: "a".repeat(499),
      category: "Jackets",
      categoryLabels: ["Jackets", " Topwear ", " Apparel "],
    });
    expect(items).toHaveLength(1);
  });

  it("removes image URLs containing fragments while retaining products", async () => {
    const fetch = providerFetch([
      vision(),
      embedding(),
      {
        value: [
          { ...product, imageUrl: `${product.imageUrl}#fragment` },
          { ...product, id: "2", imageUrl: `${product.imageUrl}#` },
          { ...product, id: "3", imageUrl: `${product.imageUrl}?part=%23` },
        ],
      },
    ]);
    vi.stubGlobal("fetch", fetch);
    const items = await searchCatalog(text);
    expect(items).toHaveLength(3);
    expect(items[0]).not.toHaveProperty("imageUrl");
    expect(items[1]).not.toHaveProperty("imageUrl");
    expect(items[2]?.imageUrl).toBe(`${product.imageUrl}?part=%23`);
  });

  it.each([
    [
      "wrong Vision version",
      { ...vision(), modelVersion: "other" },
      embedding(),
    ],
    ["wrong Vision dimensions", { ...vision(), vector: [1] }, embedding()],
    [
      "nonfinite Vision vector",
      { ...vision(), vector: Array(1024).fill(null) },
      embedding(),
    ],
    [
      "zero Vision vector",
      { ...vision(), vector: Array(1024).fill(0) },
      embedding(),
    ],
    [
      "wrong text dimensions",
      vision(),
      { data: [{ index: 0, embedding: [1] }] },
    ],
    [
      "wrong text index",
      vision(),
      { data: [{ index: 1, embedding: Array(1536).fill(1) }] },
    ],
  ])(
    "rejects %s without running search",
    async (_label, visionResult, embeddingResult) => {
      const fetch = providerFetch([visionResult, embeddingResult]);
      vi.stubGlobal("fetch", fetch);
      await expect(searchCatalog(text)).rejects.toMatchObject({
        code: "shop_embedding",
      });
      expect(fetch.mock.calls.length).toBeLessThan(3);
    },
  );

  it("fails closed when the image target embedding is invalid or unavailable", async () => {
    const fetch = providerFetch([vision(), { ...vision(), vector: [1] }]);
    vi.stubGlobal("fetch", fetch);
    const request = {
      mode: "image" as const,
      query: "blue jacket",
      category: { field: "articleType" as const, value: "Jackets" },
      department: "all" as const,
      includeUnisex: true,
    };
    await expect(searchCatalog(request, image)).rejects.toMatchObject({
      code: "shop_embedding",
    });
    expect(fetch).toHaveBeenCalledTimes(2);

    const failingFetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(vision()))
      .mockResolvedValueOnce(new Response("private details", { status: 403 }));
    vi.stubGlobal("fetch", failingFetch);
    const error = await searchCatalog(request, image).catch(
      (err: unknown) => err,
    );
    expect(error).toMatchObject({ code: "shop_provider" });
    expect(String(error)).not.toContain("private");
    expect(failingFetch).toHaveBeenCalledTimes(2);
  });

  it("bounds and sanitizes provider and identity failures", async () => {
    identity.getToken.mockRejectedValueOnce(
      new Error("private identity details"),
    );
    await expect(searchCatalog(text)).rejects.toMatchObject({
      code: "shop_identity",
    });
    const fetch = vi.fn(
      async () => new Response("private response", { status: 403 }),
    );
    vi.stubGlobal("fetch", fetch);
    const error = await searchCatalog(text).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AppError);
    expect(String(error)).not.toContain("private");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("x".repeat(1_000_001))),
    );
    await expect(searchCatalog(text)).rejects.toMatchObject({
      code: "shop_response",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { Location: "https://evil.example" },
          }),
      ),
    );
    await expect(searchCatalog(text)).rejects.toMatchObject({
      code: "shop_provider",
    });
  });

  it("honors cancellation before and during a request", async () => {
    const aborted = AbortSignal.abort();
    await expect(searchCatalog(text, undefined, aborted)).rejects.toMatchObject(
      { code: "shop_cancelled" },
    );
    expect(identity.getToken).not.toHaveBeenCalled();
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    const pending = searchCatalog(text, undefined, controller.signal);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "shop_cancelled" });
  });

  it("cancels while embedding an image target without running search", async () => {
    const controller = new AbortController();
    const scope = createCatalogSearchScope();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(vision()))
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    const pending = searchCatalog(
      {
        mode: "image",
        query: "blue jacket",
        category: { field: "articleType", value: "Jackets" },
        department: "all",
        includeUnisex: true,
      },
      image,
      controller.signal,
      scope,
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "shop_cancelled" });
    expect(fetch).toHaveBeenCalledTimes(2);
    const events = vi
      .mocked(console.log)
      .mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(
      events.some(
        (event) =>
          event.stage === "vision_text_vectorization" &&
          event.outcome === "cancelled",
      ),
    ).toBe(true);

    const retryFetch = providerFetch([vision(), { value: [] }]);
    vi.stubGlobal("fetch", retryFetch);
    await searchCatalog(
      {
        mode: "image",
        query: "blue jacket",
        category: { field: "articleType", value: "Jackets" },
        department: "all",
        includeUnisex: true,
      },
      image,
      undefined,
      scope,
    );
    expect(retryFetch).toHaveBeenCalledTimes(2);
  });
});
