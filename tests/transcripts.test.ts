import { describe, expect, it } from "vitest";
import { Transcripts } from "../src/client/transcripts.ts";

describe("full-duplex caption assembly", () => {
  it("keeps overlapping speakers independent and preserves exact fragments", () => {
    const store = new Transcripts();
    store.append({
      type: "session.input_transcript.delta",
      event_id: "1",
      delta: "What is",
      start_ms: 100,
      end_ms: 300,
    });
    store.append({
      type: "session.output_transcript.delta",
      event_id: "2",
      delta: "Let me check.",
      start_ms: 200,
      end_ms: 400,
    });
    store.append({
      type: "session.input_transcript.delta",
      event_id: "3",
      delta: " the exchange rate?",
      start_ms: 300,
      end_ms: 600,
    });
    expect(
      store.captions().map((entry) => [entry.speaker, entry.text]),
    ).toEqual([
      ["user", "What is the exchange rate?"],
      ["assistant", "Let me check."],
    ]);
  });

  it("orders delayed fragments, drops duplicates and ignores malformed events", () => {
    const store = new Transcripts();
    const late = {
      type: "session.input_transcript.delta",
      event_id: "2",
      delta: " there",
      start_ms: 200,
      end_ms: 300,
    };
    store.append(late);
    store.append({
      ...late,
      event_id: "1",
      delta: "Hello",
      start_ms: 100,
      end_ms: 200,
    });
    expect(store.append(late)).toBe(false);
    expect(
      store.append({ type: "session.output_transcript.delta", delta: "bad" }),
    ).toBe(false);
    expect(store.captions()[0]?.text).toBe("Hello there");
  });
});
