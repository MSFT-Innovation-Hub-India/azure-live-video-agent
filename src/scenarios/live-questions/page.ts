import type { ScenarioSummary } from "../../shared/contracts.ts";

export function createLiveQuestionsPage(context: {
  summary: ScenarioSummary;
  workspace: HTMLElement;
  content: HTMLElement;
}): HTMLElement {
  const page = document.createElement("div");
  page.className = "questions-page";
  const header = document.createElement("header");
  header.className = "scenario-page-header";
  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "EXPLORE WITH YOUR VOICE";
  const heading = document.createElement("h1");
  heading.tabIndex = -1;
  heading.textContent = context.summary.title;
  const description = document.createElement("p");
  description.className = "lede";
  description.textContent = context.summary.description;
  header.append(eyebrow, heading, description);
  page.append(header, context.workspace, context.content);
  return page;
}
