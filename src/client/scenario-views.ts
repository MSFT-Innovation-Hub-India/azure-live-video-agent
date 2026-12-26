import { createShopPresentation } from "../scenarios/shop-the-look/presentation.ts";
import "../scenarios/shop-the-look/presentation.css";
import { createLiveQuestionsPage } from "../scenarios/live-questions/page.ts";
import { createShopPage } from "../scenarios/shop-the-look/page.ts";
import "../scenarios/live-questions/page.css";
import "../scenarios/shop-the-look/page.css";
import type { ScenarioSummary } from "../shared/contracts.ts";

export interface ScenarioPageContext {
  summary: ScenarioSummary;
  workspace: HTMLElement;
  content: HTMLElement;
}

const scenarioPages = new Map<
  string,
  (context: ScenarioPageContext) => HTMLElement
>([
  ["live-questions", createLiveQuestionsPage],
  ["shop-the-look", createShopPage],
]);

export function createScenarioPage(
  scenarioId: string,
  context: ScenarioPageContext,
): HTMLElement | undefined {
  return scenarioPages.get(scenarioId)?.(context);
}

export function hasScenarioPage(scenarioId: string): boolean {
  return scenarioPages.has(scenarioId);
}

export interface ScenarioView {
  cameraDisclosure?: string;
  reset(): void;
  handleEvent(event: unknown): void;
  cameraChanged(): void;
}

export interface ScenarioViewContext {
  container: HTMLElement;
  preview: HTMLVideoElement;
  provideCapture(requestId: string, image: Blob | null): Promise<void>;
}

type ScenarioViewFactory = (context: ScenarioViewContext) => ScenarioView;

const scenarioViews = new Map<string, ScenarioViewFactory>([
  [
    "shop-the-look",
    ({ container, preview, provideCapture }) =>
      createShopPresentation(container, preview, provideCapture),
  ],
]);

export function createScenarioView(
  scenarioId: string,
  context: ScenarioViewContext,
): ScenarioView | undefined {
  return scenarioViews.get(scenarioId)?.(context);
}
