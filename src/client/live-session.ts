import {
  isRecord,
  type Bootstrap,
  type Notice,
  type SessionState,
} from "../shared/contracts.ts";

export interface Callbacks {
  state: (state: SessionState, message: string) => void;
  event: (event: unknown) => void;
  notice: (notice: Notice) => void;
  scenarioEvent?: (event: unknown) => void;
  preview: (stream: MediaStream | null) => void;
  muted: (muted: boolean) => void;
}

interface Context {
  abort: AbortController;
  peer?: RTCPeerConnection;
  microphone?: MediaStream;
  camera?: MediaStream;
  videoSender?: RTCRtpSender;
  channel?: RTCDataChannel;
  events?: EventSource;
  id?: string;
  closing: boolean;
  videoBusy: boolean;
  heartbeat?: ReturnType<typeof setInterval>;
  timeout?: ReturnType<typeof setTimeout>;
  disconnected?: ReturnType<typeof setTimeout>;
  closePromise?: Promise<void>;
  resolveClose?: () => void;
}

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    throw new Error(
      isRecord(data) && typeof data.error === "string"
        ? data.error
        : `Request failed (HTTP ${response.status}).`,
    );
  }
  return response.status === 204 || response.status === 202
    ? (undefined as T)
    : ((await response.json()) as T);
}

export class LiveSession {
  private context?: Context;
  private readonly config: Bootstrap;
  private readonly audio: HTMLAudioElement;
  private readonly callbacks: Callbacks;

  constructor(
    config: Bootstrap,
    audio: HTMLAudioElement,
    callbacks: Callbacks,
  ) {
    this.config = config;
    this.audio = audio;
    this.callbacks = callbacks;
  }

  private current(context: Context): boolean {
    return this.context === context && !context.closing;
  }

  async start(scenarioId: string): Promise<void> {
    if (this.context) return;
    const context: Context = {
      abort: new AbortController(),
      closing: false,
      videoBusy: false,
    };
    this.context = context;
    this.callbacks.state(
      "permission",
      "Allow microphone access to begin. Camera sharing is separate.",
    );
    try {
      if (
        !window.isSecureContext ||
        !navigator.mediaDevices?.getUserMedia ||
        !window.RTCPeerConnection
      ) {
        throw new Error("Use a WebRTC-capable browser on HTTPS or localhost.");
      }
      const microphone = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (!this.current(context)) {
        microphone.getTracks().forEach((track) => track.stop());
        return;
      }
      context.microphone = microphone;
      const peer = new RTCPeerConnection();
      context.peer = peer;
      for (const track of microphone.getAudioTracks()) {
        peer.addTrack(track, microphone);
        track.onended = () => {
          if (this.current(context))
            this.fail(
              context,
              "The microphone was disconnected. Start a new session after reconnecting it.",
            );
        };
      }
      const video = peer.addTransceiver("video", { direction: "sendonly" });
      const codecs = RTCRtpSender.getCapabilities("video")?.codecs.filter(
        (codec) => codec.mimeType.toLowerCase() === "video/h264",
      );
      if (!codecs?.length)
        throw new Error(
          "This browser does not support the H.264 video codec required for live video.",
        );
      video.setCodecPreferences(codecs);
      context.videoSender = video.sender;
      const channel = peer.createDataChannel("oai-events");
      context.channel = channel;
      channel.onmessage = ({ data }: MessageEvent<string>) => {
        if (this.context !== context) return;
        try {
          const event: unknown = JSON.parse(data);
          if (!isRecord(event)) return;
          if (event.type === "session.started" && this.current(context)) {
            clearTimeout(context.timeout);
            this.callbacks.state(
              "active",
              "Connected. Speak naturally, or share your camera.",
            );
          }
          if (event.type === "session.closed") {
            const seconds =
              isRecord(event.usage) && typeof event.usage.seconds === "number"
                ? event.usage.seconds
                : undefined;
            this.finish(context, true, seconds);
            return;
          }
          if (event.type === "error")
            this.callbacks.notice({
              type: "error",
              message:
                "Azure rejected a session command. Check the server status and restart if needed.",
            });
          this.callbacks.event(event);
        } catch {
          this.callbacks.notice({
            type: "error",
            message: "A malformed Live event was received.",
          });
        }
      };
      channel.onclose = () => {
        if (this.current(context))
          this.fail(context, "The Live event channel disconnected.");
      };
      channel.onerror = () => {
        if (this.current(context))
          this.fail(context, "The Live event channel failed.");
      };
      peer.ontrack = ({ streams, track }) => {
        if (!this.current(context)) return;
        this.audio.srcObject = streams[0] ?? new MediaStream([track]);
        void this.audio.play().catch(() =>
          this.callbacks.notice({
            type: "info",
            message:
              "Your browser blocked audio autoplay. Press Play in the audio controls.",
          }),
        );
      };
      peer.onconnectionstatechange = () => {
        if (!this.current(context)) return;
        if (peer.connectionState === "failed")
          this.fail(
            context,
            "The WebRTC media connection failed. Check your network and restart.",
          );
        if (peer.connectionState === "disconnected") {
          clearTimeout(context.disconnected);
          context.disconnected = setTimeout(
            () => this.fail(context, "The media connection was lost."),
            5000,
          );
        }
        if (peer.connectionState === "connected")
          clearTimeout(context.disconnected);
      };
      this.callbacks.state(
        "connecting",
        "Connecting to Azure GPT-Live over WebRTC...",
      );
      await peer.setLocalDescription(await peer.createOffer());
      await this.gatherIce(context, peer);
      if (!this.current(context)) return;
      const result = await api<{ id: string; sdp: string }>("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenarioId, sdp: peer.localDescription?.sdp }),
        signal: AbortSignal.any([
          context.abort.signal,
          AbortSignal.timeout(this.config.connectTimeoutMs + 15000),
        ]),
      });
      context.id = result.id;
      if (!this.current(context)) {
        void this.closeRemote(context);
        return;
      }
      context.events = new EventSource(`/api/sessions/${result.id}/events`);
      context.events.onmessage = ({ data }: MessageEvent<string>) => {
        if (this.context !== context) return;
        try {
          const notice: unknown = JSON.parse(data);
          if (!isRecord(notice) || typeof notice.message !== "string")
            throw new Error("Invalid notice");
          if (notice.type === "closed") {
            this.callbacks.notice({
              type: "closed",
              message: notice.message,
              confirmed: notice.confirmed === true,
              seconds:
                typeof notice.seconds === "number" ? notice.seconds : undefined,
            });
            this.finish(
              context,
              notice.confirmed === true,
              typeof notice.seconds === "number" ? notice.seconds : undefined,
            );
          } else if (
            notice.type === "tool" ||
            notice.type === "error" ||
            notice.type === "info"
          ) {
            this.callbacks.notice({
              type: notice.type,
              message: notice.message,
            });
          } else if (notice.type === "scenario") {
            if (this.current(context))
              this.callbacks.scenarioEvent?.(notice.event);
          }
        } catch {
          this.callbacks.notice({
            type: "error",
            message: "The server sent an invalid session notice.",
          });
        }
      };
      context.events.onerror = () => {
        if (this.current(context))
          this.fail(
            context,
            "The server control connection was lost. Restart to restore tool access.",
          );
      };
      context.heartbeat = setInterval(() => {
        if (!this.current(context)) return;
        void api(`/api/sessions/${result.id}/heartbeat`, {
          method: "POST",
        }).catch((error: unknown) => {
          if (this.current(context))
            this.fail(
              context,
              error instanceof Error
                ? error.message
                : "The session lease expired.",
            );
        });
      }, 15000);
      context.timeout = setTimeout(
        () =>
          this.fail(
            context,
            "Azure did not start the session in time. Check deployment access and media connectivity.",
          ),
        this.config.connectTimeoutMs,
      );
      await peer.setRemoteDescription({ type: "answer", sdp: result.sdp });
    } catch (error) {
      if (this.current(context))
        this.fail(
          context,
          error instanceof Error
            ? error.message
            : "Could not start the Live session.",
        );
    }
  }

  private async gatherIce(
    context: Context,
    peer: RTCPeerConnection,
  ): Promise<void> {
    if (peer.iceGatheringState === "complete") return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        peer.removeEventListener("icegatheringstatechange", changed);
        context.abort.signal.removeEventListener("abort", aborted);
      };
      const changed = () => {
        if (peer.iceGatheringState === "complete") {
          cleanup();
          resolve();
        }
      };
      const aborted = () => {
        cleanup();
        reject(new Error("Connection cancelled."));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            "ICE gathering timed out. Check browser/network permissions.",
          ),
        );
      }, 10000);
      peer.addEventListener("icegatheringstatechange", changed);
      context.abort.signal.addEventListener("abort", aborted, { once: true });
    });
  }

  async toggleCamera(facing: string, switching = false): Promise<void> {
    const context = this.context;
    if (
      !context ||
      !this.current(context) ||
      context.channel?.readyState !== "open" ||
      context.videoBusy
    )
      return;
    context.videoBusy = true;
    const wasSharing = !!context.camera;
    try {
      if (context.camera) {
        await this.stopCamera(context);
        if (!switching || !this.current(context)) return;
      } else if (switching) {
        return;
      }
      if (
        facing &&
        !navigator.mediaDevices.getSupportedConstraints().facingMode
      )
        throw new Error("This browser cannot select a front or back camera.");
      const camera = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 15, max: 30 },
          ...(facing ? { facingMode: { exact: facing } } : {}),
        },
        audio: false,
      });
      if (!this.current(context)) {
        camera.getTracks().forEach((track) => track.stop());
        return;
      }
      const track = camera.getVideoTracks()[0];
      if (!track || !context.videoSender) {
        camera.getTracks().forEach((entry) => entry.stop());
        throw new Error("No camera track is available.");
      }
      try {
        await context.videoSender.replaceTrack(track);
      } catch (error) {
        camera.getTracks().forEach((entry) => entry.stop());
        throw error;
      }
      if (!this.current(context)) {
        camera.getTracks().forEach((entry) => entry.stop());
        return;
      }
      context.camera = camera;
      track.onended = () => {
        if (this.current(context) && context.camera === camera) {
          this.callbacks.notice({
            type: "error",
            message:
              "Camera capture ended. Voice remains connected; share the camera again to resume video.",
          });
          void this.stopCamera(context).catch(() =>
            this.callbacks.notice({
              type: "error",
              message:
                "Camera stopped, but its context update failed. Restart before asking about the current view.",
            }),
          );
        }
      };
      this.callbacks.preview(camera);
      try {
        this.send(context, {
          type: "session.instructions.append",
          delegation_id: null,
          content:
            "Camera sharing has started. Use new frames to describe the current view. Do not announce this change.",
        });
      } catch {
        this.callbacks.notice({
          type: "error",
          message:
            "Camera is sharing, but its context update failed. Restart before asking about the current view.",
        });
      }
    } catch (error) {
      if (this.current(context))
        this.callbacks.notice({
          type: "error",
          message: `Camera ${switching ? "switch" : wasSharing ? "stop" : "access"} failed. Camera is off; voice remains available. ${
            error instanceof Error ? error.message : "Try another camera."
          }`,
        });
    } finally {
      context.videoBusy = false;
    }
  }

  private async stopCamera(context: Context): Promise<void> {
    const camera = context.camera;
    context.camera = undefined;
    camera?.getTracks().forEach((track) => track.stop());
    this.callbacks.preview(null);
    await context.videoSender?.replaceTrack(null);
    if (!this.current(context)) return;
    this.send(context, {
      type: "session.instructions.append",
      delegation_id: null,
      content:
        "The camera is now off. Treat earlier images as history. If asked what is visible now, say you have no live view. Do not announce this change.",
    });
  }

  toggleMute(): void {
    const context = this.context;
    const track = context?.microphone?.getAudioTracks()[0];
    if (!context || !track || !this.current(context)) return;
    track.enabled = !track.enabled;
    this.callbacks.muted(!track.enabled);
    this.send(context, {
      type: track.enabled
        ? "session.input_audio.unmute"
        : "session.input_audio.mute",
    });
  }

  async provideCapture(requestId: string, image: Blob | null): Promise<void> {
    const context = this.context;
    if (!context?.id || !this.current(context))
      throw new Error("The session is no longer active.");
    if (!/^[a-f0-9-]{36}$/.test(requestId))
      throw new Error("The image request is invalid.");
    await api(`/api/sessions/${context.id}/captures/${requestId}`, {
      method: image ? "POST" : "DELETE",
      ...(image
        ? { headers: { "Content-Type": "image/jpeg" }, body: image }
        : {}),
      signal: context.abort.signal,
    });
  }

  private send(context: Context, event: Record<string, unknown>): void {
    if (context.channel?.readyState !== "open")
      throw new Error("The Live data channel is not open.");
    context.channel.send(
      JSON.stringify({ ...event, event_id: crypto.randomUUID() }),
    );
  }

  async stop(): Promise<void> {
    const context = this.context;
    if (!context) return;
    if (context.closePromise) return context.closePromise;
    context.closePromise = new Promise((resolve) => {
      context.resolveClose = resolve;
    });
    context.closing = true;
    this.callbacks.state(
      "closing",
      "Capture stopped. Finalizing the Azure session...",
    );
    this.stopCapture(context);
    context.abort.abort();
    clearTimeout(context.timeout);
    clearInterval(context.heartbeat);
    if (!context.id) this.finish(context, false);
    else {
      context.timeout = setTimeout(
        () => this.finish(context, false),
        this.config.closeTimeoutMs + 2000,
      );
      void this.closeRemote(context).catch(() => this.finish(context, false));
    }
    return context.closePromise;
  }

  private async closeRemote(context: Context): Promise<void> {
    if (context.id)
      await api(`/api/sessions/${context.id}/close`, {
        method: "POST",
        keepalive: true,
      });
  }

  private stopCapture(context: Context): void {
    context.microphone?.getTracks().forEach((track) => track.stop());
    context.camera?.getTracks().forEach((track) => track.stop());
    context.camera = undefined;
    this.callbacks.preview(null);
    this.callbacks.muted(false);
    this.audio.pause();
    this.audio.srcObject = null;
  }

  private finish(context: Context, confirmed: boolean, seconds?: number): void {
    if (this.context !== context) return;
    context.closing = true;
    this.stopCapture(context);
    clearTimeout(context.timeout);
    clearTimeout(context.disconnected);
    clearInterval(context.heartbeat);
    context.abort.abort();
    context.events?.close();
    context.channel?.close();
    context.peer?.close();
    this.context = undefined;
    this.callbacks.state(
      confirmed ? "closed" : "incomplete",
      confirmed
        ? `Session ended.${seconds === undefined ? "" : ` Azure session usage: ${seconds} seconds.`}`
        : "Session ended locally. Final Azure usage is unconfirmed.",
    );
    context.resolveClose?.();
  }

  private fail(context: Context, message: string): void {
    if (!this.current(context)) return;
    this.callbacks.notice({ type: "error", message });
    void this.stop().then(() => {
      if (!this.context) this.callbacks.state("failed", message);
    });
  }

  unload(): void {
    const context = this.context;
    if (!context) return;
    context.closing = true;
    this.stopCapture(context);
    if (context.id) navigator.sendBeacon(`/api/sessions/${context.id}/close`);
    context.peer?.close();
  }
}
