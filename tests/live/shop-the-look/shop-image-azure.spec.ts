import { expect, test } from "@playwright/test";
import { observeShopDiagnostics } from "./diagnostics.ts";

test("Azure Shop the Look automatic live-frame search", async ({ page }) => {
  test.skip(
    process.env.LIVE_SHOP_IMAGE_TEST !== "1" || !process.env.LIVE_AUDIO_FILE,
    "Set LIVE_SHOP_IMAGE_TEST=1 and LIVE_AUDIO_FILE to a synthetic image-search request.",
  );
  let submittedFrames = 0;
  page.on("response", (response) => {
    if (
      response.request().method() === "POST" &&
      /\/api\/sessions\/[^/]+\/captures\/[^/]+$/.test(
        new URL(response.url()).pathname,
      ) &&
      response.status() === 204
    )
      submittedFrames++;
  });
  await page.addInitScript(() => {
    const nativeCapture = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (!constraints?.video) return nativeCapture(constraints);
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = 540;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Synthetic video is unavailable.");
      context.fillStyle = "#eee";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#111";
      context.fillRect(80, 190, 130, 75);
      context.fillRect(245, 190, 130, 75);
      context.fillRect(210, 210, 35, 10);
      context.fillStyle = "#234e9b";
      context.fillRect(590, 120, 200, 320);
      context.fillRect(515, 140, 350, 100);
      return canvas.captureStream(10);
    };
  });
  const diagnostics = observeShopDiagnostics(page);
  await page.goto(diagnostics.url);
  await page.getByRole("button", { name: /Shop the look/i }).click();
  await page.getByRole("button", { name: /Start conversation/ }).click();
  try {
    await expect(page.locator("#connection")).toHaveAttribute(
      "data-state",
      "active",
      { timeout: 60000 },
    );
    await page
      .getByRole("button", { name: "Share camera", exact: true })
      .click();
    await expect(page.locator("#camera-status")).toHaveText("Sharing camera");
    await expect(page.locator(".shop-status")).toContainText(
      /suggestions ready/i,
      { timeout: 90000 },
    );
    await expect(page.locator(".shop-results__card").first()).toBeVisible();
    await expect(page.locator(".shop-results__heading").first()).toContainText(
      /sunglass/i,
    );
    expect(submittedFrames).toBe(1);
    await expect
      .poll(
        () =>
          page
            .locator(".shop-results__image")
            .first()
            .evaluate((image: HTMLImageElement) => image.naturalWidth),
        { timeout: 15000 },
      )
      .toBeGreaterThan(0);
    await diagnostics.waitForPostCompletionCaption();
  } finally {
    if (
      await page.getByRole("button", { name: "End", exact: true }).isEnabled()
    ) {
      await page.getByRole("button", { name: "End", exact: true }).click();
      await expect(page.locator("#connection")).toContainText(
        /Session ended|Finalization unconfirmed/,
        { timeout: 20000 },
      );
    }
  }
});
