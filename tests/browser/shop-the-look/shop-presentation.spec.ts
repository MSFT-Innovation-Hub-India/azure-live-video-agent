import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import type {
  ShopGroup,
  ShopPresentation,
} from "../../../src/scenarios/shop-the-look/presentation.ts";

declare global {
  interface Window {
    renderShopResults: (container: HTMLElement, groups: ShopGroup[]) => void;
    shopPresentation: ShopPresentation;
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
    content: `${source}
      window.renderShopResults = renderShopResults;
      window.shopPresentation = createShopPresentation(
        document.querySelector("main"), document.createElement("video"), async () => {}
      );`,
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

async function event(page: Page, detail: unknown): Promise<void> {
  await page.evaluate(
    (value) => window.shopPresentation.handleEvent(value),
    detail,
  );
}

function activity(
  requestId: string,
  operationId: string,
  stage: string,
  status: string,
) {
  return { kind: "activity", requestId, operationId, stage, status };
}

test("narrates observed text and image search operations without inventing image work", async ({
  page,
}) => {
  const indicator = page.locator(".shop-activity");
  await expect(indicator).toBeEmpty();
  await expect(indicator).toHaveAttribute("role", "status");
  await expect(indicator).toHaveAttribute("aria-atomic", "true");
  expect(
    await indicator.evaluate(
      (element) => element.getBoundingClientRect().height,
    ),
  ).toBe(0);
  await event(page, { kind: "searching", requestId: "text", recipient: "Me" });
  await event(page, activity("text", "v", "visual_text_embedding", "started"));
  await event(page, activity("text", "t", "text_embedding", "started"));
  await expect(indicator).toContainText(
    "Visual-text embedding: 1 in progress.",
  );
  await expect(indicator).toContainText("Text embedding: 1 in progress.");
  await expect(indicator).not.toContainText("Image embedding");
  await event(
    page,
    activity("text", "v", "visual_text_embedding", "completed"),
  );
  await event(page, activity("text", "t", "text_embedding", "completed"));
  await event(page, activity("text", "s", "catalog_search", "started"));
  await event(page, activity("text", "s", "catalog_search", "completed"));
  await expect(indicator).toContainText("Hybrid catalog search: 1 completed.");
  await event(page, {
    kind: "results",
    requestId: "text",
    recipient: "Me",
    phase: "primary",
    groups: [],
  });
  await event(page, activity("text", "companion", "catalog_search", "started"));
  await expect(indicator).toContainText(
    "Hybrid catalog search: 1 in progress, 1 completed.",
  );
  await event(
    page,
    activity("text", "companion", "catalog_search", "completed"),
  );
  await event(page, { kind: "complete", requestId: "text", recipient: "Me" });
  await expect(indicator).toContainText("Text embedding: 1 completed.");

  await event(page, { kind: "searching", requestId: "image", recipient: "Me" });
  await expect(indicator).toBeEmpty();
  await event(page, activity("text", "late", "image_embedding", "started"));
  await expect(indicator).toBeEmpty();
  await event(page, activity("image", "i", "image_embedding", "started"));
  await event(page, activity("image", "v", "visual_text_embedding", "started"));
  await expect(indicator).toContainText(
    "Image embedding (whole frame): 1 in progress.",
  );
  await expect(indicator).toContainText(
    "Visual-text embedding: 1 in progress.",
  );
  await event(page, activity("image", "i", "image_embedding", "completed"));
  await expect(indicator).toContainText(
    "Image embedding (whole frame): 1 completed.",
  );
});

test("tracks concurrent repeated operations, rejecting stale, duplicate and malformed events", async ({
  page,
}) => {
  const indicator = page.locator(".shop-activity");
  await event(page, { kind: "searching", requestId: "r", recipient: "Me" });
  await event(page, activity("r", "missing", "catalog_search", "completed"));
  await event(page, activity("old", "x", "image_embedding", "started"));
  await event(page, activity("r", "", "image_embedding", "started"));
  await event(page, activity("r", "x", "unknown", "started"));
  await event(page, activity("r", "x", "image_embedding", "waiting"));
  await event(page, {
    kind: "activity",
    requestId: "r",
    stage: "image_embedding",
    status: "started",
  });
  await expect(indicator).toBeEmpty();
  await event(page, activity("r", "one", "catalog_search", "started"));
  await event(page, activity("r", "one", "catalog_search", "started"));
  await event(page, activity("r", "one", "text_embedding", "completed"));
  await event(page, activity("r", "two", "catalog_search", "started"));
  await expect(indicator).toContainText(
    "Hybrid catalog search: 2 in progress.",
  );
  await event(page, activity("r", "one", "catalog_search", "completed"));
  await event(page, activity("r", "one", "catalog_search", "failed"));
  await expect(indicator).toContainText(
    "Hybrid catalog search: 1 in progress, 1 completed.",
  );
  await event(page, activity("r", "two", "catalog_search", "failed"));
  await event(page, activity("r", "three", "catalog_search", "started"));
  await expect(indicator).toContainText(
    "Hybrid catalog search: 1 in progress, 1 completed, 1 failed.",
  );
  await event(page, { kind: "complete", requestId: "r", recipient: "Me" });
  await expect(indicator).toContainText(
    "1 completed, 1 failed, 1 outcome not reported",
  );
  const previous = await indicator.textContent();
  await event(page, activity("r", "three", "catalog_search", "completed"));
  await event(page, activity("r", "late", "image_embedding", "started"));
  expect(await indicator.textContent()).toBe(previous);
});

test("bounds activity tracking and discloses omitted operations", async ({
  page,
}) => {
  await event(page, { kind: "searching", requestId: "r", recipient: "Me" });
  await page.evaluate(() => {
    for (let index = 0; index < 65; index++)
      window.shopPresentation.handleEvent({
        kind: "activity",
        requestId: "r",
        operationId: `operation-${index}`,
        stage: "catalog_search",
        status: "started",
      });
  });
  const indicator = page.locator(".shop-activity");
  await expect(indicator).toContainText(
    "Hybrid catalog search: 64 in progress.",
  );
  await expect(indicator).toContainText(
    "Additional activity could not be displayed.",
  );
  await event(page, { kind: "searching", requestId: "next", recipient: "Me" });
  await expect(indicator).toBeEmpty();
});

test("keeps activity through clear results and errors, and resets without moving focus or scroll", async ({
  page,
}) => {
  await event(page, { kind: "searching", requestId: "r", recipient: "Me" });
  await event(page, {
    kind: "results",
    requestId: "r",
    recipient: "Me",
    phase: "primary",
    groups: [
      {
        label: "Hats",
        inferred: false,
        products: [{ id: "1", description: "Hat" }],
      },
    ],
  });
  await event(
    page,
    activity("r", "private-identifier", "text_embedding", "started"),
  );
  const clear = page.getByRole("button", { name: "Clear results" });
  await clear.click();
  const indicator = page.locator(".shop-activity");
  await expect(indicator).toContainText("Text embedding: 1 in progress.");
  const focus = page.locator(".shop-shortlist > summary");
  await focus.focus();
  await page.locator("main").evaluate((element) => {
    element.style.minHeight = "2000px";
  });
  await page.evaluate(() => window.scrollTo(0, 100));
  const top = await page.evaluate(() => window.scrollY);
  await event(
    page,
    activity("r", "private-identifier", "text_embedding", "failed"),
  );
  await expect(indicator).toContainText("Text embedding: 1 failed.");
  await expect(indicator).not.toContainText("private-identifier");
  await expect(focus).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(top);
  await event(page, {
    kind: "error",
    requestId: "r",
    message: "Search unavailable.",
  });
  await event(page, { kind: "complete", requestId: "r", recipient: "Me" });
  await expect(indicator).toContainText("Text embedding: 1 failed.");
  await expect(page.locator(".shop-status")).toContainText(
    "Search unavailable.",
  );
  await page.evaluate(() => window.shopPresentation.reset());
  await expect(indicator).toBeEmpty();
  await event(page, activity("r", "late", "image_embedding", "started"));
  await expect(indicator).toBeEmpty();
});
