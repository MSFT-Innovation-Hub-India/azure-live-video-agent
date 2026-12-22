import { describe, expect, it, vi } from "vitest";
import type { LiveConnection } from "../src/server/azure-live.ts";
import { loadConfig } from "../src/server/config.ts";
import { Sessions } from "../src/server/sessions.ts";

export function fixture() {
  let event: (value: unknown) => void = () => undefined;
  let lost: () => void = () => undefined;
  const connection: LiveConnection = {
    id: "provider-test",
    sdp: "test-answer",
    send: vi.fn(),
    dispose: vi.fn(),
    subscribe: (handler, onLost) => {
      event = handler;
      lost = onLost;
    },
  };
  const config = loadConfig({});
  const sessions = new Sessions(
    { create: vi.fn(async () => connection) },
    config,
  );
  return {
    sessions,
    connection,
    config,
    emit: (value: unknown) => event(value),
    lost: () => lost(),
  };
}

describe("trusted server event and tool coordination", () => {
  it("executes a completed call once and sends its output before continuation", async () => {
    const f = fixture();
    const created = await f.sessions.create("owner", "live-questions", "offer");
    const notice = vi.fn();
    f.sessions.subscribe("owner", created.id, notice);
    const call = {
      type: "response.event",
      delegation_id: "delegation-1",
      event: {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          call_id: "call-1",
          name: "get_bengaluru_temperature",
          arguments: "{}",
        },
      },
    };
    f.emit(call);
    f.emit(call);
    await vi.waitFor(() => expect(f.connection.send).toHaveBeenCalledTimes(2));
    expect(f.connection.send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: "response.item.create",
        item: expect.objectContaining({
          call_id: "call-1",
          output: expect.stringContaining('"temperature":21'),
        }),
      }),
    );
    expect(f.connection.send).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ type: "response.create" }),
    );
    expect(notice).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tool",
        message: expect.stringContaining("21 degrees Celsius"),
      }),
    );
    f.sessions.close("owner", created.id);
    f.emit({ type: "session.closed", usage: { seconds: 15 } });
  });

  it("enforces ownership and does not execute calls after closing", async () => {
    const f = fixture();
    const created = await f.sessions.create("owner", "live-questions", "offer");
    expect(() => f.sessions.close("someone-else", created.id)).toThrow(
      "does not own",
    );
    f.sessions.close("owner", created.id);
    f.emit({
      type: "response.event",
      event: {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          call_id: "late",
          name: "get_bengaluru_temperature",
          arguments: "{}",
        },
      },
    });
    f.emit({ type: "session.closed", usage: { seconds: 15 } });
    await vi.waitFor(() => expect(f.connection.dispose).toHaveBeenCalledOnce());
    expect(f.connection.send).toHaveBeenCalledTimes(1);
  });

  it("processes final usage before an immediately following socket close", async () => {
    const f = fixture();
    const created = await f.sessions.create("owner", "live-questions", "offer");
    const notice = vi.fn();
    f.sessions.subscribe("owner", created.id, notice);
    f.emit({ type: "session.closed", usage: { seconds: 20 } });
    f.lost();
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "closed",
          confirmed: true,
          seconds: 20,
        }),
      ),
    );
  });

  it("reports incomplete finalization and releases control after the close deadline", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const created = await f.sessions.create(
        "owner",
        "live-questions",
        "offer",
      );
      const notice = vi.fn();
      f.sessions.subscribe("owner", created.id, notice);
      f.sessions.close("owner", created.id);
      await vi.advanceTimersByTimeAsync(f.config.closeTimeoutMs);
      expect(f.connection.dispose).toHaveBeenCalledOnce();
      expect(notice).toHaveBeenCalledWith(
        expect.objectContaining({ type: "closed", confirmed: false }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
