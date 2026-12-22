import "./style.css";
import { api, LiveSession } from "./live-session.ts";
import { Transcripts } from "./transcripts.ts";
import type { Bootstrap, SessionState } from "../shared/contracts.ts";

function element<T extends HTMLElement>(id: string): T {
  const value = document.getElementById(id);
  if (!value) throw new Error(`Missing UI element: ${id}`);
  return value as T;
}

const start = element<HTMLButtonElement>("start");
const end = element<HTMLButtonElement>("end");
const mute = element<HTMLButtonElement>("mute");
const camera = element<HTMLButtonElement>("camera");
const scenario = element<HTMLSelectElement>("scenario");
const error = element("error");
const preview = element<HTMLVideoElement>("preview");
const captions = element("captions");
let transcripts = new Transcripts();
let activeSince: number | undefined;
let session: LiveSession | undefined;
let state: SessionState = "idle";

function showError(message: string): void {
  error.textContent = message;
  error.hidden = false;
}

function renderCaptions(): void {
  const nearBottom =
    captions.scrollHeight - captions.scrollTop - captions.clientHeight < 100;
  const nodes = transcripts.captions().map((caption) => {
    const bubble = document.createElement("article");
    bubble.className = `caption ${caption.speaker}`;
    const label = document.createElement("span");
    label.textContent = caption.speaker === "user" ? "YOU" : "LIVE AGENT";
    const text = document.createElement("p");
    text.textContent = caption.text;
    bubble.append(label, text);
    return bubble;
  });
  captions.replaceChildren(...nodes);
  if (nearBottom) captions.scrollTop = captions.scrollHeight;
}

function updateState(next: SessionState, message: string): void {
  state = next;
  const active = next === "active";
  const busy = ["active", "connecting", "permission", "closing"].includes(next);
  start.disabled = busy;
  end.disabled = !busy || next === "closing";
  camera.disabled = !active;
  mute.disabled = !active;
  scenario.disabled = busy;
  element("status").textContent = message;
  const connection = element("connection");
  connection.dataset.state = next;
  connection.lastElementChild!.textContent = {
    idle: "Ready when you are",
    permission: "Microphone permission",
    connecting: "Connecting",
    active: "Live session",
    closing: "Finishing",
    closed: "Session ended",
    incomplete: "Finalization unconfirmed",
    failed: "Connection issue",
  }[next];
  if (active && !activeSince) activeSince = Date.now();
  if (!busy) activeSince = undefined;
}

setInterval(() => {
  if (!activeSince) return;
  const seconds = Math.floor((Date.now() - activeSince) / 1000);
  element("duration").textContent =
    `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}, 1000);

try {
  const config = await api<Bootstrap>("/api/bootstrap");
  scenario.replaceChildren(
    ...config.scenarios.map((entry) => new Option(entry.title, entry.id)),
  );
  scenario.disabled = false;
  const selectScenario = () => {
    const selected = config.scenarios.find(
      (entry) => entry.id === scenario.value,
    );
    if (!selected) return;
    element("scenario-description").textContent = selected.description;
    element("suggestions").replaceChildren(
      ...selected.suggestions.map((text) => {
        const item = document.createElement("li");
        item.textContent = `"${text}"`;
        return item;
      }),
    );
  };
  selectScenario();
  scenario.onchange = selectScenario;
  element("model").textContent = `${config.model} / ${config.voice}`;
  session = new LiveSession(config, element<HTMLAudioElement>("audio"), {
    state: updateState,
    event: (event) => {
      if (transcripts.append(event)) renderCaptions();
    },
    notice: (notice) => {
      if (notice.type === "tool") element("tool").textContent = notice.message;
      if (notice.type === "error") showError(notice.message);
      if (notice.type === "info")
        element("status").textContent = notice.message;
    },
    preview: (stream) => {
      preview.srcObject = stream;
      preview.hidden = !stream;
      element("camera-placeholder").hidden = !!stream;
      camera.textContent = stream ? "Stop camera" : "Share camera";
      camera.setAttribute("aria-pressed", String(!!stream));
      element("camera-status").textContent = stream
        ? "Sharing camera"
        : "Camera off";
    },
    muted: (muted) => {
      mute.textContent = muted ? "Unmute mic" : "Mute mic";
      mute.setAttribute("aria-pressed", String(muted));
    },
  });
  start.onclick = () => {
    error.hidden = true;
    transcripts = new Transcripts();
    renderCaptions();
    element("tool").textContent =
      "No tools called yet. Try asking about Bengaluru's temperature.";
    element("duration").textContent = "00:00";
    void session?.start(scenario.value);
  };
  end.onclick = () => {
    void session?.stop();
  };
  mute.onclick = () => {
    try {
      session?.toggleMute();
    } catch (reason) {
      showError(
        reason instanceof Error ? reason.message : "Microphone control failed.",
      );
    }
  };
  camera.onclick = () => {
    void session?.toggleCamera();
  };
  window.addEventListener("pagehide", () => session?.unload());
  updateState(
    "idle",
    "Ready. Start with audio, then share your camera when you choose.",
  );
} catch (reason) {
  showError(
    reason instanceof Error ? reason.message : "Could not load the app.",
  );
  updateState(
    "failed",
    "App configuration could not be loaded. Check the local server and reload.",
  );
  start.disabled = true;
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state === "active")
    element("status").textContent =
      "Connected. Microphone and shared camera remain under your control.";
});
