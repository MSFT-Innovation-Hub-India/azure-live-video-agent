import { isRecord } from "../../shared/contracts.ts";

type Milestone =
  | "last_input_caption_to_search"
  | "first_primary_cards"
  | "first_primary_image"
  | "search_complete"
  | "first_caption_after_complete";

interface Measurement {
  event: "shop_latency";
  request: number;
  milestone: Milestone;
  durationMs: number;
}

interface Search {
  id: string;
  number: number;
  started: number;
  cards: boolean;
  image: boolean;
  complete?: number;
  caption: boolean;
  images: WeakSet<HTMLImageElement>;
}

export function createShopDiagnostics(
  container: HTMLElement,
  enabled: boolean,
  now: () => number = () => performance.now(),
  report: (measurement: Measurement) => void = (measurement) =>
    console.info(JSON.stringify(measurement)),
) {
  let latestInput: number | undefined;
  let current: Search | undefined;
  let sequence = 0;
  const seen = new Set<string>();

  function record(search: Search, milestone: Milestone, start: number): void {
    if (current !== search) return;
    report({
      event: "shop_latency",
      request: search.number,
      milestone,
      durationMs: Math.max(0, Math.round(now() - start)),
    });
  }

  function observeImages(search: Search): void {
    const images = container.querySelectorAll<HTMLImageElement>(
      ".shop-request:not(.shop-request--previous) .shop-request__primary img",
    );
    for (const image of images) {
      if (search.images.has(image)) continue;
      search.images.add(image);
      const loaded = () => {
        if (current !== search || search.image || !image.isConnected) return;
        search.image = true;
        record(search, "first_primary_image", search.started);
      };
      if (image.complete && image.naturalWidth > 0) loaded();
      else image.addEventListener("load", loaded, { once: true });
    }
  }

  return {
    reset(): void {
      latestInput = undefined;
      current = undefined;
      sequence = 0;
      seen.clear();
    },
    liveEvent(event: unknown): void {
      if (!enabled || !isRecord(event)) return;
      if (event.type === "session.input_transcript.delta") latestInput = now();
      if (
        event.type === "session.output_transcript.delta" &&
        current?.complete !== undefined &&
        !current.caption
      ) {
        current.caption = true;
        record(current, "first_caption_after_complete", current.complete);
      }
    },
    scenarioEvent(event: unknown, deliver: () => void): void {
      if (!enabled || !isRecord(event)) {
        deliver();
        return;
      }
      if (
        event.kind === "searching" &&
        typeof event.requestId === "string" &&
        event.requestId.length > 0 &&
        event.requestId.length <= 200 &&
        !seen.has(event.requestId) &&
        seen.size < 1000
      ) {
        seen.add(event.requestId);
        current = {
          id: event.requestId,
          number: ++sequence,
          started: now(),
          cards: false,
          image: false,
          caption: false,
          images: new WeakSet(),
        };
        if (latestInput !== undefined && current.started - latestInput <= 30000)
          record(current, "last_input_caption_to_search", latestInput);
        latestInput = undefined;
      }
      deliver();
      const search = current;
      if (!search || event.requestId !== search.id) return;
      if (event.kind === "results" && event.phase === "primary") {
        const cards = container.querySelector(
          ".shop-request:not(.shop-request--previous) .shop-request__primary .shop-results__card",
        );
        if (cards && !search.cards) {
          search.cards = true;
          record(search, "first_primary_cards", search.started);
        }
        observeImages(search);
      }
      if (event.kind === "complete" && search.complete === undefined) {
        search.complete = now();
        record(search, "search_complete", search.started);
      }
    },
  };
}
