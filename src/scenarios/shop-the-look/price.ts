import { z } from "zod";

const maxPrice = 2_147_483_647;
const amount = z.number().finite().min(0).max(maxPrice);
const bound = z.object({ amount, inclusive: z.boolean() }).strict();

export const priceConstraintSchema = z
  .object({
    currency: z.literal("INR"),
    lower: bound.nullable(),
    upper: bound.nullable(),
  })
  .strict()
  .refine(({ lower, upper }) => {
    if (!lower || !upper) return true;
    return (
      lower.amount < upper.amount ||
      (lower.amount === upper.amount && lower.inclusive && upper.inclusive)
    );
  });

export type PriceConstraint = z.infer<typeof priceConstraintSchema>;

export const catalogPriceSchema = z
  .object({
    amount: z.number().int().min(0).max(maxPrice),
    currency: z.literal("INR"),
  })
  .strict();

export function eligiblePrice(
  price: z.infer<typeof catalogPriceSchema>,
  constraint: PriceConstraint,
): boolean {
  const { lower, upper } = constraint;
  return (
    price.currency === constraint.currency &&
    (!lower ||
      (lower.inclusive
        ? price.amount >= lower.amount
        : price.amount > lower.amount)) &&
    (!upper ||
      (upper.inclusive
        ? price.amount <= upper.amount
        : price.amount < upper.amount))
  );
}

export function priceFilter(constraint: PriceConstraint): string {
  const filters = ["currency eq 'INR'"];
  const min = constraint.lower
    ? constraint.lower.inclusive
      ? Math.ceil(constraint.lower.amount)
      : Math.floor(constraint.lower.amount) + 1
    : 0;
  const max = constraint.upper
    ? constraint.upper.inclusive
      ? Math.floor(constraint.upper.amount)
      : Math.ceil(constraint.upper.amount) - 1
    : maxPrice;
  if (min > max)
    return `${filters[0]} and price ge ${maxPrice} and price le -1`;
  if (constraint.lower) {
    filters.push(`price ge ${min}`);
  }
  if (constraint.upper) {
    filters.push(`price le ${max}`);
  }
  return filters.join(" and ");
}
