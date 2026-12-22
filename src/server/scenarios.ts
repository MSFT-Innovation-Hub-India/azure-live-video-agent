import type { z } from "zod";
import type { ScenarioSummary } from "../shared/contracts.ts";
import { liveQuestions } from "../scenarios/live-questions/index.ts";
import { AppError } from "./errors.ts";

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  input: z.ZodType;
  output: z.ZodType;
  execute: (input: unknown) => unknown | Promise<unknown>;
  summarize: (output: unknown) => string;
}

export interface Scenario extends ScenarioSummary {
  instructions: string;
  backendInstructions: string;
  tools: Tool[];
}

const scenarios: readonly Scenario[] = [liveQuestions];

export function listScenarios(): ScenarioSummary[] {
  return scenarios.map(({ id, title, description, suggestions }) => ({
    id,
    title,
    description,
    suggestions,
  }));
}

export function getScenario(id: string): Scenario {
  const scenario = scenarios.find((entry) => entry.id === id);
  if (!scenario)
    throw new AppError(
      400,
      "unknown_scenario",
      "Choose a registered scenario.",
    );
  return scenario;
}

export async function executeTool(
  scenario: Scenario,
  name: string,
  argumentsJson: string,
): Promise<{ output: string; summary: string }> {
  const tool = scenario.tools.find((entry) => entry.name === name);
  if (!tool)
    throw new AppError(
      400,
      "unknown_tool",
      "This tool is not allowed in the active scenario.",
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson);
  } catch {
    throw new AppError(
      400,
      "invalid_tool_arguments",
      "The tool arguments are not valid JSON.",
    );
  }
  const input = tool.input.safeParse(parsed);
  if (!input.success)
    throw new AppError(
      400,
      "invalid_tool_arguments",
      "The tool arguments do not match its schema.",
    );
  const result = tool.output.safeParse(await tool.execute(input.data));
  if (!result.success)
    throw new AppError(
      500,
      "invalid_tool_output",
      "The tool returned an invalid result.",
    );
  return {
    output: JSON.stringify(result.data),
    summary: tool.summarize(result.data),
  };
}
