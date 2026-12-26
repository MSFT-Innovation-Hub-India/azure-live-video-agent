import { expect, type Page } from "@playwright/test";

export function observeShopDiagnostics(page: Page) {
  const enabled = process.env.LIVE_SHOP_DIAGNOSTICS === "1";
  const milestones = new Set<string>();
  if (enabled) {
    page.on("console", (message) => {
      if (
        message.type() !== "info" ||
        !message.text().startsWith('{"event":"shop_latency"')
      )
        return;
      const measurement: unknown = JSON.parse(message.text());
      if (
        typeof measurement === "object" &&
        measurement !== null &&
        "milestone" in measurement &&
        typeof measurement.milestone === "string"
      ) {
        milestones.add(measurement.milestone);
        console.log(message.text());
      }
    });
  }
  return {
    url: enabled ? "/?shopDiagnostics=1" : "/",
    async waitForPostCompletionCaption() {
      if (enabled)
        await expect
          .poll(() => milestones.has("first_caption_after_complete"), {
            timeout: 15000,
          })
          .toBe(true);
    },
  };
}
