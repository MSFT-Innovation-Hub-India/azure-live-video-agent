import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionOptions } from "../src/server/azure-live.ts";
import { loadConfig } from "../src/server/config.ts";
import { executeTool, getScenario } from "../src/server/scenarios.ts";

const scenario = getScenario("live-questions");
const args = '{"base_currency":"USD","quote_currency":"INR"}';

afterEach(() => vi.unstubAllGlobals());

describe("shopping spoken-result policy", () => {
  it("sends summary and explicit-item guidance to both Live and delegated Responses", () => {
    const config = loadConfig({
      AZURE_OPENAI_ENDPOINT: "https://example-resource.openai.azure.com",
    });
    const shopping = getScenario("shop-the-look");
    const options = sessionOptions(config, shopping);
    expect(options).toMatchObject({
      instructions: shopping.instructions,
      delegation: {
        responses: { instructions: shopping.backendInstructions },
      },
    });
    for (const instructions of [
      shopping.instructions,
      shopping.backendInstructions,
    ]) {
      expect(instructions).toContain(
        "rather than narrating individual products",
      );
      expect(instructions).toContain(
        "unless the user specifically asks about a particular item",
      );
      expect(instructions).toContain("shortlist selection");
      expect(instructions).toContain("ask the user to describe it");
    }
    expect(scenario.instructions).not.toContain(
      "rather than narrating individual products",
    );
  });
});

describe("scenario-owned exchange rate tool", () => {
  it("registers the exchange-rate tool for Responses delegation", () => {
    const config = loadConfig({
      AZURE_OPENAI_ENDPOINT: "https://example-resource.openai.azure.com",
    });

    expect(sessionOptions(config, scenario)).toMatchObject({
      delegation: {
        type: "responses",
        responses: {
          tools: [
            {
              type: "function",
              name: "get_exchange_rate",
              strict: true,
              parameters: {
                required: ["base_currency", "quote_currency"],
                additionalProperties: false,
              },
            },
          ],
        },
      },
    });
  });

  it("retrieves and returns the validated reference rate", async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        date: "2026-12-23",
        base: "USD",
        quote: "INR",
        rate: 92.43,
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const result = await executeTool(scenario, "get_exchange_rate", args);
    expect(JSON.parse(result.output)).toEqual({
      date: "2026-12-23",
      base: "USD",
      quote: "INR",
      rate: 92.43,
      source: "Frankfurter",
    });
    expect(result.summary).toContain("1 USD = 92.43 INR");
    expect(fetch).toHaveBeenCalledWith(
      "https://api.frankfurter.dev/v2/rate/USD/INR",
      expect.objectContaining({
        redirect: "error",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("rejects unknown tools and invalid arguments without making a request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(() => getScenario("other")).toThrow("registered scenario");
    await expect(executeTool(scenario, "other_tool", args)).rejects.toThrow(
      "not allowed",
    );
    for (const invalid of [
      "{",
      '{"base_currency":"usd","quote_currency":"INR"}',
      '{"base_currency":"USD/../../","quote_currency":"INR"}',
      '{"base_currency":"USD","quote_currency":"INR","extra":true}',
    ]) {
      await expect(
        executeTool(scenario, "get_exchange_rate", invalid),
      ).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["HTTP error", () => new Response(null, { status: 503 })],
    ["malformed JSON", () => new Response("{")],
    [
      "invalid rate",
      () =>
        Response.json({
          base: "USD",
          quote: "INR",
          rate: 0,
          date: "2026-12-23",
        }),
    ],
    [
      "wrong currency pair",
      () =>
        Response.json({
          base: "EUR",
          quote: "INR",
          rate: 92.43,
          date: "2026-12-23",
        }),
    ],
    ["oversized response", () => new Response(" ".repeat(16385))],
  ])(
    "reports a provider %s rather than a fabricated result",
    async (_name, response) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response()),
      );
      await expect(
        executeTool(scenario, "get_exchange_rate", args),
      ).rejects.toThrow(/exchange rate/i);
    },
  );

  it("reports a network or timeout failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network");
      }),
    );
    await expect(
      executeTool(scenario, "get_exchange_rate", args),
    ).rejects.toThrow("unavailable");
  });
});
