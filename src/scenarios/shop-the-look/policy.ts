import { AppError } from "../../server/errors.ts";
import { z } from "zod";
import type { CatalogCategory, CatalogTaxonomy } from "./taxonomy.ts";

export const categoryFields = [
  "masterCategory",
  "subCategory",
  "articleType",
] as const;
export const categoryValueSchema = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => Boolean(value.trim()) && !/[\p{C}]/u.test(value));
export const catalogCategorySchema = z
  .object({ field: z.enum(categoryFields), value: categoryValueSchema })
  .strict();

export function normalizeCategory(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

export function escapeOData(value: string): string {
  return value.replace(/'/g, "''");
}

export type Category = CatalogCategory;
export type Department = "men" | "women" | "unisex" | "all";
export type Recipient = "self" | "spouse" | "friend" | "other";

export function validCategory(value: unknown): value is Category {
  return catalogCategorySchema.safeParse(value).success;
}

export function eligibleCategory(value: unknown, category: Category): boolean {
  return (
    validCategory(category) &&
    typeof value === "string" &&
    normalizeCategory(value) === normalizeCategory(category.value)
  );
}

export function categoryFilter(category: Category): string {
  if (!validCategory(category))
    throw new AppError(
      400,
      "shop_category",
      "A resolved catalog category is required.",
    );
  return `${category.field} eq '${escapeOData(category.value)}'`;
}

const genders = ["Men", "Women", "Unisex", "Boys", "Girls"] as const;
export function eligibleGender(
  value: unknown,
  department: Department,
  includeUnisex: boolean,
): boolean {
  if (typeof value !== "string" || !genders.some((gender) => gender === value))
    return false;
  if (value === "Unisex" && !includeUnisex) return false;
  return (
    department === "all" ||
    (department === "men" && (value === "Men" || value === "Unisex")) ||
    (department === "women" && (value === "Women" || value === "Unisex")) ||
    (department === "unisex" && value === "Unisex")
  );
}

export function departmentFilter(
  department: Department,
  includeUnisex: boolean,
): string {
  const allowed = genders.filter((gender) =>
    eligibleGender(gender, department, includeUnisex),
  );
  return `(${allowed.map((gender) => `gender eq '${gender}'`).join(" or ")})`;
}

export function complement(
  category: Category,
  taxonomy: CatalogTaxonomy,
): Category | undefined {
  if (!validCategory(category) || category.field !== "articleType")
    return undefined;
  if (
    !taxonomy.articleType.every(
      (value) => categoryValueSchema.safeParse(value).success,
    ) ||
    taxonomy.articleType.filter(
      (value) => normalizeCategory(value) === normalizeCategory(category.value),
    ).length !== 1
  )
    return undefined;
  const reviewed: Record<string, string> = {
    tshirts: "Trousers",
    sunglasses: "Tshirts",
  };
  const label = reviewed[normalizeCategory(category.value)];
  if (!label) return undefined;
  const values = taxonomy.articleType.filter(
    (value) => normalizeCategory(value) === normalizeCategory(label),
  );
  return values.length === 1
    ? { field: "articleType", value: values[0]! }
    : undefined;
}
