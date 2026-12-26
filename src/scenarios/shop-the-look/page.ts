import type { ScenarioSummary } from "../../shared/contracts.ts";

export function createShopPage(context: {
  summary: ScenarioSummary;
  workspace: HTMLElement;
  content: HTMLElement;
}): HTMLElement {
  const page = document.createElement("div");
  page.className = "shop-page";
  const header = document.createElement("header");
  header.className = "scenario-page-header";
  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "YOUR LIVE STYLE SESSION";
  const heading = document.createElement("h1");
  heading.tabIndex = -1;
  heading.textContent = context.summary.title;
  const description = document.createElement("p");
  description.className = "lede";
  description.textContent = context.summary.description;
  header.append(eyebrow, heading, description);
  const layout = document.createElement("div");
  layout.className = "shop-page__layout";
  layout.append(context.workspace, context.content);
  page.append(header, layout);
  return page;
}
