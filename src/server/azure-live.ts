import {
  DefaultAzureCredential,
  ManagedIdentityCredential,
} from "@azure/identity";
import WebSocket from "ws";
import { z } from "zod";
import type { Config } from "./config.ts";
import type { Scenario } from "./scenarios.ts";
import { AppError, log } from "./errors.ts";

export interface LiveConnection {
  id: string;
  sdp: string;
  send: (event: Record<string, unknown>) => void;
  subscribe: (onEvent: (event: unknown) => void, onLost: () => void) => void;
  dispose: () => void;
}

export interface LiveGateway {
  create: (scenario: Scenario, sdp: string) => Promise<LiveConnection>;
}

const createdSchema = z.object({
  session: z.object({ id: z.string().min(1) }),
  transport: z.object({ type: z.literal("webrtc"), sdp: z.string().min(1) }),
});

export function sessionOptions(
  config: Config,
  scenario: Scenario,
): Record<string, unknown> {
  return {
    model: config.liveDeployment,
    instructions: scenario.instructions,
    audio: { output: { voice: config.voice } },
    delegation: {
      type: "responses",
      responses: {
        model: config.responsesDeployment,
        instructions: scenario.backendInstructions,
        tools: scenario.tools.map(({ name, description, parameters }) => ({
          type: "function",
          name,
          description,
          parameters,
          strict: true,
        })),
        parallel_tool_calls: false,
        tool_choice: "auto",
      },
    },
  };
}

export class AzureLiveGateway implements LiveGateway {
  private readonly credential:
    DefaultAzureCredential | ManagedIdentityCredential;
  private readonly config: Config;

  constructor(config: Config) {
    this.config = config;
    this.credential = process.env.AZURE_CLIENT_ID
      ? new ManagedIdentityCredential({ clientId: process.env.AZURE_CLIENT_ID })
      : new DefaultAzureCredential();
  }

  async create(scenario: Scenario, sdp: string): Promise<LiveConnection> {
    let token: string;
    try {
      const access = await this.credential.getToken(
        "https://cognitiveservices.azure.com/.default",
      );
      if (!access)
        throw new AppError(
          503,
          "azure_identity",
          "Azure did not return an access token.",
        );
      token = access.token;
    } catch (error) {
      log("azure_identity_failed", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      throw new AppError(
        503,
        "azure_identity",
        "Azure authentication failed. Run az login locally or configure managed identity with model access.",
      );
    }

    let response: Response;
    try {
      response = await fetch(
        new URL("/openai/v1/live/sessions", this.config.endpoint),
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session: sessionOptions(this.config, scenario),
            transport: { type: "webrtc", sdp },
          }),
          signal: AbortSignal.timeout(this.config.connectTimeoutMs),
        },
      );
    } catch (error) {
      log("azure_session_network_failed", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      throw new AppError(
        502,
        "azure_network",
        "Could not reach the Azure Live endpoint. Check network access and try again.",
      );
    }
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      const detail = z
        .object({
          error: z.object({
            code: z.string().optional(),
            param: z.string().nullish(),
            message: z.string().optional(),
          }),
        })
        .safeParse(body);
      const code = detail.success
        ? (detail.data.error.code ?? "unknown")
        : "unknown";
      const parameter = detail.success
        ? (detail.data.error.param ?? "unspecified")
        : "unspecified";
      const fields = detail.success
        ? ["speech_eagerness", "strict", "delegation", "model", "voice", "sdp"]
            .filter((field) => detail.data.error.message?.includes(field))
            .join(",")
        : "";
      log("azure_session_rejected", {
        status: response.status,
        code: code.slice(0, 80),
        parameter: parameter.slice(0, 80),
        fields,
      });
      throw new AppError(
        502,
        "azure_session_rejected",
        `Azure rejected session creation (HTTP ${response.status}; ${code}; ${parameter}). Check the deployment, RBAC and Live configuration.`,
      );
    }
    const parsed = createdSchema.safeParse(await response.json());
    if (!parsed.success)
      throw new AppError(
        502,
        "azure_response",
        "Azure returned an invalid WebRTC session response.",
      );
    const { session, transport } = parsed.data;
    const url = new URL(
      `/openai/v1/live/sessions/${encodeURIComponent(session.id)}/attach`,
      this.config.endpoint,
    );
    url.protocol = "wss:";
    const socket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${token}` },
      handshakeTimeout: 10000,
      maxPayload: 262144,
    });
    const backlog: unknown[] = [];
    let listener: ((event: unknown) => void) | undefined;
    let onLost: (() => void) | undefined;
    let lost = false;
    socket.on("message", (data) => {
      try {
        const event: unknown = JSON.parse(data.toString());
        if (listener) listener(event);
        else if (backlog.length < 100) backlog.push(event);
        else socket.close(1009, "Event backlog exceeded");
      } catch {
        log("azure_control_invalid_json");
        socket.close(1003, "Invalid JSON");
      }
    });
    socket.on("error", () => {
      log("azure_control_error");
    });
    socket.on("close", () => {
      lost = true;
      onLost?.();
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
        socket.once("close", () =>
          reject(new Error("Control connection closed during setup")),
        );
      });
    } catch {
      socket.terminate();
      log("azure_control_setup_failed", { remoteSessionCreated: true });
      throw new AppError(
        502,
        "azure_control",
        "Azure created the session but its control channel failed. The remote session may remain until expiry; check network policy.",
      );
    }
    return {
      id: session.id,
      sdp: transport.sdp,
      send: (event) => {
        if (socket.readyState !== WebSocket.OPEN)
          throw new AppError(
            502,
            "control_closed",
            "The Azure control channel is closed.",
          );
        socket.send(JSON.stringify(event));
      },
      subscribe: (handler, lostHandler) => {
        listener = handler;
        onLost = lostHandler;
        for (const event of backlog.splice(0)) handler(event);
        if (lost) lostHandler();
      },
      dispose: () => {
        socket.close();
        setTimeout(() => socket.terminate(), 1000).unref();
      },
    };
  }
}
