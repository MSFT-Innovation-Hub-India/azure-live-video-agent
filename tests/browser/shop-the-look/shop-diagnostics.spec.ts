import { expect, test, type Page } from "@playwright/test";

const mockSession = `
export async function api() {
  return {
    model: "test-live", voice: "test",
    scenarios: [{ id: "shop-the-look", title: "Shop the look", description: "Find suggestions.", suggestions: [] }]
  };
}
export class LiveSession {
  constructor(config, audio, callbacks) {
    this.callbacks = callbacks;
    window.addEventListener("test-shop-event", event => callbacks.scenarioEvent(event.detail));
    window.addEventListener("test-caption", event => callbacks.event(event.detail));
  }
  async start() { this.callbacks.state("active", "Connected."); }
  async stop() { this.callbacks.state("closed", "Closed."); }
  unload() {}
}
`;

async function dispatch(page: Page, type: string, detail: unknown) {
  await page.evaluate(
    ({ name, value }) =>
      window.dispatchEvent(new CustomEvent(name, { detail: value })),
    { name: type, value: detail },
  );
}

for (const enabled of [false, true]) {
  test(`shopping diagnostics are ${enabled ? "opt-in" : "off by default"}`, async ({
    page,
  }) => {
    const records: string[] = [];
    page.on("console", (message) => {
      if (
        message.type() === "info" &&
        message.text().startsWith('{"event":"shop_latency"')
      )
        records.push(message.text());
    });
    await page.route("**/live-session.ts*", (route) =>
      route.fulfill({ contentType: "text/javascript", body: mockSession }),
    );
    await page.route("**/api/shop/images/test", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
      }),
    );
    await page.goto(enabled ? "/?shopDiagnostics=1" : "/");
    await page
      .getByRole("button", { name: "Shop the look", exact: true })
      .click();
    await page.getByRole("button", { name: /Start conversation/ }).click();
    await dispatch(page, "test-caption", {
      type: "session.input_transcript.delta",
      delta: "private input",
      start_ms: 0,
      end_ms: 1,
    });
    await dispatch(page, "test-shop-event", {
      kind: "searching",
      requestId: "private-request",
      recipient: "self",
    });
    await dispatch(page, "test-shop-event", {
      kind: "results",
      requestId: "private-request",
      recipient: "self",
      phase: "primary",
      groups: [
        {
          label: "Private category",
          inferred: false,
          products: [
            {
              id: "private-product",
              description: "Private description",
              imageUrl: "/api/shop/images/test",
            },
          ],
        },
      ],
    });
    await expect(page.getByText("Private description")).toBeVisible();
    await dispatch(page, "test-shop-event", {
      kind: "complete",
      requestId: "private-request",
      recipient: "self",
    });
    await dispatch(page, "test-caption", {
      type: "session.output_transcript.delta",
      delta: "private output",
      start_ms: 2,
      end_ms: 3,
    });

    if (enabled) {
      await expect
        .poll(() => records.join("\n"))
        .toContain('"milestone":"first_primary_image"');
      const entries = records.map((entry) => JSON.parse(entry));
      expect(entries.map((entry) => entry.milestone)).toEqual(
        expect.arrayContaining([
          "last_input_caption_to_search",
          "first_primary_cards",
          "first_primary_image",
          "search_complete",
          "first_caption_after_complete",
        ]),
      );
      expect(records.join("\n")).not.toContain("private");
      for (const entry of entries) {
        expect(entry.event).toBe("shop_latency");
        expect(typeof entry.durationMs).toBe("number");
      }
    } else {
      expect(records).toEqual([]);
    }
  });
}
