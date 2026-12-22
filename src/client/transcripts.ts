import { isRecord } from "../shared/contracts.ts";

interface Fragment {
  speaker: "user" | "assistant";
  text: string;
  start: number;
  end: number;
}

export interface Caption {
  speaker: "user" | "assistant";
  text: string;
  start: number;
  end: number;
}

export class Transcripts {
  private fragments: Fragment[] = [];
  private seen = new Set<string>();

  append(event: unknown): boolean {
    if (
      !isRecord(event) ||
      (event.type !== "session.input_transcript.delta" &&
        event.type !== "session.output_transcript.delta") ||
      typeof event.delta !== "string" ||
      typeof event.start_ms !== "number" ||
      typeof event.end_ms !== "number" ||
      !Number.isFinite(event.start_ms) ||
      !Number.isFinite(event.end_ms) ||
      event.end_ms < event.start_ms
    )
      return false;
    if (typeof event.event_id === "string") {
      if (this.seen.has(event.event_id)) return false;
      this.seen.add(event.event_id);
      if (this.seen.size > 800)
        this.seen.delete(this.seen.values().next().value!);
    }
    this.fragments.push({
      speaker:
        event.type === "session.input_transcript.delta" ? "user" : "assistant",
      text: event.delta.slice(0, 4000),
      start: event.start_ms,
      end: event.end_ms,
    });
    this.fragments.sort((a, b) => a.start - b.start);
    if (this.fragments.length > 400)
      this.fragments.splice(0, this.fragments.length - 400);
    return true;
  }

  captions(): Caption[] {
    const groups: Caption[] = [];
    for (const speaker of ["user", "assistant"] as const) {
      let current: Caption | undefined;
      for (const fragment of this.fragments.filter(
        (entry) => entry.speaker === speaker,
      )) {
        if (
          !current ||
          fragment.start - current.end > 1500 ||
          current.text.length > 2000
        ) {
          current = { ...fragment };
          groups.push(current);
        } else {
          current.text += fragment.text;
          current.end = Math.max(current.end, fragment.end);
        }
      }
    }
    return groups.sort((a, b) => a.start - b.start);
  }
}
