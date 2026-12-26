import { expect, test, type Page } from "@playwright/test";
import { validateJpeg } from "../../../src/server/jpeg.ts";

const mockSession = `
export async function api() {
  return {
    model: "test-live", voice: "test",
    scenarios: [
      { id: "live-questions", title: "Live questions", description: "Ask questions.", suggestions: ["Ask a question"] },
      { id: "shop-the-look", title: "Shop the look", description: "Find catalog suggestions.", suggestions: ["Find a jacket"] }
    ]
  };
}
export class LiveSession {
  constructor(config, audio, callbacks) {
    this.callbacks = callbacks;
    this.calls = [];
    window.captureCalls = this.calls;
    window.addEventListener("test-shop-event", (event) => callbacks.scenarioEvent(event.detail));
    window.addEventListener("test-caption", (event) => callbacks.event(event.detail));
  }
  async start() { this.callbacks.state("active", "Connected."); }
  async stop() {
    this.callbacks.state("closing", "Closing.");
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.callbacks.preview(null);
    this.callbacks.state("closed", "Closed.");
  }
  async toggleCamera() {
    if (this.stream) {
      this.stream.getTracks().forEach(track => track.stop());
      this.stream = null;
    } else {
      this.stream = await navigator.mediaDevices.getUserMedia({video: true});
    }
    this.callbacks.preview(this.stream);
  }
  toggleMute() { this.callbacks.muted(true); }
  async provideCapture(requestId, image) {
    this.calls.push({requestId, type: image?.type ?? null, size: image?.size ?? 0});
    if (image) window.captureBytes = Array.from(new Uint8Array(await image.arrayBuffer()));
  }
  unload() { this.stream?.getTracks().forEach(track => track.stop()); }
}
`;

async function emit(page: Page, event: unknown): Promise<void> {
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("test-shop-event", { detail }));
  }, event);
}

async function startShop(page: Page): Promise<void> {
  await page
    .getByRole("button", { name: "Shop the look", exact: true })
    .click();
  await page.getByRole("button", { name: /Start conversation/ }).click();
}

async function shareCamera(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Share camera", exact: true }).click();
  await expect
    .poll(() =>
      page
        .locator("#preview")
        .evaluate((video: HTMLVideoElement) => video.readyState),
    )
    .toBeGreaterThanOrEqual(2);
}

async function calls(page: Page): Promise<unknown> {
  return page.evaluate(() => Reflect.get(window, "captureCalls"));
}

test("browses current catalog types on demand before starting a conversation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  let requests = 0;
  await page.route("**/api/shop/catalog-articles", (route) => {
    requests++;
    return route.fulfill({
      json: {
        articleTypes:
          requests === 1
            ? [
                { name: "Shoes", count: 25 },
                { name: "Tshirts", count: 70 },
                { name: "Socks", count: 12 },
                ...Array.from({ length: 132 }, (_, index) => ({
                  name: `Example type ${index}`,
                  count: 1,
                })),
              ]
            : [{ name: "Hats", count: 31 }],
      },
    });
  });
  await page
    .getByRole("button", { name: "Shop the look", exact: true })
    .click();
  const trigger = page.getByRole("button", { name: "Browse catalog" });
  const panel = page.getByRole("region", {
    name: "Browse catalog product types",
  });
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  expect(requests).toBe(0);
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toBeVisible();
  await expect(panel.locator("tbody tr")).toHaveCount(135);
  await expect(panel.locator("tbody tr").first()).toContainText("Tshirts");
  await expect(panel.getByRole("status")).toHaveText(
    "Showing 135 of 135 product types.",
  );
  expect(
    await panel.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  await expect(panel).toContainText("not live stock or availability");
  const filter = panel.getByRole("searchbox", { name: "Find a product type" });
  await expect(filter).toBeFocused();
  await filter.fill("Example type 131");
  await expect(panel.locator("tbody tr")).toHaveCount(1);
  await filter.fill("shoe");
  await expect(panel.locator("tbody tr")).toHaveCount(1);
  await expect(panel.locator("tbody tr")).toContainText("Shoes");
  await filter.fill("unknown");
  await expect(panel.getByRole("status")).toHaveText(
    "No matching product types.",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(panel.locator("tbody tr")).toHaveCount(1);
  await expect(panel.locator("tbody tr")).toContainText("Hats");
  expect(requests).toBe(2);
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(panel).toBeHidden();
  await trigger.click();
  await expect(panel.locator("tbody tr")).toContainText("Hats");
  expect(requests).toBe(3);
});

test("reports catalog failures and rejects invalid facet data without a fallback list", async ({
  page,
}) => {
  let requests = 0;
  await page.route("**/api/shop/catalog-articles", (route) => {
    requests++;
    if (requests === 1)
      return route.fulfill({ status: 503, json: { error: "private details" } });
    if (requests === 2)
      return route.fulfill({
        json: { articleTypes: [{ name: "Hat", count: -1 }] },
      });
    return route.fulfill({
      json: { articleTypes: [{ name: "<b>Hats</b>", count: 3 }] },
    });
  });
  await page
    .getByRole("button", { name: "Shop the look", exact: true })
    .click();
  await page.getByRole("button", { name: "Browse catalog" }).click();
  const panel = page.getByRole("region", {
    name: "Browse catalog product types",
  });
  await expect(panel.getByRole("status")).toHaveText(
    "Catalog product types are unavailable. Try again.",
  );
  await expect(panel).not.toContainText("private details");
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel.getByRole("status")).toHaveText(
    "Catalog product types are unavailable. Try again.",
  );
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel.locator("tbody tr")).toContainText("<b>Hats</b>");
  await expect(panel.locator("tbody b")).toHaveCount(0);
});

test("closing the catalog ignores an older pending response", async ({
  page,
}) => {
  let requests = 0;
  let release: (() => void) | undefined;
  await page.route("**/api/shop/catalog-articles", async (route) => {
    requests++;
    if (requests === 1) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await route
        .fulfill({ json: { articleTypes: [{ name: "Stale", count: 1 }] } })
        .catch(() => undefined);
      return;
    }
    await route.fulfill({
      json: { articleTypes: [{ name: "Fresh", count: 2 }] },
    });
  });
  await page
    .getByRole("button", { name: "Shop the look", exact: true })
    .click();
  const trigger = page.getByRole("button", { name: "Browse catalog" });
  await trigger.click();
  await expect.poll(() => !!release).toBe(true);
  await page.getByRole("button", { name: "Close catalog browser" }).click();
  release?.();
  await trigger.click();
  const panel = page.getByRole("region", {
    name: "Browse catalog product types",
  });
  await expect(panel.locator("tbody tr")).toContainText("Fresh");
  await expect(panel).not.toContainText("Stale");
});

test("shortlists products across searches without treating them as a cart", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await startShop(page);
  const search = (requestId: string, recipient: string) =>
    emit(page, { kind: "searching", requestId, recipient });
  const group = (
    requestId: string,
    recipient: string,
    label: string,
    products: unknown[],
  ) =>
    emit(page, {
      kind: "results",
      requestId,
      recipient,
      phase: "primary",
      groups: [{ label, inferred: false, products }],
    });
  const shirt = {
    id: "shirt",
    description: "Blue shirt",
    price: { amount: 1500, currency: "INR" },
  };
  await search("first", "self");
  await group("first", "self", "Shirts", [shirt]);
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/"))
      apiRequests.push(request.method());
  });
  const storageBefore = await page.evaluate(() => ({
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
  }));
  const shirtButton = page.getByRole("button", { name: "Select Blue shirt" });
  await shirtButton.focus();
  await page.keyboard.press("Enter");
  await expect(shirtButton).toHaveAttribute("aria-pressed", "true");
  await expect(shirtButton).toBeFocused();
  const shortlist = page.locator(".shop-shortlist");
  await expect(shortlist.locator("summary")).toHaveText("Shortlist (1)");
  await expect(shortlist).toContainText("This is not a cart or order.");
  await expect(shortlist).toContainText("Catalog price: ₹1,500");
  expect(apiRequests).toEqual([]);
  expect(
    await page.evaluate(() => ({
      local: JSON.stringify(localStorage),
      session: JSON.stringify(sessionStorage),
    })),
  ).toEqual(storageBefore);

  await group("first", "self", "Tops", [shirt]);
  await expect(shortlist.locator(".shop-results__card")).toHaveCount(1);
  await expect(shirtButton.first()).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Select Blue shirt" }),
  ).toHaveCount(2);
  for (const button of await page
    .getByRole("button", { name: "Select Blue shirt" })
    .all())
    await expect(button).toHaveAttribute("aria-pressed", "true");
  await shortlist
    .getByRole("button", { name: "Remove Blue shirt from shortlist" })
    .click();
  for (const button of await page
    .getByRole("button", { name: "Select Blue shirt" })
    .all())
    await expect(button).toHaveAttribute("aria-pressed", "false");
  const topButton = page
    .locator('.shop-results__group[aria-label="Tops"]')
    .getByRole("button", { name: "Select Blue shirt" });
  await topButton.click();
  await group("first", "self", "Footwear", [
    { id: "shoe", description: "Brown shoe" },
  ]);
  await expect(topButton).toBeFocused();
  await expect(shortlist.locator("summary")).toHaveText("Shortlist (1)");
  await emit(page, {
    kind: "results",
    requestId: "first",
    recipient: "self",
    phase: "secondary",
    groups: [
      {
        label: "Accessories",
        inferred: false,
        products: [{ id: "belt", description: "Brown belt" }],
      },
    ],
  });
  await page.getByRole("button", { name: "Select Brown belt" }).click();
  await expect(shortlist.locator("summary")).toHaveText("Shortlist (2)");

  await search("second", "friend");
  await group("second", "friend", "Trousers", [
    { id: "trousers", description: "Black trousers" },
  ]);
  await page.getByRole("button", { name: "Select Brown shoe" }).click();
  await expect(shortlist.locator("summary")).toHaveText("Shortlist (3)");
  await shortlist
    .getByRole("button", { name: "Remove Brown belt from shortlist" })
    .click();
  await shortlist
    .getByRole("button", { name: "Remove Brown shoe from shortlist" })
    .click();
  await page.getByRole("button", { name: "Select Black trousers" }).click();
  await expect(shortlist.locator("summary")).toHaveText("Shortlist (2)");
  await expect(shortlist).toContainText("Blue shirt");
  await expect(shortlist).toContainText("Black trousers");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Clear results" }).click();
  await expect(shortlist.locator("summary")).toHaveText("Shortlist (2)");
  await expect(page.locator(".shop-history .shop-results__card")).toHaveCount(
    0,
  );
  await group("second", "friend", "Trousers", [
    { id: "trousers", description: "Black trousers" },
  ]);
  await expect(
    page.getByRole("button", { name: "Select Black trousers" }),
  ).toHaveAttribute("aria-pressed", "true");

  await shortlist
    .getByRole("button", { name: "Remove Blue shirt from shortlist" })
    .click();
  await expect(shortlist.locator("summary")).toHaveText("Shortlist (1)");
  await expect(shortlist.locator("summary")).toBeFocused();
  await expect(shortlist).not.toContainText("Blue shirt");
  await shortlist.getByRole("button", { name: "Clear shortlist" }).click();
  await expect(shortlist.locator("summary")).toHaveText("Shortlist (0)");
  await expect(shortlist).toContainText("No products selected.");
  await expect(shortlist.locator("summary")).toBeFocused();
});

test("synchronizes selection across duplicate cards and clears it on session end", async ({
  page,
}) => {
  await startShop(page);
  const result = {
    kind: "results",
    groups: [
      {
        label: "Accessories",
        inferred: false,
        products: [
          { id: "one", description: "Hat" },
          { id: "two", description: "Scarf" },
        ],
      },
    ],
  };
  await emit(page, result);
  const hat = page.getByRole("button", { name: "Select Hat" });
  await hat.click();
  await expect(hat).toHaveAttribute("aria-pressed", "true");
  await emit(page, result);
  await expect(hat).toBeFocused();
  await expect(hat).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Remove Hat from shortlist" }).click();
  await expect(hat).toHaveAttribute("aria-pressed", "false");
  await hat.click();
  await page.getByRole("button", { name: "Select Scarf" }).click();
  await page.getByRole("button", { name: "Clear shortlist" }).click();
  await expect(hat).toHaveAttribute("aria-pressed", "false");
  await expect(
    page.getByRole("button", { name: "Select Scarf" }),
  ).toHaveAttribute("aria-pressed", "false");
  await hat.click();
  await page.getByRole("button", { name: "End", exact: true }).click();
  await expect(page.locator(".shop-shortlist summary")).toHaveText(
    "Shortlist (0)",
  );
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.locator(".shop-shortlist summary")).toHaveText(
    "Shortlist (0)",
  );
  await emit(page, result);
  await page.getByRole("button", { name: "Select Hat" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /Back to experiences/ }).click();
  await page
    .getByRole("button", { name: "Live questions", exact: true })
    .click();
  await expect(page.locator(".shop-shortlist")).toHaveCount(0);
  await page.getByRole("button", { name: /Back to experiences/ }).click();
  await page
    .getByRole("button", { name: "Shop the look", exact: true })
    .click();
  await emit(page, result);
  await expect(page.locator(".shop-shortlist summary")).toHaveText(
    "Shortlist (0)",
  );
});

test("keeps progressive categories navigable and earlier searches in keyboard-accessible history", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await startShop(page);
  const search = (requestId: string) =>
    emit(page, { kind: "searching", requestId, recipient: "self" });
  const group = (requestId: string, label: string) =>
    emit(page, {
      kind: "results",
      requestId,
      recipient: "self",
      phase: "primary",
      groups: [
        {
          label,
          inferred: false,
          products: [{ id: label, description: `${label} item` }],
        },
      ],
    });

  await search("one");
  await group("one", "Shirts");
  await group("one", "Shoes");
  const navigation = page.getByRole("navigation", {
    name: "Requested categories",
  });
  await expect(navigation.getByRole("button")).toHaveText(["Shirts", "Shoes"]);
  await navigation.getByRole("button", { name: "Shoes" }).focus();
  await group("one", "Hats");
  await expect(navigation.getByRole("button", { name: "Shoes" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Shoes" })).toBeFocused();
  await group("one", "Belt");
  await expect(page.getByRole("heading", { name: "Shoes" })).toBeFocused();
  await expect(page.getByText("Shirts item")).toBeVisible();
  await expect(page.getByText("Hats item")).toBeVisible();
  await expect(page.getByText("Belt item")).toBeVisible();

  await page.getByRole("button", { name: "Mute mic" }).focus();
  await search("two");
  await group("two", "Trousers");
  const archive = page.locator(".shop-history__archive");
  await expect(archive).not.toHaveAttribute("open");
  await expect(page.getByText("Shirts item")).toBeHidden();
  await expect(page.getByText("Trousers item")).toBeVisible();
  await archive.locator(":scope > summary").focus();
  await page.keyboard.press("Enter");
  const first = archive.locator(".shop-history__item").first();
  await first.locator(":scope > summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Shirts item")).toBeVisible();
  await expect(page.getByText("Shoes item")).toBeVisible();
  await expect(page.getByText("Hats item")).toBeVisible();
  await expect(page.getByText("Belt item")).toBeVisible();

  await page.getByRole("button", { name: "Mute mic" }).focus();
  await search("three");
  await group("three", "Bags");
  await expect(archive.locator(":scope > summary")).toHaveText(
    "Previous searches (2)",
  );
  await expect(page.getByText("Bags item")).toBeVisible();
  await expect(page.getByText("Shirts item")).toBeVisible();
  await archive
    .locator(".shop-history__item")
    .first()
    .locator("summary")
    .click();
  await expect(page.getByText("Trousers item")).toBeVisible();
  await page.getByRole("button", { name: "Clear results" }).click();
  await expect(archive).not.toBeAttached();
  await expect(page.locator(".shop-results__card")).toHaveCount(0);
});

for (const width of [1280, 320]) {
  test(`balances shopping layout and retains camera opt-in at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await startShop(page);
    await expect(
      page.getByRole("button", { name: "Share camera" }),
    ).toBeVisible();
    await expect(page.locator("#preview")).toBeHidden();
    const sizes = await page.evaluate(() => {
      const workspace = document.querySelector(".shop-page .workspace")!;
      const content = document.querySelector(".shop-page .scenario-content")!;
      return {
        workspace: workspace.getBoundingClientRect().width,
        content: content.getBoundingClientRect().width,
        document: document.documentElement.scrollWidth,
        viewport: document.documentElement.clientWidth,
      };
    });
    expect(sizes.document).toBeLessThanOrEqual(sizes.viewport);
    if (width > 1000) expect(sizes.content).toBeGreaterThan(sizes.workspace);
  });
}

test.beforeEach(async ({ page }) => {
  await page.route("**/live-session.ts*", (route) =>
    route.fulfill({ contentType: "text/javascript", body: mockSession }),
  );
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Shop the look", exact: true }),
  ).toBeVisible();
});

for (const width of [1280, 390]) {
  test(`keeps multiple result categories accessible at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await startShop(page);
    await emit(page, {
      kind: "searching",
      requestId: "overflow",
      recipient: "self",
    });
    const addCategory = (index: number) =>
      emit(page, {
        kind: "results",
        requestId: "overflow",
        recipient: "self",
        phase: "primary",
        groups: [
          {
            label: `Category ${index}`,
            inferred: false,
            products: [{ id: `${index}`, description: `Item ${index}` }],
          },
        ],
      });
    for (let index = 0; index < 6; index++) await addCategory(index);

    const workspace = page.getByRole("region", {
      name: "Shop the Look",
      exact: true,
    });
    await expect(workspace).toHaveAttribute("tabindex", "0");
    const dimensions = await workspace.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      overflowY: getComputedStyle(element).overflowY,
      viewportHeight: window.innerHeight,
    }));
    if (width > 1000) {
      expect(dimensions.height).toBeLessThan(dimensions.viewportHeight);
      expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.clientHeight);
      expect(dimensions.overflowY).toBe("auto");
      await workspace.focus();
      await page.keyboard.press("End");
      await expect
        .poll(() =>
          workspace.evaluate(
            (element) =>
              element.scrollHeight - element.clientHeight - element.scrollTop,
          ),
        )
        .toBeLessThanOrEqual(1);
      const lastCardVisible = await page
        .getByText("Item 5")
        .evaluate((card) => {
          const bounds = card.getBoundingClientRect();
          const frame = card
            .closest(".scenario-content")!
            .getBoundingClientRect();
          return bounds.top >= frame.top && bounds.bottom <= frame.bottom;
        });
      expect(lastCardVisible).toBe(true);
      const position = await workspace.evaluate((element) => element.scrollTop);
      await addCategory(6);
      await expect(workspace).toBeFocused();
      expect(
        Math.abs(
          (await workspace.evaluate((element) => element.scrollTop)) - position,
        ),
      ).toBeLessThan(100);
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("button", { name: "Browse catalog" }),
      ).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.locator(".shop-shortlist summary")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("button", { name: "Clear results" }),
      ).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      const focusOutside = await workspace.evaluate(
        (element) => !element.contains(document.activeElement),
      );
      expect(focusOutside).toBe(true);
    } else {
      expect(dimensions.overflowY).toBe("visible");
      expect(dimensions.height).toBeGreaterThan(dimensions.viewportHeight);
      expect(dimensions.scrollHeight).toBe(dimensions.clientHeight);
      await page.getByText("Item 5").scrollIntoViewIfNeeded();
      await expect(page.getByText("Item 5")).toBeInViewport();
      expect(await workspace.evaluate((element) => element.scrollTop)).toBe(0);
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(0);
    }
    await expect(workspace.locator(".shop-results__group")).toHaveCount(
      width > 1000 ? 7 : 6,
    );
    await expect(page.locator("#preview")).toBeHidden();
  });
}

for (const width of [1280, 390]) {
  test(`keeps product rails within the shopping frame at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await startShop(page);
    await emit(page, {
      kind: "searching",
      requestId: "layout",
      recipient: "self",
    });
    for (const [phase, label] of [
      ["primary", "Shirts"],
      ["secondary", "Trousers"],
    ]) {
      await emit(page, {
        kind: "results",
        requestId: "layout",
        recipient: "self",
        phase,
        groups: [
          {
            label,
            inferred: false,
            products: Array.from({ length: 8 }, (_, index) => ({
              id: `${phase}-${index}`,
              description: `Product ${index} with a long description`,
              price: { amount: 2_147_483_647, currency: "INR" },
            })),
          },
        ],
      });
    }

    for (const label of ["Shirts", "Trousers"]) {
      const row = page.getByRole("region", { name: `${label} products` });
      const dimensions = await row.evaluate((element) => {
        const request = element.closest(".shop-request");
        if (!request) throw new Error("Missing shopping frame.");
        const bounds = element.getBoundingClientRect();
        const frame = request.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          frameLeft: frame.left,
          frameRight: frame.right,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: document.documentElement.clientWidth,
        };
      });
      expect(dimensions.left).toBeGreaterThanOrEqual(dimensions.frameLeft);
      expect(dimensions.right).toBeLessThanOrEqual(dimensions.frameRight);
      expect(dimensions.documentWidth).toBeLessThanOrEqual(
        dimensions.viewportWidth,
      );
      expect(dimensions.scrollWidth).toBeGreaterThan(dimensions.clientWidth);
      await row.focus();
      await page.keyboard.press("ArrowRight");
      await expect
        .poll(() => row.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(0);
      await row.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      const lastCard = row.locator(".shop-results__card").last();
      const lastBounds = await lastCard.evaluate((card) => {
        const rail = card.closest(".shop-results__row");
        if (!rail) throw new Error("Missing product rail.");
        return {
          cardRight: card.getBoundingClientRect().right,
          railRight: rail.getBoundingClientRect().right,
        };
      });
      expect(lastBounds.cardRight).toBeLessThanOrEqual(
        lastBounds.railRight + 1,
      );
    }
  });
}

test("renders mixed catalog prices from correlated results and ignores stale prices", async ({
  page,
}) => {
  await startShop(page);
  const emitResults = (requestId: string, products: unknown[]) =>
    emit(page, {
      kind: "results",
      requestId,
      recipient: "self",
      phase: "primary",
      groups: [{ label: "Tops", inferred: false, products }],
    });
  await emit(page, {
    kind: "searching",
    requestId: "priced",
    recipient: "self",
  });
  await emitResults("priced", [
    {
      id: "one",
      description: "Priced top",
      price: { amount: 4000, currency: "INR" },
    },
    {
      id: "zero",
      description: "Zero top",
      price: { amount: 0, currency: "INR" },
    },
    { id: "missing", description: "Unpriced top" },
    {
      id: "invalid",
      description: "Invalid price top",
      price: { amount: -1, currency: "INR" },
    },
  ]);
  const cards = page.locator(".shop-results__card");
  await expect(cards).toHaveCount(4);
  await expect(cards.nth(0).locator(".shop-results__price-visible")).toHaveText(
    "Catalog price: ₹4,000",
  );
  await expect(cards.nth(1).locator(".shop-results__price-visible")).toHaveText(
    "Catalog price: ₹0",
  );
  await expect(cards.nth(2).locator(".shop-results__price")).toHaveCount(0);
  await expect(cards.nth(3).locator(".shop-results__price")).toHaveCount(0);
  await expect(page.locator(".shop-status")).toHaveText(
    "Primary matches found. Search is still running.",
  );

  await emitResults("priced", [
    {
      id: "one",
      description: "Priced top",
      price: { amount: "999", currency: "INR" },
    },
  ]);
  await expect(cards.nth(0).locator(".shop-results__price")).toHaveCount(0);
  await expect(cards).toHaveCount(4);
  await emit(page, {
    kind: "complete",
    requestId: "priced",
    recipient: "self",
  });
  await expect(page.locator(".shop-status")).toHaveText(
    "Catalog suggestions ready.",
  );

  await emit(page, { kind: "searching", requestId: "next", recipient: "self" });
  await emitResults("priced", [
    {
      id: "late",
      description: "Stale top",
      price: { amount: 1, currency: "INR" },
    },
  ]);
  await expect(page.getByText("Stale top")).toHaveCount(0);
  await emitResults("next", [
    {
      id: "large",
      description: "Large price top",
      price: { amount: 2_147_483_647, currency: "INR" },
    },
  ]);
  await emit(page, { kind: "complete", requestId: "next", recipient: "self" });
  await expect(page.locator(".shop-status")).toHaveText(
    "Catalog suggestions ready.",
  );
  await expect(page.locator(".shop-request--previous")).toContainText(
    "Zero top",
  );
  await expect(page.getByText("Catalog price: ₹2,14,74,83,647")).toBeVisible();
});

test("keeps the focused rail and scroll position when a price updates", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await startShop(page);
  const products = Array.from({ length: 8 }, (_, index) => ({
    id: `${index}`,
    description: `Top ${index}`,
    price: { amount: 1000, currency: "INR" },
  }));
  await emit(page, {
    kind: "results",
    groups: [{ label: "Tops", inferred: false, products }],
  });
  const row = page.getByRole("region", { name: "Tops products" });
  await row.focus();
  await row.evaluate((element) => {
    element.scrollLeft = 300;
  });
  const position = await row.evaluate((element) => element.scrollLeft);
  expect(position).toBeGreaterThan(0);
  await emit(page, {
    kind: "results",
    groups: [
      {
        label: "Tops",
        inferred: false,
        products: [
          {
            id: "0",
            description: "Top 0",
            price: { amount: 2000, currency: "INR" },
          },
        ],
      },
    ],
  });
  await expect(row).toBeFocused();
  expect(await row.evaluate((element) => element.scrollLeft)).toBe(position);
  await expect(row.locator(".shop-results__price-visible").first()).toHaveText(
    "Catalog price: ₹2,000",
  );
});

test("mounts only for shopping and shows grounded, loading, empty and error states", async ({
  page,
}) => {
  await startShop(page);
  await expect(
    page.getByRole("region", { name: "Shop the Look", exact: true }),
  ).toBeVisible();
  await emit(page, { kind: "searching" });
  await expect(page.locator(".shop-status")).toHaveText(
    "Searching the catalog…",
  );
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "Mute mic", exact: true }),
  ).toBeEnabled();
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("test-caption", {
        detail: {
          type: "session.output_transcript.delta",
          event_id: "shop-caption",
          delta: "Checking catalog suggestions.",
          start_ms: 100,
          end_ms: 200,
        },
      }),
    );
  });
  await expect(page.locator(".caption.assistant")).toContainText(
    "Checking catalog suggestions.",
  );
  await emit(page, {
    kind: "results",
    groups: [
      {
        label: "Jackets",
        inferred: false,
        products: [{ id: "jacket", description: "<b>Blue jacket</b>" }],
      },
      { label: "Hats", inferred: true, products: [] },
    ],
  });
  await expect(page.locator(".shop-results__description")).toHaveText(
    "<b>Blue jacket</b>",
  );
  await expect(page.locator("#scenario-content b")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Hats (inferred)" }),
  ).toBeVisible();
  await emit(page, { kind: "results", groups: [] });
  await expect(page.locator(".shop-status")).toHaveText(
    "No products found. Earlier results remain visible.",
  );
  await emit(page, {
    kind: "results",
    groups: Array.from({ length: 20 }, (_, index) => ({
      label: `Category ${index}`,
      inferred: false,
      products: [{ id: `${index}`, description: `Product ${index}` }],
    })),
  });
  await expect(page.locator(".shop-results__group")).toHaveCount(22);
  await emit(page, {
    kind: "error",
    message: "<img src=x> Catalog unavailable.",
  });
  await expect(page.locator(".shop-status")).toHaveText(
    "<img src=x> Catalog unavailable. Earlier results remain visible.",
  );
  await expect(page.locator("#scenario-content img")).toHaveCount(0);
  await expect(page.getByText("<b>Blue jacket</b>")).toBeVisible();
  await emit(page, { kind: "results", groups: [{ products: "invalid" }] });
  await expect(page.locator(".shop-status")).toHaveText(
    "Catalog results could not be displayed. Earlier results remain visible.",
  );
});

test("keeps and merges category results across searches until cleared", async ({
  page,
}) => {
  await page.route("**/api/shop/images/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
  await startShop(page);
  const clear = page.getByRole("button", { name: "Clear results" });
  await expect(clear).toBeDisabled();
  await emit(page, {
    kind: "results",
    groups: [
      {
        label: "Sunglasses",
        inferred: false,
        products: [
          {
            id: "glasses-1",
            description: "Black sunglasses",
            imageUrl: "/api/shop/images/glasses",
            price: { amount: 1500, currency: "INR" },
          },
        ],
      },
    ],
  });
  const row = page.getByRole("region", { name: "Sunglasses products" });
  await expect(page.getByText("Catalog price: ₹1,500")).toBeVisible();
  await row.focus();
  await emit(page, { kind: "searching" });
  await expect(page.getByText("Black sunglasses")).toBeVisible();
  await emit(page, {
    kind: "results",
    groups: [
      {
        label: "Tops",
        inferred: false,
        products: [
          {
            id: "top-1",
            description: "Blue top",
            imageUrl: "/api/shop/images/top",
          },
        ],
      },
    ],
  });
  await expect(page.locator(".shop-results__heading")).toHaveText([
    "Sunglasses",
    "Tops",
  ]);
  await expect(row).toBeFocused();
  await emit(page, {
    kind: "results",
    groups: [
      {
        label: "SUNGLASSES",
        inferred: false,
        products: [
          { id: "glasses-1", description: "Black sunglasses" },
          { id: "glasses-2", description: "Brown sunglasses" },
        ],
      },
    ],
  });
  await expect(page.locator(".shop-results__group")).toHaveCount(2);
  await expect(page.locator(".shop-results__card")).toHaveCount(3);
  await expect(row).toBeFocused();
  await expect(page.getByText("Catalog price: ₹1,500")).toHaveCount(0);
  await expect(page.locator(".shop-results__image")).toHaveCount(2);
  await expect
    .poll(() =>
      page
        .getByRole("img", { name: "Black sunglasses" })
        .evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(page.getByText("Blue top")).toBeVisible();
  await expect(page.getByText("Brown sunglasses")).toBeVisible();
  await emit(page, { kind: "searching" });
  await clear.click();
  await expect(page.locator(".shop-status")).toHaveText(
    "Results cleared. The current search is still running.",
  );
  await expect(page.locator(".shop-results__card")).toHaveCount(0);
  await emit(page, {
    kind: "results",
    groups: [
      {
        label: "Shoes",
        inferred: false,
        products: [{ id: "shoe-1", description: "White shoes" }],
      },
    ],
  });
  await expect(page.getByText("White shoes")).toBeVisible();
  await expect(page.getByText("Blue top")).toHaveCount(0);
});

test("progressively separates primary, secondary and recipient history and rejects stale phases", async ({
  page,
}) => {
  await startShop(page);
  const search = (requestId: string, recipient: string) =>
    emit(page, { kind: "searching", requestId, recipient });
  const result = (
    requestId: string,
    recipient: string,
    phase: "primary" | "secondary",
    label: string,
    description: string,
  ) =>
    emit(page, {
      kind: "results",
      requestId,
      recipient,
      phase,
      groups: [
        {
          label,
          inferred: false,
          products: [{ id: description, description }],
        },
      ],
    });

  await search("request-1", "self");
  await expect(page.locator(".shop-context")).toContainText("Recipient: self");
  await result("request-1", "self", "primary", "T-shirts", "Blue shirt");
  await expect(page.getByText("Blue shirt")).toBeVisible();
  await expect(page.locator(".shop-status")).toHaveText(
    "Primary matches found. Search is still running.",
  );
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(page.locator(".shop-request__secondary--visible")).toHaveCount(
    0,
  );
  await page.getByRole("region", { name: "T-shirts products" }).focus();
  await result("request-1", "self", "secondary", "Trousers", "Dark trousers");
  await expect(
    page.getByRole("region", { name: "T-shirts products" }),
  ).toBeFocused();
  await expect(page.locator(".shop-request__secondary")).toContainText(
    "Goes well with · Secondary suggestions",
  );
  await expect(page.locator(".shop-request__secondary")).toContainText(
    "Dark trousers",
  );
  await result("request-1", "self", "secondary", "Hats", "Duplicate phase");
  await expect(page.getByText("Duplicate phase")).toHaveCount(0);

  await search("request-2", "another recipient");
  await expect(page.locator(".shop-request--previous")).toContainText(
    "Previous request 1 · Recipient: self",
  );
  await expect(page.locator(".shop-context")).toContainText(
    "Recipient: another recipient",
  );
  await result("request-1", "self", "primary", "Hats", "Stale product");
  await result("request-2", "self", "primary", "Hats", "Wrong recipient");
  await emit(page, {
    kind: "error",
    requestId: "request-1",
    phase: "secondary",
    message: "Stale failure",
  });
  await expect(page.locator(".shop-status")).toHaveText(
    "Searching the catalog…",
  );
  await expect(page.getByText("Stale product")).toHaveCount(0);
  await expect(page.getByText("Wrong recipient")).toHaveCount(0);
  await emit(page, {
    kind: "results",
    requestId: "request-2",
    recipient: "another recipient",
    phase: "primary",
    groups: [
      {
        label: "Shirts",
        inferred: false,
        products: [{ id: "s", description: "White shirt" }],
      },
    ],
  });
  await result(
    "request-2",
    "another recipient",
    "primary",
    "Shoes",
    "White shoes",
  );
  await result(
    "request-2",
    "another recipient",
    "primary",
    "Shoes",
    "White shoes",
  );
  await expect(
    page.locator(
      ".shop-request:not(.shop-request--previous) .shop-results__group",
    ),
  ).toHaveCount(2);
  await expect(page.getByText("Blue shirt")).toBeVisible();
  await expect(page.getByText("White shoes")).toBeVisible();
  await emit(page, {
    kind: "error",
    requestId: "request-2",
    phase: "secondary",
    message: "Additional suggestions unavailable.",
  });
  await expect(page.locator(".shop-status")).toHaveText(
    "Additional suggestions unavailable. Primary results remain visible.",
  );
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(page.getByText("White shirt")).toBeVisible();
  await result(
    "request-2",
    "another recipient",
    "secondary",
    "Hats",
    "Late after failure",
  );
  await expect(page.getByText("Late after failure")).toHaveCount(0);
  await emit(page, {
    kind: "complete",
    requestId: "request-2",
    recipient: "another recipient",
  });
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.locator(".shop-status")).toHaveText(
    "Search completed with errors: Additional suggestions unavailable. Available results remain visible.",
  );
  await expect(
    page.locator(
      ".shop-request:not(.shop-request--previous) .shop-request__error",
    ),
  ).toHaveText("Additional suggestions unavailable.");
});

test("completes multi-category requests, presents validated preferences and ignores stale events", async ({
  page,
}) => {
  await startShop(page);
  await emit(page, {
    kind: "searching",
    requestId: "first",
    recipient: "self",
  });
  await emit(page, {
    kind: "context",
    requestId: "first",
    recipient: "self",
    department: "women",
    includeUnisex: true,
  });
  await expect(page.locator(".shop-context")).toContainText("Women's + unisex");
  await expect(page.locator(".shop-context")).toContainText(
    "change this preference in conversation",
  );
  await emit(page, {
    kind: "results",
    requestId: "first",
    recipient: "self",
    phase: "primary",
    groups: [
      {
        label: "Tops",
        inferred: false,
        products: [{ id: "top", description: "Top" }],
      },
      {
        label: "Shoes",
        inferred: false,
        products: [{ id: "shoe", description: "Shoe" }],
      },
    ],
  });
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await emit(page, { kind: "complete", requestId: "first", recipient: "self" });
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.locator(".shop-status")).toHaveText(
    "Catalog suggestions ready.",
  );
  await emit(page, {
    kind: "context",
    requestId: "first",
    recipient: "self",
    department: "men",
    includeUnisex: false,
  });
  await emit(page, {
    kind: "error",
    requestId: "first",
    phase: "primary",
    message: "Late failure",
  });
  await emit(page, {
    kind: "results",
    requestId: "first",
    recipient: "self",
    phase: "primary",
    groups: [
      {
        label: "Late",
        inferred: false,
        products: [{ id: "late", description: "Late item" }],
      },
    ],
  });
  await expect(page.locator(".shop-context")).toContainText("Women's + unisex");
  await expect(page.getByText("Late item")).toHaveCount(0);
  await expect(page.locator(".shop-status")).toHaveText(
    "Catalog suggestions ready.",
  );

  await emit(page, {
    kind: "searching",
    requestId: "second",
    recipient: "friend:one",
  });
  await emit(page, {
    kind: "context",
    requestId: "first",
    recipient: "self",
    department: "all",
    includeUnisex: true,
  });
  await emit(page, { kind: "complete", requestId: "first", recipient: "self" });
  await emit(page, {
    kind: "complete",
    requestId: "second",
    recipient: "self",
  });
  await expect(page.locator(".shop-context")).toContainText(
    "Recipient: friend:one",
  );
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await emit(page, {
    kind: "context",
    requestId: "second",
    recipient: "friend:one",
    department: "all",
    includeUnisex: false,
  });
  await expect(page.locator(".shop-context")).toContainText(
    "All styles except unisex",
  );
  await expect(page.locator(".shop-context")).toContainText(
    "including children's",
  );
  await expect(
    page.locator(".shop-request--previous .shop-request__preference"),
  ).toContainText("Women's + unisex");
  await emit(page, {
    kind: "complete",
    requestId: "second",
    recipient: "friend:one",
  });
  await expect(page.locator(".shop-status")).toHaveText("No products found.");
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await emit(page, {
    kind: "searching",
    requestId: "third",
    recipient: "self",
  });
  await emit(page, {
    kind: "context",
    requestId: "third",
    recipient: "self",
    department: "men",
    includeUnisex: false,
  });
  await expect(page.locator(".shop-context")).toContainText(
    "Men's (unisex excluded)",
  );
  await emit(page, {
    kind: "context",
    requestId: "third",
    recipient: "self",
    department: "<b>invalid</b>",
    includeUnisex: true,
  });
  await expect(page.locator(".shop-context")).toContainText(
    "Men's (unisex excluded)",
  );
  await emit(page, {
    kind: "error",
    requestId: "third",
    phase: "primary",
    message: "Catalog unavailable.",
  });
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await emit(page, { kind: "complete", requestId: "third", recipient: "self" });
  await expect(page.locator(".shop-status")).toHaveText(
    "Search completed with errors: Catalog unavailable.",
  );
  await expect(page.locator(".shop-history")).toHaveAttribute(
    "aria-busy",
    "false",
  );
});

test("keeps successful primary groups when another category fails and shows an empty secondary honestly", async ({
  page,
}) => {
  await startShop(page);
  await emit(page, {
    kind: "searching",
    requestId: "partial",
    recipient: "self",
  });
  await emit(page, {
    kind: "error",
    requestId: "partial",
    phase: "primary",
    message: "One category failed.",
  });
  await expect(page.locator(".shop-status")).toHaveText("One category failed.");
  await emit(page, {
    kind: "results",
    requestId: "partial",
    recipient: "self",
    phase: "primary",
    groups: [
      {
        label: "Tops",
        inferred: false,
        products: [{ id: "top", description: "Green top" }],
      },
    ],
  });
  await expect(page.getByText("Green top")).toBeVisible();
  await expect(page.locator(".shop-request__error")).toHaveText(
    "One category failed.",
  );
  await emit(page, {
    kind: "results",
    requestId: "partial",
    recipient: "self",
    phase: "secondary",
    groups: [],
  });
  await expect(page.locator(".shop-status")).toHaveText(
    "No secondary suggestions found. Primary results remain visible.",
  );
  await expect(page.getByText("Green top")).toBeVisible();
});

test("discloses frame use before camera sharing and automatically sends one bounded JPEG", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Shop the look", exact: true })
    .click();
  await expect(page.locator("#camera-disclosure")).toContainText(
    "Azure Vision automatically",
  );
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await shareCamera(page);
  expect(await calls(page)).toEqual([]);
  await emit(page, { kind: "capture", requestId: "capture-one" });
  await emit(page, { kind: "capture", requestId: "capture-one" });
  await expect
    .poll(() => calls(page))
    .toEqual([
      {
        requestId: "capture-one",
        type: "image/jpeg",
        size: expect.any(Number),
      },
    ]);
  const records = await page.evaluate(() =>
    Reflect.get(window, "captureCalls"),
  );
  expect(records[0].size).toBeGreaterThan(0);
  expect(records[0].size).toBeLessThanOrEqual(1024 * 1024);
  const bytes: number[] = await page.evaluate(() =>
    Reflect.get(window, "captureBytes"),
  );
  expect(() => validateJpeg(Uint8Array.from(bytes))).not.toThrow();
  await expect(
    page.getByRole("button", { name: "Capture", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Search this image" }),
  ).toHaveCount(0);
});

test("camera-off image requests fail without acquiring a camera or sending an image", async ({
  page,
}) => {
  await startShop(page);
  await emit(page, { kind: "capture", requestId: "camera-off" });
  await expect
    .poll(() => calls(page))
    .toEqual([{ requestId: "camera-off", type: null, size: 0 }]);
  await expect(page.locator(".shop-status")).toContainText("Share your camera");
  await expect(page.locator("#preview")).toBeHidden();
});

test("camera revocation during encoding cancels the pending frame", async ({
  page,
}) => {
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      encode.call(
        this,
        (blob) => setTimeout(() => callback(blob), 300),
        type,
        quality,
      );
    };
  });
  await startShop(page);
  await shareCamera(page);
  await emit(page, { kind: "capture", requestId: "revoked" });
  await page.getByRole("button", { name: "Stop camera", exact: true }).click();
  await expect
    .poll(() => calls(page))
    .toEqual([{ requestId: "revoked", type: null, size: 0 }]);
  await page.waitForTimeout(500);
  expect(await calls(page)).toEqual([
    { requestId: "revoked", type: null, size: 0 },
  ]);
});

test("ending during encoding prevents a stale frame and isolates the existing scenario", async ({
  page,
}) => {
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      encode.call(
        this,
        (blob) => setTimeout(() => callback(blob), 300),
        type,
        quality,
      );
    };
  });
  await startShop(page);
  await shareCamera(page);
  await emit(page, { kind: "capture", requestId: "pending" });
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.waitForTimeout(500);
  expect(await calls(page)).toEqual([]);
  await emit(page, { kind: "capture", requestId: "late" });
  await page.getByRole("button", { name: /Back to experiences/i }).click();
  await page
    .getByRole("button", { name: "Live questions", exact: true })
    .click();
  await expect(page.locator("#camera-disclosure")).toBeHidden();
  await expect(page.locator("#scenario-content")).toBeHidden();
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await emit(page, { kind: "capture", requestId: "other-scenario" });
  expect(await calls(page)).toEqual([]);
});

test("new search supersedes an encoding frame without uploading it", async ({
  page,
}) => {
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      encode.call(
        this,
        (blob) => setTimeout(() => callback(blob), 300),
        type,
        quality,
      );
    };
  });
  await startShop(page);
  await shareCamera(page);
  await emit(page, { kind: "capture", requestId: "stale" });
  await emit(page, { kind: "searching" });
  await page.waitForTimeout(500);
  expect(await calls(page)).toEqual([]);
  await expect(page.locator(".shop-status")).toHaveText(
    "Searching the catalog…",
  );
});
