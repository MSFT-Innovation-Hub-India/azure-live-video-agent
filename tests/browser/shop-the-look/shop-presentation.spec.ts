import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import type { ShopGroup } from "../../../src/scenarios/shop-the-look/presentation.ts";

declare global {
  interface Window {
    renderShopResults: (container: HTMLElement, groups: ShopGroup[]) => void;
  }
}

let source: string;
let css: string;
let requests: string[];

test.beforeAll(async () => {
  const sourceFile = await readFile(
    "src/scenarios/shop-the-look/presentation.ts",
    "utf8",
  );
  source = stripTypeScriptTypes(sourceFile);
  css = await readFile("src/scenarios/shop-the-look/presentation.css", "utf8");
});

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 600 });
  requests = [];
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    requests.push(url);
    if (url === "https://shop.test/") {
      await route.fulfill({
        contentType: "text/html",
        body: '<base href="https://external.test/"><main></main>',
      });
    } else if (url === "https://shop.test/api/shop/images/valid") {
      await route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
      });
    } else {
      await route.abort();
    }
  });
  await page.goto("https://shop.test/");
  await page.addStyleTag({ content: css });
  await page.addScriptTag({
    type: "module",
    content: `${source}\nwindow.renderShopResults = renderShopResults;`,
  });
});

async function render(page: Page, groups: ShopGroup[]): Promise<void> {
  await page.evaluate((data) => {
    const container = document.querySelector("main");
    if (!container) throw new Error("Missing test container.");
    window.renderShopResults(container, data);
  }, groups);
}

test("renders untrusted text, labeled groups and accessible product lists", async ({
  page,
}) => {
  await render(page, [
    {
      label: "<b>Jackets</b>",
      inferred: true,
      products: [{ id: "1", description: '<img src=x onerror="alert(1)">' }],
    },
    { label: "Hats", inferred: false, products: [] },
  ]);

  await expect(page.locator("h3")).toHaveText([
    "<b>Jackets</b> (inferred)",
    "Hats",
  ]);
  await expect(page.locator("b, img")).toHaveCount(0);
  await expect(page.locator("li")).toContainText(
    '<img src=x onerror="alert(1)">',
  );
  await expect(page.getByText("Image unavailable")).toHaveCount(1);
  await expect(
    page.getByText("No products found in this category."),
  ).toHaveCount(1);
  await expect(
    page.getByRole("region", { name: "<b>Jackets</b> (inferred) products" }),
  ).toHaveCount(1);
});

test("only requests approved image paths and falls back on image errors", async ({
  page,
}) => {
  const invalid = [
    "https://external.test/image.svg",
    "//external.test/image.svg",
    "/\\external.test/image.svg",
    "/api/shop/images/valid?redirect=https://external.test",
    "/api/shop/images/../other",
    "/api/shop/images/valid/extra",
    "/other",
    "relative.svg",
    "data:image/svg+xml,test",
  ];
  await render(page, [
    {
      label: "Results",
      inferred: false,
      products: [
        {
          id: "valid",
          description: "Valid image",
          imageUrl: "/api/shop/images/valid",
        },
        {
          id: "broken",
          description: "Broken image",
          imageUrl: "/api/shop/images/missing",
        },
        ...invalid.map((imageUrl, index) => ({
          id: `invalid-${index}`,
          description: `Invalid image ${index}`,
          imageUrl,
        })),
      ],
    },
  ]);

  await expect(page.getByText("Image unavailable")).toHaveCount(
    invalid.length + 1,
  );
  await expect(page.locator("img")).toHaveCount(1);
  await expect(page.locator("img")).toHaveAttribute("alt", "Valid image");
  expect(requests).toContain("https://shop.test/api/shop/images/valid");
  expect(requests).toContain("https://shop.test/api/shop/images/missing");
  expect(requests.every((url) => url.startsWith("https://shop.test/"))).toBe(
    true,
  );
});

test("replaces old results and shows a clear empty state", async ({ page }) => {
  await render(page, [
    {
      label: "Previous",
      inferred: false,
      products: [{ id: "1", description: "Previous product" }],
    },
  ]);
  await render(page, []);
  await expect(page.getByText("No products found.")).toHaveCount(1);
  await expect(page.getByText("Previous product")).toHaveCount(0);
});

test("shows only valid catalog INR prices without dropping products", async ({
  page,
}) => {
  const prices: unknown[] = [
    { amount: 0, currency: "INR" },
    { amount: 1234, currency: "INR" },
    { amount: 2_147_483_647, currency: "INR" },
    undefined,
    null,
    { amount: -1, currency: "INR" },
    { amount: 1.5, currency: "INR" },
    { amount: 2_147_483_648, currency: "INR" },
    { amount: Number.NaN, currency: "INR" },
    { amount: Infinity, currency: "INR" },
    { amount: "12", currency: "INR" },
    { amount: 12, currency: "USD" },
    { amount: 12 },
    "<b>free</b>",
  ];
  await render(page, [
    {
      label: "Mixed prices",
      inferred: false,
      products: prices.map((price, index) => ({
        id: `${index}`,
        description: `Product ${index}`,
        price: price as ShopGroup["products"][number]["price"],
      })),
    },
  ]);
  const cards = page.locator(".shop-results__card");
  await expect(cards).toHaveCount(prices.length);
  const expected = [
    ["Catalog price: ₹0", "Catalog price: 0 Indian rupees"],
    ["Catalog price: ₹1,234", "Catalog price: 1,234 Indian rupees"],
    [
      "Catalog price: ₹2,14,74,83,647",
      "Catalog price: 2,14,74,83,647 Indian rupees",
    ],
  ];
  for (const [index, [text, label]] of expected.entries()) {
    const price = cards.nth(index).locator(".shop-results__price");
    await expect(price.locator(".shop-results__price-visible")).toHaveText(
      text!,
    );
    await expect(price.locator(".shop-results__price-visible")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await expect(price.locator(".shop-results__price-accessible")).toHaveText(
      label!,
    );
  }
  await expect(page.locator(".shop-results__price")).toHaveCount(3);
  await expect(page.locator("b")).toHaveCount(0);
});

test("allows keyboard scrolling of overflowing product rows", async ({
  page,
}) => {
  await render(page, [
    {
      label: "Results",
      inferred: false,
      products: Array.from({ length: 8 }, (_, index) => ({
        id: String(index),
        description: `Product ${index}`,
      })),
    },
  ]);
  const row = page.getByRole("region", { name: "Results products" });
  await expect(row).toHaveAttribute("tabindex", "0");
  await row.focus();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => row.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
});
