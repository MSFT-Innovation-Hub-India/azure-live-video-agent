import { createShopPresentation } from "../scenarios/shop-the-look/presentation.ts";
import { createShopDiagnostics } from "../scenarios/shop-the-look/diagnostics.ts";
import { createCatalogBrowser } from "../scenarios/shop-the-look/catalog-browser.ts";
import "../scenarios/shop-the-look/presentation.css";
import "../scenarios/shop-the-look/catalog-browser.css";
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
  handleLiveEvent?(event: unknown): void;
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
    ({ container, preview, provideCapture }) => {
      const view = createShopPresentation(container, preview, provideCapture);
      const catalog = createCatalogBrowser(container.ownerDocument);
      container.insertBefore(
        catalog.element,
        container.querySelector(".shop-context"),
      );
      const diagnostics = createShopDiagnostics(
        container,
        new URLSearchParams(window.location.search).get("shopDiagnostics") ===
          "1",
      );
      return {
        ...view,
        reset: () => {
          diagnostics.reset();
          catalog.reset();
          view.reset();
        },
        handleEvent: (event) =>
          diagnostics.scenarioEvent(event, () => view.handleEvent(event)),
        handleLiveEvent: (event) => diagnostics.liveEvent(event),
      };
    },
  ],
]);

export function createScenarioView(
  scenarioId: string,
  context: ScenarioViewContext,
): ScenarioView | undefined {
  return scenarioViews.get(scenarioId)?.(context);
}
