export interface ScenarioSummary {
  id: string;
  title: string;
  description: string;
  suggestions: string[];
}

export interface Bootstrap {
  scenarios: ScenarioSummary[];
  model: string;
  voice: string;
  connectTimeoutMs: number;
  closeTimeoutMs: number;
}

export type SessionState =
  | "idle"
  | "permission"
  | "connecting"
  | "active"
  | "closing"
  | "closed"
  | "incomplete"
  | "failed";

export interface Notice {
  type: "tool" | "error" | "closed" | "info";
  message: string;
  confirmed?: boolean;
  seconds?: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
