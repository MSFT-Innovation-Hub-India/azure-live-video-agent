import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isRecord, type Notice } from "../shared/contracts.ts";
import type { LiveConnection, LiveGateway } from "./azure-live.ts";
import type { Config } from "./config.ts";
import { AppError, log } from "./errors.ts";
import { executeTool, getScenario, type Scenario } from "./scenarios.ts";

const callSchema = z.object({
  type: z.literal("function_call"),
  call_id: z.string().min(1).max(256),
  name: z.string().min(1).max(128),
  arguments: z.string().max(16384),
});

interface Session {
  id: string;
  owner: string;
  scenario: Scenario;
  connection: LiveConnection;
  state: "active" | "closing" | "closed";
  lastSeen: number;
  listeners: Set<(notice: Notice) => void>;
  history: Notice[];
  calls: Set<string>;
  queue: Promise<void>;
  lifetime?: NodeJS.Timeout;
  closing?: NodeJS.Timeout;
  lease?: NodeJS.Timeout;
}

export class Sessions {
  private readonly records = new Map<string, Session>();
  private pending = 0;
  private readonly gateway: LiveGateway;
  private readonly config: Config;

  constructor(gateway: LiveGateway, config: Config) {
    this.gateway = gateway;
    this.config = config;
  }

  async create(
    owner: string,
    scenarioId: string,
    sdp: string,
  ): Promise<{ id: string; sdp: string }> {
    const scenario = getScenario(scenarioId);
    if (
      this.pending +
        [...this.records.values()].filter((entry) => entry.state !== "closed")
          .length >=
      this.config.maxSessions
    ) {
      throw new AppError(
        429,
        "session_limit",
        "The local demo is at its session limit. End another session and retry.",
      );
    }
    this.pending++;
    const started = Date.now();
    try {
      const connection = await this.gateway.create(scenario, sdp);
      const session: Session = {
        id: randomUUID(),
        owner,
        scenario,
        connection,
        state: "active",
        lastSeen: Date.now(),
        listeners: new Set(),
        history: [],
        calls: new Set(),
        queue: Promise.resolve(),
      };
      this.records.set(session.id, session);
      session.lifetime = setTimeout(
        () => this.close(owner, session.id),
        this.config.sessionTimeoutSeconds * 1000,
      );
      session.lease = setInterval(() => {
        if (
          Date.now() - session.lastSeen >
          this.config.leaseTimeoutSeconds * 1000
        )
          this.close(owner, session.id);
      }, 10000);
      session.lifetime.unref();
      session.lease.unref();
      connection.subscribe(
        (event) => {
          session.queue = session.queue
            .then(() => this.handle(session, event))
            .catch(() => {
              log("session_event_failed", { session: session.id });
              this.emit(session, {
                type: "error",
                message:
                  "The server could not process a Live event. End the session and retry.",
              });
              this.close(owner, session.id);
            });
        },
        () => {
          session.queue = session.queue.then(() => this.finish(session, false));
        },
      );
      log("session_created", {
        session: session.id,
        scenario: scenario.id,
        durationMs: Date.now() - started,
      });
      return { id: session.id, sdp: connection.sdp };
    } finally {
      this.pending--;
    }
  }

  private owned(owner: string, id: string): Session {
    const session = this.records.get(id);
    if (!session || session.owner !== owner)
      throw new AppError(
        404,
        "session_not_found",
        "This browser does not own that session.",
      );
    return session;
  }

  heartbeat(owner: string, id: string): void {
    const session = this.owned(owner, id);
    if (session.state !== "active")
      throw new AppError(
        409,
        "session_closed",
        "The session is no longer active.",
      );
    session.lastSeen = Date.now();
  }

  subscribe(
    owner: string,
    id: string,
    listener: (notice: Notice) => void,
  ): () => void {
    const session = this.owned(owner, id);
    if (session.listeners.size >= 2)
      throw new AppError(429, "listener_limit", "Too many event connections.");
    session.listeners.add(listener);
    for (const notice of session.history) listener(notice);
    return () => {
      session.listeners.delete(listener);
    };
  }

  close(owner: string, id: string): void {
    const session = this.owned(owner, id);
    if (session.state !== "active") return;
    session.state = "closing";
    clearInterval(session.lease);
    clearTimeout(session.lifetime);
    session.closing = setTimeout(
      () => this.finish(session, false),
      this.config.closeTimeoutMs,
    );
    session.closing.unref();
    try {
      session.connection.send({
        type: "session.close",
        event_id: randomUUID(),
      });
    } catch {
      this.finish(session, false);
    }
  }

  shutdown(): void {
    for (const session of this.records.values()) {
      this.close(session.owner, session.id);
    }
  }

  private emit(session: Session, notice: Notice): void {
    session.history.push(notice);
    if (session.history.length > 32) session.history.shift();
    for (const listener of session.listeners) listener(notice);
  }

  private finish(session: Session, confirmed: boolean, seconds?: number): void {
    if (session.state === "closed") return;
    session.state = "closed";
    clearInterval(session.lease);
    clearTimeout(session.lifetime);
    clearTimeout(session.closing);
    this.emit(session, {
      type: "closed",
      confirmed,
      seconds,
      message: confirmed
        ? "Session ended. Final usage received."
        : "Session ended locally; final Azure usage is unconfirmed.",
    });
    session.listeners.clear();
    session.connection.dispose();
    log("session_closed", { session: session.id, confirmed });
    setTimeout(() => this.records.delete(session.id), 60000).unref();
  }

  private async handle(session: Session, value: unknown): Promise<void> {
    if (session.state === "closed" || !isRecord(value)) return;
    if (value.type === "session.closed") {
      const seconds =
        isRecord(value.usage) &&
        typeof value.usage.seconds === "number" &&
        Number.isFinite(value.usage.seconds)
          ? value.usage.seconds
          : undefined;
      this.finish(session, true, seconds);
      return;
    }
    if (value.type === "error") {
      const code =
        isRecord(value.error) &&
        typeof value.error.code === "string" &&
        /^[\w.-]{1,80}$/.test(value.error.code)
          ? value.error.code
          : "provider_error";
      log("azure_live_error", { session: session.id, code });
      this.emit(session, {
        type: "error",
        message: `Azure Live reported ${code}. Check the deployment/configuration and retry.`,
      });
      this.close(session.owner, session.id);
      return;
    }
    if (value.type !== "response.event" || !isRecord(value.event)) return;
    const event = value.event;
    if (event.type === "response.failed" || event.type === "error") {
      this.emit(session, {
        type: "error",
        message:
          "The delegated reasoning request failed. Check the Responses deployment and model access.",
      });
      this.close(session.owner, session.id);
      return;
    }
    if (
      event.type !== "response.output_item.done" ||
      !isRecord(event.item) ||
      event.item.type !== "function_call"
    )
      return;
    if (session.state !== "active") return;
    const call = callSchema.parse(event.item);
    if (session.calls.has(call.call_id)) return;
    if (session.calls.size >= 50)
      throw new AppError(
        429,
        "tool_limit",
        "The session reached its tool-call budget.",
      );
    session.calls.add(call.call_id);
    this.emit(session, {
      type: "tool",
      message: `Running ${call.name} on the server...`,
    });
    const started = Date.now();
    let output: string;
    try {
      const result = await executeTool(
        session.scenario,
        call.name,
        call.arguments,
      );
      output = result.output;
      this.emit(session, { type: "tool", message: result.summary });
      log("tool_completed", {
        session: session.id,
        scenario: session.scenario.id,
        tool: call.name,
        durationMs: Date.now() - started,
      });
    } catch (error) {
      const message =
        error instanceof AppError
          ? error.message
          : "The tool could not complete its work.";
      output = JSON.stringify({ error: message });
      this.emit(session, { type: "error", message });
      log("tool_failed", {
        session: session.id,
        scenario: session.scenario.id,
        durationMs: Date.now() - started,
      });
    }
    if (session.state !== "active") return;
    session.connection.send({
      type: "response.item.create",
      event_id: randomUUID(),
      item: { type: "function_call_output", call_id: call.call_id, output },
    });
    session.connection.send({
      type: "response.create",
      event_id: randomUUID(),
    });
  }
}
