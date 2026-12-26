import { expect, test } from "@playwright/test";
import { observeShopDiagnostics } from "./diagnostics.ts";

test("Azure Shop the Look speech and catalog round trip", async ({ page }) => {
  test.skip(
    process.env.LIVE_SHOP_TEST !== "1" || !process.env.LIVE_AUDIO_FILE,
    "Set LIVE_SHOP_TEST=1 and LIVE_AUDIO_FILE to a synthetic shopping request.",
  );
  await page.addInitScript(() => {
    const peers: RTCPeerConnection[] = [];
    const NativePeer = RTCPeerConnection;
    class ObservedPeer extends NativePeer {
      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        peers.push(this);
      }
    }
    Object.defineProperty(window, "RTCPeerConnection", { value: ObservedPeer });
    Object.defineProperty(window, "liveShopPeers", { value: peers });
  });
  const diagnostics = observeShopDiagnostics(page);
  await page.goto(diagnostics.url);
  await page.getByRole("button", { name: /Shop the look/i }).click();
  await page.evaluate(() => {
    const observations: { time: number; text: string }[] = [];
    const state = { observations, resultsAt: 0 };
    Object.defineProperty(window, "liveShopObservations", { value: state });
    const observer = new MutationObserver(() => {
      if (
        !state.resultsAt &&
        /suggestions ready/i.test(
          document.querySelector(".shop-status")?.textContent ?? "",
        )
      )
        state.resultsAt = performance.now();
      const text = [...document.querySelectorAll(".caption.assistant")]
        .map((item) => item.textContent ?? "")
        .join(" ");
      if (text && observations.at(-1)?.text !== text)
        observations.push({ time: performance.now(), text });
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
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
    await expect(page.locator(".caption.assistant").first()).toBeVisible({
      timeout: 30000,
    });
    const media = await page.evaluate(async () => {
      const peers: unknown = Reflect.get(window, "liveShopPeers");
      if (!Array.isArray(peers) || !(peers[0] instanceof RTCPeerConnection))
        return [];
      const reports = await peers[0].getStats();
      const values: string[] = [];
      reports.forEach((value: RTCStats) => {
        if (
          "kind" in value &&
          (value.kind === "audio" || value.kind === "video") &&
          "bytesSent" in value &&
          typeof value.bytesSent === "number" &&
          value.bytesSent > 0
        )
          values.push(`out-${value.kind}`);
        if (
          "kind" in value &&
          value.kind === "audio" &&
          "bytesReceived" in value &&
          typeof value.bytesReceived === "number" &&
          value.bytesReceived > 0
        )
          values.push("in-audio");
      });
      return values;
    });
    expect(media).toEqual(
      expect.arrayContaining(["out-audio", "out-video", "in-audio"]),
    );
    const earlyAcknowledgement = await page.evaluate(() => {
      const state: {
        observations: { time: number; text: string }[];
        resultsAt: number;
      } = Reflect.get(window, "liveShopObservations");
      return state.observations.some(
        (entry) =>
          entry.time < state.resultsAt &&
          /search|looking|look for|find|checking|catalog|sunglasses/i.test(
            entry.text,
          ),
      );
    });
    console.log(
      "Search-related assistant caption before results:",
      earlyAcknowledgement,
    );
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
