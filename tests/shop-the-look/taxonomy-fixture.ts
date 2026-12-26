import type { CatalogTaxonomy } from "../../src/scenarios/shop-the-look/taxonomy.ts";

export const taxonomy: CatalogTaxonomy = {
  masterCategory: ["Apparel", "Accessories", "Footwear"],
  subCategory: ["Shoes", "Socks", "Topwear", "Bottomwear"],
  articleType: [
    "Tshirts",
    "Shirts",
    "Trousers",
    "Sunglasses",
    "Handbags",
    "Socks",
  ],
  hierarchy: [
    { masterCategory: "Apparel", subCategories: ["Topwear", "Bottomwear"] },
    { masterCategory: "Accessories", subCategories: ["Socks"] },
    { masterCategory: "Footwear", subCategories: ["Shoes"] },
  ],
};
