import { describe, expect, it, vi } from "vitest";
import { createShopDiagnostics } from "../../src/scenarios/shop-the-look/diagnostics.ts";

function setup(enabled = true) {
  let time = 0;
  let hasCards = false;
  let images: HTMLImageElement[] = [];
  const report = vi.fn();
  const container = {
    querySelector: () => (hasCards ? {} : null),
    querySelectorAll: () => images,
  } as unknown as HTMLElement;
  const diagnostics = createShopDiagnostics(
    container,
    enabled,
    () => time,
    report,
  );
  return {
    diagnostics,
    report,
    at: (value: number) => {
      time = value;
    },
    setCards: (value: boolean) => {
      hasCards = value;
    },
    setImages: (value: HTMLImageElement[]) => {
      images = value;
    },
  };
}

describe("shopping latency diagnostics", () => {
  it("reports local milestones without event contents and identifies caption timing as a proxy", () => {
    const { diagnostics, report, at, setCards } = setup();
    at(100);
    diagnostics.liveEvent({
      type: "session.input_transcript.delta",
      delta: "private input",
    });
    at(150);
    diagnostics.scenarioEvent(
      { kind: "searching", requestId: "private-id", recipient: "self" },
      () => {},
    );
    at(350);
    diagnostics.scenarioEvent(
      { kind: "results", requestId: "private-id", phase: "primary" },
      () => setCards(true),
    );
    at(450);
    diagnostics.scenarioEvent(
      { kind: "complete", requestId: "private-id" },
      () => {},
    );
    at(500);
    diagnostics.liveEvent({
      type: "session.output_transcript.delta",
      delta: "private output",
    });
    expect(report.mock.calls.map(([value]) => value)).toEqual([
      {
        event: "shop_latency",
        request: 1,
        milestone: "last_input_caption_to_search",
        durationMs: 50,
      },
      {
        event: "shop_latency",
        request: 1,
        milestone: "first_primary_cards",
        durationMs: 200,
      },
      {
        event: "shop_latency",
        request: 1,
        milestone: "search_complete",
        durationMs: 300,
      },
      {
        event: "shop_latency",
        request: 1,
        milestone: "first_caption_after_complete",
        durationMs: 50,
      },
    ]);
  });

  it("records the first loaded image only for the current search", () => {
    const { diagnostics, report, at, setCards, setImages } = setup();
    let loaded: (() => void) | undefined;
    const image = {
      complete: false,
      isConnected: true,
      addEventListener: (_name: string, callback: () => void) => {
        loaded = callback;
      },
    } as unknown as HTMLImageElement;
    diagnostics.scenarioEvent(
      { kind: "searching", requestId: "one" },
      () => {},
    );
    at(10);
    diagnostics.scenarioEvent(
      { kind: "results", requestId: "one", phase: "primary" },
      () => {
        setCards(true);
        setImages([image]);
      },
    );
    at(20);
    loaded?.();
    loaded?.();
    expect(report.mock.calls.map(([value]) => value.milestone)).toEqual([
      "first_primary_cards",
      "first_primary_image",
    ]);
    diagnostics.scenarioEvent(
      { kind: "searching", requestId: "two" },
      () => {},
    );
    loaded?.();
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("ignores stale requests, duplicate starts, resets, and disabled diagnostics", () => {
    const { diagnostics, report, setCards } = setup();
    diagnostics.scenarioEvent(
      { kind: "searching", requestId: "one" },
      () => {},
    );
    diagnostics.scenarioEvent(
      { kind: "searching", requestId: "two" },
      () => {},
    );
    diagnostics.scenarioEvent(
      { kind: "searching", requestId: "one" },
      () => {},
    );
    diagnostics.scenarioEvent(
      { kind: "results", requestId: "one", phase: "primary" },
      () => setCards(true),
    );
    expect(report).not.toHaveBeenCalled();
    diagnostics.reset();
    diagnostics.scenarioEvent({ kind: "complete", requestId: "two" }, () => {});
    expect(report).not.toHaveBeenCalled();

    const disabled = setup(false);
    const deliver = vi.fn();
    disabled.diagnostics.liveEvent({ type: "session.input_transcript.delta" });
    disabled.diagnostics.scenarioEvent(
      { kind: "searching", requestId: "one" },
      deliver,
    );
    expect(deliver).toHaveBeenCalledOnce();
    expect(disabled.report).not.toHaveBeenCalled();
  });
});
