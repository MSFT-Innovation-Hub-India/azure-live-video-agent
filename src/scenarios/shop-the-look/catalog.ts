import {
  DefaultAzureCredential,
  ManagedIdentityCredential,
} from "@azure/identity";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { AppError, log } from "../../server/errors.ts";
import {
  categoryFilter,
  departmentFilter,
  eligibleCategory,
  eligibleGender,
  catalogCategorySchema,
  categoryValueSchema,
  type Department,
} from "./policy.ts";
import type { CatalogCategory } from "./taxonomy.ts";
import {
  catalogPriceSchema,
  eligiblePrice,
  priceConstraintSchema,
  priceFilter,
  type PriceConstraint,
} from "./price.ts";

export interface CatalogItem {
  id: string;
  description: string;
  category: string;
  categoryLabels?: string[];
  imageUrl?: string;
  price?: { amount: number; currency: "INR" };
}

export interface CatalogQuery {
  query: string;
  category: CatalogCategory;
  department: Department;
  includeUnisex: boolean;
  mode: "text" | "image";
  priceConstraint?: PriceConstraint;
}

const visionModel = "2023-04-15";
const maxResponseBytes = 1_000_000;
const maxImageBytes = 4_000_000;
const cognitiveScope = "https://cognitiveservices.azure.com/.default";
const searchScope = "https://search.azure.com/.default";
const querySchema = z
  .object({
    query: z.string().trim().max(512),
    category: catalogCategorySchema,
    department: z.enum(["men", "women", "unisex", "all"]),
    includeUnisex: z.boolean(),
    mode: z.enum(["text", "image"]),
    priceConstraint: priceConstraintSchema.optional(),
  })
  .strict();
const visionVector = z
  .object({
    modelVersion: z.literal(visionModel),
    vector: z.array(z.number().finite()).length(1024),
  })
  .refine(({ vector }) => vector.some((n) => n !== 0));
const textVector = z.object({
  data: z
    .array(
      z.object({
        index: z.literal(0),
        embedding: z
          .array(z.number().finite())
          .length(1536)
          .refine((vector) => vector.some((n) => n !== 0)),
      }),
    )
    .length(1),
});
const searchResponse = z.object({ value: z.array(z.unknown()).max(20) });
type CatalogStage =
  | "cognitive_auth"
  | "search_auth"
  | "vision_image_vectorization"
  | "vision_text_vectorization"
  | "text_vectorization"
  | "search";
type StageOutcome = "success" | "failure" | "cancelled";

export type CatalogActivity = {
  operationId: string;
  stage:
    | "image_embedding"
    | "visual_text_embedding"
    | "text_embedding"
    | "catalog_search";
  status: "started" | "completed" | "failed";
};

type SharedWork<T> = {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
  settled: boolean;
  value?: T;
};

export interface CatalogSearchScope {
  operationId: string;
  onActivity?: (activity: CatalogActivity) => void;
  textVectors: Map<string, SharedWork<number[]>>;
  imageVectors: Map<string, SharedWork<number[]>>;
  credentials: Map<string, DefaultAzureCredential | ManagedIdentityCredential>;
  tokens: Map<
    string,
    SharedWork<{ token: string; expiresOnTimestamp: number }>
  >;
}

export function createCatalogSearchScope(
  onActivity?: (activity: CatalogActivity) => void,
): CatalogSearchScope {
  return {
    operationId: randomUUID(),
    onActivity,
    textVectors: new Map(),
    imageVectors: new Map(),
    credentials: new Map(),
    tokens: new Map(),
  };
}

function recordStage(
  stage: CatalogStage,
  started: number,
  outcome: StageOutcome,
  operationId: string,
): void {
  try {
    log("shop.catalog.stage", {
      stage,
      durationMs: Math.max(0, performance.now() - started),
      outcome,
      operationId,
    });
  } catch {
    try {
      console.error("shop.catalog.stage logging failed");
    } catch {
      // Logging failures must not change search behavior.
    }
  }
}

async function measured<T>(
  stage: CatalogStage,
  signal: AbortSignal,
  operationId: string,
  operation: () => Promise<T>,
  onActivity?: (activity: CatalogActivity) => void,
): Promise<T> {
  const started = performance.now();
  const activityStage: CatalogActivity["stage"] | undefined =
    stage === "vision_image_vectorization"
      ? "image_embedding"
      : stage === "vision_text_vectorization"
        ? "visual_text_embedding"
        : stage === "text_vectorization"
          ? "text_embedding"
          : stage === "search"
            ? "catalog_search"
            : undefined;
  const activityId = onActivity && activityStage ? randomUUID() : undefined;
  const notify = (status: CatalogActivity["status"]) => {
    if (!onActivity || !activityStage || !activityId) return;
    try {
      onActivity({ operationId: activityId, stage: activityStage, status });
    } catch {
      console.error("Shop search activity delivery failed.");
    }
  };
  notify("started");
  try {
    const result = await operation();
    recordStage(stage, started, "success", operationId);
    notify("completed");
    return result;
  } catch (error) {
    recordStage(
      stage,
      started,
      signal.aborted ? "cancelled" : "failure",
      operationId,
    );
    notify("failed");
    throw error;
  }
}

function memoizedWork<T>(
  cache: Map<string, SharedWork<T>> | undefined,
  key: string,
  signal: AbortSignal,
  stage: CatalogStage,
  operationId: string,
  operation: (signal: AbortSignal) => Promise<T>,
  onActivity?: (activity: CatalogActivity) => void,
  canReuse: (value: T) => boolean = () => true,
): Promise<T> {
  if (signal.aborted) return Promise.reject(cancelled(signal));
  if (!cache)
    return measured(
      stage,
      signal,
      operationId,
      () => operation(signal),
      onActivity,
    );
  let work = cache.get(key);
  if (work?.settled && work.value !== undefined && !canReuse(work.value)) {
    cache.delete(key);
    work = undefined;
  }
  if (!work) {
    const controller = new AbortController();
    const workSignal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(20_000),
    ]);
    work = {
      controller,
      waiters: 0,
      settled: false,
      promise: measured(
        stage,
        workSignal,
        operationId,
        () => operation(workSignal),
        onActivity,
      ),
    };
    cache.set(key, work);
    const entry = work;
    void entry.promise.then(
      (value) => {
        entry.settled = true;
        entry.value = value;
      },
      () => {
        entry.settled = true;
        if (cache.get(key) === entry) cache.delete(key);
      },
    );
  }
  const entry = work;
  entry.waiters++;
  return withAbort(entry.promise, signal).finally(() => {
    entry.waiters--;
    if (!entry.settled && entry.waiters === 0) {
      if (cache.get(key) === entry) cache.delete(key);
      entry.controller.abort();
    }
  });
}

function imageKey(image: Uint8Array, vectorizeUrl: string): string {
  const fingerprint = createHash("sha256").update(image).digest("hex");
  return JSON.stringify([vectorizeUrl, fingerprint]);
}

const productSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9]{1,64}$/),
  description: z.string().max(maxResponseBytes).nullish(),
  productDisplayName: z.string().max(maxResponseBytes).nullish(),
  articleType: categoryValueSchema.nullish(),
  subCategory: categoryValueSchema.nullish(),
  masterCategory: categoryValueSchema.nullish(),
  gender: z.string().max(100).nullish(),
  imageUrl: z.unknown().optional(),
  price: z.unknown().optional(),
  currency: z.unknown().optional(),
});

function configError(name: string): AppError {
  return new AppError(503, "shop_config", `${name} is missing or invalid.`);
}

function setting(name: string): string {
  const value = process.env[name];
  if (!value || value !== value.trim() || value.length > 2048)
    throw configError(name);
  return value;
}

function endpoint(
  name: string,
  suffixes: string[],
  allowOpenAiPath = false,
): string {
  const value = setting(name);
  try {
    const url = new URL(value);
    const validHost = suffixes.some((suffix) => {
      if (!url.hostname.endsWith(`.${suffix}`)) return false;
      const resource = url.hostname.slice(0, -suffix.length - 1);
      return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(resource);
    });
    if (
      url.protocol !== "https:" ||
      !validHost ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      !(
        url.pathname === "/" ||
        (allowOpenAiPath && /^\/openai\/v1\/?$/.test(url.pathname))
      )
    )
      throw configError(name);
    return url.origin + (url.pathname === "/" ? "" : "/openai/v1");
  } catch {
    throw configError(name);
  }
}

export function configuredImageHost(): string {
  const value = setting("SHOP_IMAGE_HOST");
  if (
    value.length > 253 ||
    value !== value.toLowerCase() ||
    !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
      value,
    )
  )
    throw configError("SHOP_IMAGE_HOST");
  return value;
}

function identifier(name: string, pattern: RegExp): string {
  const value = setting(name);
  if (!pattern.test(value)) throw configError(name);
  return value;
}

function cancelled(signal: AbortSignal): AppError {
  return signal.aborted
    ? new AppError(
        499,
        "shop_cancelled",
        "Catalog search was cancelled or timed out.",
      )
    : new AppError(
        502,
        "shop_unavailable",
        "Catalog search service is unavailable.",
      );
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(cancelled(signal));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(cancelled(signal));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

async function request(
  url: string,
  body: string | ArrayBuffer,
  contentType: string,
  token: string,
  signal: AbortSignal,
): Promise<unknown> {
  let response: Response;
  try {
    response = await withAbort(
      fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": contentType,
          Accept: "application/json",
        },
        body,
        redirect: "error",
        signal,
      }),
      signal,
    );
  } catch {
    throw cancelled(signal);
  }
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => {});
    throw new AppError(
      502,
      "shop_provider",
      "A catalog service rejected the request.",
    );
  }
  try {
    if (!response.body) throw new Error();
    const length = response.headers.get("content-length");
    if (length && (!/^\d+$/.test(length) || Number(length) > maxResponseBytes))
      throw new Error();
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    let size = 0;
    try {
      while (true) {
        const { done, value } = await withAbort(reader.read(), signal);
        if (done) break;
        size += value.byteLength;
        if (size > maxResponseBytes) throw new Error();
        text += decoder.decode(value, { stream: true });
      }
      return JSON.parse(text + decoder.decode()) as unknown;
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } catch {
    if (signal.aborted) throw cancelled(signal);
    throw new AppError(
      502,
      "shop_response",
      "A catalog service returned an invalid response.",
    );
  }
}

function validImageUrl(value: unknown, host: string): string | undefined {
  if (typeof value !== "string" || value.length > 2048 || value.includes("#"))
    return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== host ||
      url.username ||
      url.password ||
      url.port
    )
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function mapProducts(
  data: unknown,
  host: string,
  query: CatalogQuery,
): CatalogItem[] {
  const parsed = searchResponse.safeParse(data);
  if (!parsed.success)
    throw new AppError(
      502,
      "shop_response",
      "Catalog search returned an invalid response.",
    );
  const results: CatalogItem[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.data.value) {
    const product = productSchema.safeParse(raw);
    if (!product.success || seen.has(product.data.id)) continue;
    const p = product.data;
    const parsedPrice = catalogPriceSchema.safeParse({
      amount: p.price,
      currency: p.currency,
    });
    if (
      !eligibleCategory(p[query.category.field], query.category) ||
      !eligibleGender(p.gender, query.department, query.includeUnisex) ||
      (query.priceConstraint &&
        (!parsedPrice.success ||
          !eligiblePrice(parsedPrice.data, query.priceConstraint)))
    )
      continue;
    const sourceDescription =
      p.description?.trim() || p.productDisplayName?.trim();
    if (!sourceDescription) continue;
    let description = sourceDescription.slice(0, 500);
    if (/[\uD800-\uDBFF]$/.test(description))
      description = description.slice(0, -1);
    if (!description.trim()) continue;
    const categoryLabels = [
      p.articleType,
      p.subCategory,
      p.masterCategory,
    ].filter((label): label is string => Boolean(label));
    const category = query.category.value;
    const imageUrl = validImageUrl(p.imageUrl, host);
    results.push({
      id: p.id,
      description,
      category,
      ...(categoryLabels.length ? { categoryLabels } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      ...(parsedPrice.success ? { price: parsedPrice.data } : {}),
    });
    seen.add(p.id);
  }
  return results;
}

export async function searchCatalog(
  input: CatalogQuery,
  image?: Uint8Array,
  signal?: AbortSignal,
  scope?: CatalogSearchScope,
): Promise<CatalogItem[]> {
  const parsed = querySchema.safeParse(input);
  if (
    !parsed.success ||
    (parsed.data.department === "unisex" && !parsed.data.includeUnisex) ||
    (parsed.data.mode === "text" &&
      (!parsed.data.query || parsed.data.query.split(/\s+/).length > 70)) ||
    (parsed.data.mode === "image" &&
      (!(image instanceof Uint8Array) ||
        image.length < 4 ||
        image.length > maxImageBytes ||
        image[0] !== 0xff ||
        image[1] !== 0xd8 ||
        image[image.length - 2] !== 0xff ||
        image[image.length - 1] !== 0xd9 ||
        [parsed.data.query, parsed.data.category.value]
          .filter(Boolean)
          .join(" ")
          .split(/\s+/).length > 70))
  )
    throw new AppError(
      400,
      "shop_input",
      "A valid catalog query or JPEG image is required.",
    );
  const query = parsed.data;
  const search = endpoint("SHOP_SEARCH_ENDPOINT", ["search.windows.net"]);
  const index = identifier(
    "SHOP_SEARCH_INDEX",
    /^(?=.{2,128}$)(?!.*[-_]{2})[a-z0-9][a-z0-9_-]*[a-z0-9]$/,
  );
  const vision = endpoint("SHOP_VISION_ENDPOINT", [
    "cognitiveservices.azure.com",
    "services.ai.azure.com",
  ]);
  const host = configuredImageHost();
  const foundry =
    query.mode === "text"
      ? endpoint(
          "SHOP_FOUNDRY_ENDPOINT",
          ["services.ai.azure.com", "openai.azure.com"],
          true,
        )
      : "";
  const deployment =
    query.mode === "text"
      ? identifier(
          "SHOP_TEXT_EMBEDDING_DEPLOYMENT",
          /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
        )
      : "";
  const controller = new AbortController();
  const deadline = AbortSignal.any([
    controller.signal,
    ...(signal ? [signal] : []),
    AbortSignal.timeout(20_000),
  ]);
  const operationId = scope?.operationId ?? randomUUID();
  if (deadline.aborted) throw cancelled(deadline);
  const identity = process.env.AZURE_CLIENT_ID ?? "";
  let credential: DefaultAzureCredential | ManagedIdentityCredential;
  try {
    const existing = scope?.credentials.get(identity);
    credential =
      existing ??
      (identity
        ? new ManagedIdentityCredential({ clientId: identity })
        : new DefaultAzureCredential());
    if (!existing) scope?.credentials.set(identity, credential);
  } catch {
    throw new AppError(503, "shop_identity", "Catalog authentication failed.");
  }
  async function token(
    resourceScope: string,
    stage: "cognitive_auth" | "search_auth",
  ): Promise<string> {
    try {
      const usable = (access: { token: string; expiresOnTimestamp: number }) =>
        typeof access.token === "string" &&
        access.token.length > 0 &&
        Number.isFinite(access.expiresOnTimestamp) &&
        access.expiresOnTimestamp > Date.now() + 20_000;
      const access = await memoizedWork(
        scope?.tokens,
        JSON.stringify([identity, resourceScope]),
        deadline,
        stage,
        operationId,
        async (workSignal) => {
          const result = await withAbort(
            credential.getToken(resourceScope, { abortSignal: workSignal }),
            workSignal,
          );
          if (!result || !usable(result)) throw new Error();
          return result;
        },
        undefined,
        usable,
      );
      if (!usable(access)) throw new Error();
      return access.token;
    } catch {
      if (deadline.aborted) throw cancelled(deadline);
      throw new AppError(
        503,
        "shop_identity",
        "Catalog authentication failed.",
      );
    }
  }
  try {
    const [cognitiveToken, searchToken] = await Promise.all([
      token(cognitiveScope, "cognitive_auth"),
      token(searchScope, "search_auth"),
    ]);
    const visionUrl = `${vision}/computervision/retrieval:vectorizeImage?api-version=2024-02-01&model-version=${visionModel}`;
    const imageTarget =
      query.mode === "image"
        ? [query.query, query.category.value].filter(Boolean).join(" ")
        : "";
    const vectorWork: Promise<number[]>[] = [];
    const vectorFields: string[] = [];
    if (query.mode === "image") {
      const vectorKey = imageKey(image!, visionUrl);
      vectorWork.push(
        memoizedWork(
          scope?.imageVectors,
          vectorKey,
          deadline,
          "vision_image_vectorization",
          operationId,
          async (workSignal) => {
            const result = visionVector.safeParse(
              await request(
                visionUrl,
                new Uint8Array(image!).buffer,
                "application/octet-stream",
                cognitiveToken,
                workSignal,
              ),
            );
            if (!result.success)
              throw new AppError(
                502,
                "shop_embedding",
                "Vision returned an incompatible embedding.",
              );
            return result.data.vector;
          },
          scope?.onActivity,
        ),
      );
      vectorFields.push("imageVector");
    }
    if (imageTarget || query.mode === "text") {
      const target = imageTarget || query.query;
      const vectorizeTextUrl = `${vision}/computervision/retrieval:vectorizeText?api-version=2024-02-01&model-version=${visionModel}`;
      vectorWork.push(
        memoizedWork(
          scope?.textVectors,
          JSON.stringify(["vision-text", vectorizeTextUrl, target]),
          deadline,
          "vision_text_vectorization",
          operationId,
          async (workSignal) => {
            const result = visionVector.safeParse(
              await request(
                vectorizeTextUrl,
                JSON.stringify({ text: target }),
                "application/json",
                cognitiveToken,
                workSignal,
              ),
            );
            if (!result.success)
              throw new AppError(
                502,
                "shop_embedding",
                "Vision returned an incompatible embedding.",
              );
            return result.data.vector;
          },
          scope?.onActivity,
        ),
      );
      vectorFields.push("imageVector");
    }
    if (query.mode === "text") {
      const base = foundry.endsWith("/openai/v1")
        ? foundry
        : `${foundry}/openai/v1`;
      const embedUrl = `${base}/embeddings`;
      const embedBody = JSON.stringify({
        model: deployment,
        input: [query.query],
        dimensions: 1536,
      });
      vectorWork.push(
        memoizedWork(
          scope?.textVectors,
          JSON.stringify(["text", embedUrl, deployment, query.query]),
          deadline,
          "text_vectorization",
          operationId,
          async (workSignal) => {
            const result = textVector.safeParse(
              await request(
                embedUrl,
                embedBody,
                "application/json",
                cognitiveToken,
                workSignal,
              ),
            );
            if (!result.success)
              throw new AppError(
                502,
                "shop_embedding",
                "Text embedding returned an incompatible vector.",
              );
            return result.data.data[0]!.embedding;
          },
          scope?.onActivity,
        ),
      );
      vectorFields.push("textVector");
    }
    const vectors = (await Promise.all(vectorWork)).map((vector, index) => ({
      kind: "vector",
      vector,
      fields: vectorFields[index]!,
      k: 50,
    }));
    const body = {
      top: 20,
      select:
        "id,productDisplayName,description,articleType,subCategory,masterCategory,gender,imageUrl,price,currency",
      filter: `${categoryFilter(query.category)} and ${departmentFilter(query.department, query.includeUnisex)}${query.priceConstraint ? ` and ${priceFilter(query.priceConstraint)}` : ""}`,
      vectorFilterMode: "preFilter",
      ...((query.mode === "image" ? imageTarget : query.query)
        ? { search: query.mode === "image" ? imageTarget : query.query }
        : {}),
      vectorQueries: vectors,
    };
    return await measured(
      "search",
      deadline,
      operationId,
      async () =>
        mapProducts(
          await request(
            `${search}/indexes/${index}/docs/search?api-version=2024-07-01`,
            JSON.stringify(body),
            "application/json",
            searchToken,
            deadline,
          ),
          host,
          query as CatalogQuery,
        ),
      scope?.onActivity,
    );
  } finally {
    controller.abort();
  }
}

export function catalogTaxonomyKey(): string {
  const search = endpoint("SHOP_SEARCH_ENDPOINT", ["search.windows.net"]);
  const index = identifier(
    "SHOP_SEARCH_INDEX",
    /^(?=.{2,128}$)(?!.*[-_]{2})[a-z0-9][a-z0-9_-]*[a-z0-9]$/,
  );
  return JSON.stringify([search, index, process.env.AZURE_CLIENT_ID ?? ""]);
}

type CatalogFacetQuery = {
  search: string;
  top: number;
  facets: string[];
  filter?: string;
};

export async function createCatalogFacetRequest(
  signal: AbortSignal,
): Promise<(body: CatalogFacetQuery) => Promise<unknown>> {
  const [search, index] = JSON.parse(catalogTaxonomyKey()) as [string, string];
  if (signal.aborted) throw cancelled(signal);
  try {
    const credential = process.env.AZURE_CLIENT_ID
      ? new ManagedIdentityCredential({ clientId: process.env.AZURE_CLIENT_ID })
      : new DefaultAzureCredential();
    const access = await withAbort(
      credential.getToken(searchScope, { abortSignal: signal }),
      signal,
    );
    if (!access?.token) throw new Error();
    const token = access.token;
    return (body) =>
      request(
        `${search}/indexes/${index}/docs/search?api-version=2024-07-01`,
        JSON.stringify(body),
        "application/json",
        token,
        signal,
      );
  } catch (error) {
    if (signal.aborted) throw cancelled(signal);
    if (error instanceof AppError) throw error;
    throw new AppError(503, "shop_identity", "Catalog authentication failed.");
  }
}
