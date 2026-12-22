import { describe, expect, it } from "vitest";
import { executeTool, getScenario } from "../src/server/scenarios.ts";

describe("scenario-owned temperature tool", () => {
  it("returns exactly 21 Celsius from the handler", async () => {
    const result = await executeTool(
      getScenario("live-questions"),
      "get_bengaluru_temperature",
      "{}",
    );
    expect(JSON.parse(result.output)).toEqual({
      city: "Bengaluru",
      temperature: 21,
      unit: "celsius",
      source: "fixed-demo",
    });
  });

  it("rejects unknown scenarios, tools, extra arguments and invalid JSON", async () => {
    const scenario = getScenario("live-questions");
    expect(() => getScenario("other")).toThrow("registered scenario");
    await expect(executeTool(scenario, "other_tool", "{}")).rejects.toThrow(
      "not allowed",
    );
    await expect(
      executeTool(scenario, "get_bengaluru_temperature", '{"city":"other"}'),
    ).rejects.toThrow("schema");
    await expect(
      executeTool(scenario, "get_bengaluru_temperature", "{"),
    ).rejects.toThrow("JSON");
  });
});
