import { z } from "zod";
import { AppError } from "../../server/errors.ts";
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
let cache: { key: string; expires: number; value: CatalogTaxonomy } | undefined;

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
  const result: Partial<Record<CategoryField, string[]>> = {};
  for (const field of fields) {
    const parsed = facetSchema.safeParse(
      response.data["@search.facets"][field],
    );
    if (!parsed.success) throw invalidTaxonomy();
    const values = parsed.data.map((facet) => facet.value);
    if (new Set(values).size !== values.length) throw invalidTaxonomy();
    result[field] = values.sort((a, b) => a.localeCompare(b));
  }
  return result;
}

export async function getTaxonomy(
  signal?: AbortSignal,
): Promise<CatalogTaxonomy> {
  let key: string;
  try {
    key = catalogTaxonomyKey();
  } catch (error) {
    cache = undefined;
    throw error;
  }
  if (signal?.aborted)
    throw new AppError(499, "shop_cancelled", "Catalog lookup was cancelled.");
  if (cache?.key === key && cache.expires > Date.now())
    return structuredClone(cache.value);
  cache = undefined;
  const controller = new AbortController();
  const timeout = AbortSignal.timeout(30_000);
  const deadline = AbortSignal.any([
    controller.signal,
    timeout,
    ...(signal ? [signal] : []),
  ]);
  try {
    const requestFacets = await createCatalogFacetRequest(deadline);
    const request = (fields: readonly CategoryField[], filter?: string) =>
      requestFacets({
        search: "*",
        top: 0,
        facets: fields.map(
          (field) => `${field},count:${facetLimit},sort:value`,
        ),
        ...(filter ? { filter } : {}),
      });
    const response = await request(categoryFields);
    if (deadline.aborted)
      throw new AppError(
        499,
        "shop_cancelled",
        "Catalog lookup was cancelled.",
      );
    const facets = readFacets(response, categoryFields);
    const masterCategory = facets.masterCategory!;
    const subCategory = facets.subCategory!;
    const articleType = facets.articleType!;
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
            ).subCategory!;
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
    const value = { masterCategory, subCategory, articleType, hierarchy };
    cache = { key, expires: Date.now() + ttl, value };
    return structuredClone(value);
  } catch (error) {
    const aborted = deadline.aborted;
    controller.abort();
    cache = undefined;
    if (signal?.aborted)
      throw new AppError(
        499,
        "shop_cancelled",
        "Catalog lookup was cancelled.",
      );
    if (timeout.aborted)
      throw new AppError(
        504,
        "shop_timeout",
        "Catalog category lookup timed out.",
      );
    if (aborted)
      throw new AppError(
        499,
        "shop_cancelled",
        "Catalog lookup was cancelled.",
      );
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
