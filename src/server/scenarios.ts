import type { z } from "zod";
import type { Express } from "express";
import type { ScenarioSummary } from "../shared/contracts.ts";
import { liveQuestions } from "../scenarios/live-questions/index.ts";
import { shopTheLook } from "../scenarios/shop-the-look/index.ts";
import { AppError } from "./errors.ts";

export interface ToolContext {
  signal: AbortSignal;
  state: Map<string, unknown>;
  capture: () => Promise<Uint8Array>;
  emit: (event: unknown) => void;
  image: (url: string, host: string) => string;
}

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  input: z.ZodType;
  output: z.ZodType;
  execute: (
    input: unknown,
    context?: ToolContext,
  ) => unknown | Promise<unknown>;
  summarize: (output: unknown) => string;
  latestOnly?: boolean;
  handleMalformedArguments?: boolean;
}

export interface Scenario extends ScenarioSummary {
  instructions: string;
  backendInstructions: string;
  tools: Tool[];
  onSessionStart?: (signal: AbortSignal) => Promise<void>;
  registerRoutes?: (app: Express) => void;
}

const scenarios: readonly Scenario[] = [liveQuestions, shopTheLook];

export function registerScenarioRoutes(app: Express): void {
  for (const scenario of scenarios) scenario.registerRoutes?.(app);
}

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
  context?: ToolContext,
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
    if (!tool.handleMalformedArguments)
      throw new AppError(
        400,
        "invalid_tool_arguments",
        "The tool arguments are not valid JSON.",
      );
    parsed = undefined;
  }
  const input = tool.input.safeParse(parsed);
  if (!input.success)
    throw new AppError(
      400,
      "invalid_tool_arguments",
      "The tool arguments do not match its schema.",
    );
  const result = tool.output.safeParse(await tool.execute(input.data, context));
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
