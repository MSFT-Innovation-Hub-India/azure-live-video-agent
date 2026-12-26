import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { AppError, log } from "../../server/errors.ts";
import { createCatalogFacetRequest, catalogTaxonomyKey } from "./catalog.ts";
import {
  categoryFields,
  categoryValueSchema,
  normalizeCategory,
  escapeOData,
} from "./policy.ts";
export { normalizeCategory } from "./policy.ts";

export type CategoryField = "masterCategory" | "subCategory" | "articleType";
export type CatalogCategory = { field: CategoryField; value: string };
export type CatalogTaxonomy = {
  masterCategory: string[];
  subCategory: string[];
  articleType: string[];
  hierarchy: { masterCategory: string; subCategories: string[] }[];
};
export type CatalogArticles = {
  articleTypes: { name: string; count: number }[];
};
type CachedTaxonomy = { taxonomy: CatalogTaxonomy; articles: CatalogArticles };

const facetLimit = 1001;
const maxParents = 32;
const concurrency = 4;
const ttl = 60_000;
const facetSchema = z
  .array(
    z.object({
      value: categoryValueSchema,
      count: z.number().int().positive().safe(),
    }),
  )
  .min(1)
  .max(facetLimit - 1);
let cache: { key: string; expires: number; value: CachedTaxonomy } | undefined;
type Refresh = {
  controller: AbortController;
  promise: Promise<CachedTaxonomy>;
  waiters: number;
  settled: boolean;
};
const refreshes = new Map<string, Refresh>();
let articleWaiters = 0;
type TaxonomyStage =
  | "taxonomy_cache_lookup"
  | "taxonomy_cache_hit"
  | "taxonomy_cache_miss"
  | "taxonomy_refresh";
type StageOutcome = "success" | "failure" | "cancelled";

function recordStage(
  stage: TaxonomyStage,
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
      // Logging failures must not change taxonomy behavior.
    }
  }
}

function invalidTaxonomy(): AppError {
  return new AppError(
    502,
    "shop_taxonomy",
    "Catalog categories are unavailable, incomplete or invalid.",
  );
}

function readFacets(data: unknown, fields: readonly CategoryField[]) {
  const response = z
    .object({
      "@search.facets": z.record(z.string(), z.unknown()),
      "@odata.nextLink": z.never().optional(),
      "@search.nextPageParameters": z.never().optional(),
    })
    .safeParse(data);
  if (!response.success) throw invalidTaxonomy();
  const result: Partial<
    Record<CategoryField, { value: string; count: number }[]>
  > = {};
  for (const field of fields) {
    const parsed = facetSchema.safeParse(
      response.data["@search.facets"][field],
    );
    if (!parsed.success) throw invalidTaxonomy();
    const values = parsed.data.map((facet) => facet.value);
    if (new Set(values).size !== values.length) throw invalidTaxonomy();
    result[field] = parsed.data.sort((a, b) => a.value.localeCompare(b.value));
  }
  return result;
}

export async function getTaxonomy(
  signal?: AbortSignal,
  operationId: string = randomUUID(),
): Promise<CatalogTaxonomy> {
  return (await getCachedTaxonomy(signal, operationId)).taxonomy;
}

export async function getCatalogArticles(
  signal?: AbortSignal,
): Promise<CatalogArticles> {
  if (signal?.aborted)
    throw new AppError(499, "shop_cancelled", "Catalog lookup was cancelled.");
  if (articleWaiters >= 8)
    throw new AppError(
      429,
      "shop_busy",
      "Catalog browsing is busy. Please retry.",
    );
  articleWaiters++;
  try {
    return (await getCachedTaxonomy(signal, randomUUID())).articles;
  } finally {
    articleWaiters--;
  }
}

async function getCachedTaxonomy(
  signal: AbortSignal | undefined,
  operationId: string,
): Promise<CachedTaxonomy> {
  const cacheStarted = performance.now();
  let key: string;
  try {
    key = catalogTaxonomyKey();
  } catch (error) {
    cache = undefined;
    recordStage("taxonomy_cache_lookup", cacheStarted, "failure", operationId);
    throw error;
  }
  if (signal?.aborted) {
    recordStage(
      "taxonomy_cache_lookup",
      cacheStarted,
      "cancelled",
      operationId,
    );
    throw new AppError(499, "shop_cancelled", "Catalog lookup was cancelled.");
  }
  if (cache?.key === key && cache.expires > Date.now()) {
    recordStage("taxonomy_cache_hit", cacheStarted, "success", operationId);
    return structuredClone(cache.value);
  }
  recordStage("taxonomy_cache_miss", cacheStarted, "success", operationId);
  cache = undefined;
  let refresh = refreshes.get(key);
  if (!refresh) {
    const controller = new AbortController();
    refresh = {
      controller,
      waiters: 0,
      settled: false,
      promise: refreshTaxonomy(key, controller, operationId),
    };
    refreshes.set(key, refresh);
    const entry = refresh;
    void entry.promise.then(
      () => {
        entry.settled = true;
        if (refreshes.get(key) === entry) refreshes.delete(key);
      },
      () => {
        entry.settled = true;
        if (refreshes.get(key) === entry) refreshes.delete(key);
      },
    );
  }
  const entry = refresh;
  if (entry.waiters >= 64)
    throw new AppError(
      429,
      "shop_busy",
      "Catalog lookup is busy. Please retry.",
    );
  entry.waiters++;
  try {
    const value = await new Promise<CachedTaxonomy>((resolve, reject) => {
      const abort = () =>
        reject(
          new AppError(499, "shop_cancelled", "Catalog lookup was cancelled."),
        );
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      entry.promise.then(
        (value) => {
          signal?.removeEventListener("abort", abort);
          resolve(value);
        },
        (error: unknown) => {
          signal?.removeEventListener("abort", abort);
          reject(error);
        },
      );
    });
    return structuredClone(value);
  } finally {
    entry.waiters--;
    if (!entry.settled && entry.waiters === 0) {
      if (refreshes.get(key) === entry) refreshes.delete(key);
      entry.controller.abort();
    }
  }
}

function withDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(invalidTaxonomy());
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    work.then(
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

async function refreshTaxonomy(
  key: string,
  controller: AbortController,
  operationId: string,
): Promise<CachedTaxonomy> {
  const refreshStarted = performance.now();
  const timeout = AbortSignal.timeout(30_000);
  const deadline = AbortSignal.any([controller.signal, timeout]);
  try {
    const requestFacets = await withDeadline(
      createCatalogFacetRequest(deadline),
      deadline,
    );
    const request = (fields: readonly CategoryField[], filter?: string) =>
      withDeadline(
        requestFacets({
          search: "*",
          top: 0,
          facets: fields.map(
            (field) => `${field},count:${facetLimit},sort:value`,
          ),
          ...(filter ? { filter } : {}),
        }),
        deadline,
      );
    const response = await request(categoryFields);
    if (deadline.aborted)
      throw new AppError(
        499,
        "shop_cancelled",
        "Catalog lookup was cancelled.",
      );
    const facets = readFacets(response, categoryFields);
    const masterCategory = facets.masterCategory!.map((facet) => facet.value);
    const subCategory = facets.subCategory!.map((facet) => facet.value);
    const articleType = facets.articleType!.map((facet) => facet.value);
    const articles = {
      articleTypes: facets.articleType!.map(({ value, count }) => ({
        name: value,
        count,
      })),
    };
    if (masterCategory.length > maxParents) throw invalidTaxonomy();
    const hierarchy: CatalogTaxonomy["hierarchy"] = [];
    for (
      let offset = 0;
      offset < masterCategory.length;
      offset += concurrency
    ) {
      const batch = await Promise.all(
        masterCategory
          .slice(offset, offset + concurrency)
          .map(async (parent) => {
            if (deadline.aborted)
              throw new AppError(
                499,
                "shop_cancelled",
                "Catalog lookup was cancelled.",
              );
            const children = readFacets(
              await request(
                ["subCategory"],
                `masterCategory eq '${escapeOData(parent)}'`,
              ),
              ["subCategory"],
            ).subCategory!.map((facet) => facet.value);
            if (children.some((child) => !subCategory.includes(child)))
              throw invalidTaxonomy();
            return { masterCategory: parent, subCategories: children };
          }),
      );
      hierarchy.push(...batch);
    }
    if (
      subCategory.some(
        (child) =>
          !hierarchy.some((parent) => parent.subCategories.includes(child)),
      )
    )
      throw invalidTaxonomy();
    if (deadline.aborted)
      throw new AppError(
        499,
        "shop_cancelled",
        "Catalog lookup was cancelled.",
      );
    const value = {
      taxonomy: { masterCategory, subCategory, articleType, hierarchy },
      articles,
    };
    cache = { key, expires: Date.now() + ttl, value };
    recordStage("taxonomy_refresh", refreshStarted, "success", operationId);
    return value;
  } catch (error) {
    const aborted = deadline.aborted;
    controller.abort();
    if (timeout.aborted) {
      recordStage("taxonomy_refresh", refreshStarted, "failure", operationId);
      throw new AppError(
        504,
        "shop_timeout",
        "Catalog category lookup timed out.",
      );
    }
    if (aborted) {
      recordStage("taxonomy_refresh", refreshStarted, "cancelled", operationId);
      throw new AppError(
        499,
        "shop_cancelled",
        "Catalog lookup was cancelled.",
      );
    }
    recordStage("taxonomy_refresh", refreshStarted, "failure", operationId);
    throw error instanceof AppError ? error : invalidTaxonomy();
  }
}

function plural(value: string): string {
  if (/[^aeiou]y$/.test(value)) return `${value.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(value)) return `${value}es`;
  return `${value}s`;
}

export function resolveCategory(
  value: string,
  taxonomy: CatalogTaxonomy,
): CatalogCategory {
  if (typeof value !== "string" || value.length > 120 || /[\p{C}]/u.test(value))
    throw new AppError(
      400,
      "shop_category",
      "Please specify a catalog category.",
    );
  const explicit =
    /^(masterCategory|subCategory|articleType)\s*:\s*(.+)$/i.exec(value.trim());
  const field = explicit
    ? categoryFields.find(
        (candidate) => candidate.toLowerCase() === explicit[1]!.toLowerCase(),
      )
    : undefined;
  const label = normalizeCategory(explicit ? explicit[2]! : value);
  if (!label)
    throw new AppError(
      400,
      "shop_category",
      "Please specify a catalog category.",
    );
  const candidates: CatalogCategory[] = [];
  for (const candidateField of categoryFields) {
    if (field && field !== candidateField) continue;
    const values = taxonomy[candidateField];
    if (
      !Array.isArray(values) ||
      !values.every((v) => categoryValueSchema.safeParse(v).success)
    )
      throw invalidTaxonomy();
    for (const candidate of values)
      candidates.push({ field: candidateField, value: candidate });
  }
  const exact = candidates.filter(
    (candidate) => normalizeCategory(candidate.value) === label,
  );
  let matches = exact;
  if (!exact.length)
    matches = candidates.filter((candidate) => {
      const normalized = normalizeCategory(candidate.value);
      return plural(normalized) === label || plural(label) === normalized;
    });
  // Never use field precedence to choose between different morphological labels.
  if (
    !field &&
    new Set(matches.map((candidate) => normalizeCategory(candidate.value)))
      .size === 1 &&
    matches.some((candidate) => candidate.field === "articleType")
  )
    matches = matches.filter((candidate) => candidate.field === "articleType");
  if (matches.length !== 1)
    throw new AppError(
      400,
      "shop_category",
      matches.length
        ? "Category is ambiguous; specify masterCategory:, subCategory: or articleType: with the exact catalog label."
        : "Please specify a category observed in the catalog.",
    );
  return { ...matches[0]! };
}
