import "./style.css";
import { api, LiveSession } from "./live-session.ts";
import { Transcripts } from "./transcripts.ts";
import type {
  Bootstrap,
  ScenarioSummary,
  SessionState,
} from "../shared/contracts.ts";
import {
  createScenarioPage,
  createScenarioView,
  hasScenarioPage,
  type ScenarioView,
} from "./scenario-views.ts";

function element<T extends HTMLElement>(id: string): T {
  const value = document.getElementById(id);
  if (!value) throw new Error(`Missing UI element: ${id}`);
  return value as T;
}

const start = element<HTMLButtonElement>("start");
const end = element<HTMLButtonElement>("end");
const mute = element<HTMLButtonElement>("mute");
const camera = element<HTMLButtonElement>("camera");
const cameraFacing = element<HTMLSelectElement>("camera-facing");
const error = element("error");
const preview = element<HTMLVideoElement>("preview");
const captions = element("captions");
const emptyCaptions = [...captions.childNodes].map((node) =>
  node.cloneNode(true),
);
const landing = element("landing");
const experience = element("experience");
const scenarioPage = element("scenario-page");
const workspace = element("shared-workspace");
const scenarioContent = element("scenario-content");
workspace.hidden = true;
let transcripts = new Transcripts();
let activeSince: number | undefined;
let session: LiveSession | undefined;
let state: SessionState = "idle";
let scenarioView: ScenarioView | undefined;
let selectedScenarioId: string | undefined;
let generation = 0;
let navigating = false;
let summaries: ScenarioSummary[] = [];
let closingOutcome: SessionState | undefined;

function sessionBusy(): boolean {
  return ["active", "connecting", "permission", "closing"].includes(state);
}

function showError(message: string): void {
  error.textContent = message;
  error.hidden = false;
}

function clearMediaIndicators(): void {
  preview.srcObject = null;
  preview.hidden = true;
  element("camera-placeholder").hidden = false;
  element("camera-status").textContent = "Camera off";
  camera.textContent = "Share camera";
  camera.setAttribute("aria-pressed", "false");
  mute.textContent = "Mute mic";
  mute.setAttribute("aria-pressed", "false");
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

function resetConversation(summary?: ScenarioSummary): void {
  transcripts = new Transcripts();
  captions.replaceChildren(
    ...emptyCaptions.map((node) => node.cloneNode(true)),
  );
  const suggestions = captions.querySelector("#suggestions");
  suggestions?.replaceChildren(
    ...(summary?.suggestions ?? []).map((text) => {
      const item = document.createElement("li");
      item.textContent = `"${text}"`;
      return item;
    }),
  );
  element("tool").textContent = "No tools called yet. Try an example question.";
  element("duration").textContent = "00:00";
  error.hidden = true;
}

function updateState(next: SessionState, message: string): void {
  state = next;
  if (["closing", "closed", "incomplete", "failed"].includes(next))
    scenarioView?.reset();
  const active = next === "active";
  const busy = sessionBusy();
  start.disabled = busy || navigating;
  end.disabled = !busy || next === "closing" || navigating;
  camera.disabled = !active || navigating;
  cameraFacing.disabled = !active || navigating;
  mute.disabled = !active || navigating;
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

function routeFor(id?: string): string {
  return id ? `#/scenarios/${id}` : "#/";
}

function routeId(): string | undefined | null {
  const hash = window.location.hash;
  if (!hash || hash === "#/") return undefined;
  const match = /^#\/scenarios\/([a-z0-9-]+)$/.exec(hash);
  return match?.[1] ?? null;
}

function installSession(config: Bootstrap, current: number): void {
  const isCurrent = () => generation === current;
  session = new LiveSession(config, element<HTMLAudioElement>("audio"), {
    state: (next, message) => {
      if (isCurrent()) updateState(next, message);
      else if (navigating && current === generation - 1) closingOutcome = next;
    },
    event: (event) => {
      if (!isCurrent()) return;
      scenarioView?.handleLiveEvent?.(event);
      if (transcripts.append(event)) renderCaptions();
    },
    notice: (notice) => {
      if (!isCurrent()) return;
      if (notice.type === "tool") element("tool").textContent = notice.message;
      if (notice.type === "error") showError(notice.message);
      if (notice.type === "info")
        element("status").textContent = notice.message;
    },
    preview: (stream) => {
      if (!isCurrent()) return;
      preview.srcObject = stream;
      preview.hidden = !stream;
      scenarioView?.cameraChanged();
      element("camera-placeholder").hidden = !!stream;
      camera.textContent = stream ? "Stop camera" : "Share camera";
      camera.setAttribute("aria-pressed", String(!!stream));
      element("camera-status").textContent = stream
        ? "Sharing camera"
        : "Camera off";
    },
    muted: (muted) => {
      if (!isCurrent()) return;
      mute.textContent = muted ? "Unmute mic" : "Mute mic";
      mute.setAttribute("aria-pressed", String(muted));
    },
    scenarioEvent: (event) => {
      if (isCurrent() && state === "active") scenarioView?.handleEvent(event);
    },
  });
}

try {
  const config = await api<Bootstrap>("/api/bootstrap");
  summaries = config.scenarios.filter((entry) => hasScenarioPage(entry.id));
  const list = element("scenario-list");
  list.replaceChildren(
    ...summaries.map((entry) => {
      const card = document.createElement("article");
      card.className = "landing-card";
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = entry.title;
      button.onclick = () => void navigate(entry.id);
      const description = document.createElement("p");
      description.textContent = entry.description;
      card.append(button, description);
      return card;
    }),
  );
  if (!summaries.length) list.textContent = "No experiences are available.";

  async function navigate(
    requested: string | undefined | null,
    fromHistory = false,
  ): Promise<void> {
    if (navigating) {
      history.replaceState(null, "", routeFor(selectedScenarioId));
      return;
    }
    const summary = summaries.find((entry) => entry.id === requested);
    const invalid = requested !== undefined && !summary;
    const nextId = summary?.id;
    if (nextId === selectedScenarioId && !invalid) return;
    if (
      sessionBusy() &&
      !window.confirm("Leave this experience and end the current session?")
    ) {
      if (fromHistory)
        history.replaceState(null, "", routeFor(selectedScenarioId));
      return;
    }
    navigating = true;
    const previousSession = session;
    closingOutcome = undefined;
    ++generation;
    scenarioView?.reset();
    scenarioView = undefined;
    if (sessionBusy()) {
      updateState(
        "closing",
        "Capture stopped. Finalizing the session before navigation...",
      );
      const closing = previousSession?.stop();
      clearMediaIndicators();
      await closing;
    }
    session = undefined;
    scenarioContent.replaceChildren();
    scenarioContent.removeAttribute("aria-labelledby");
    scenarioContent.removeAttribute("aria-busy");
    scenarioContent.hidden = true;
    clearMediaIndicators();
    cameraFacing.value = "";
    selectedScenarioId = nextId;
    experience.append(workspace, scenarioContent);
    resetConversation(summary);
    scenarioPage.replaceChildren();
    workspace.hidden = !summary;
    landing.hidden = !!summary;
    experience.hidden = !summary;
    navigating = false;
    updateState(
      "idle",
      "Ready. Start with audio, then share your camera when you choose.",
    );
    if (summary) {
      const current = generation;
      scenarioView = createScenarioView(summary.id, {
        container: scenarioContent,
        preview,
        provideCapture: async (id, image) => {
          if (!session || state !== "active" || generation !== current)
            throw new Error("This image search is no longer active.");
          await session.provideCapture(id, image);
        },
      });
      scenarioContent.hidden = !scenarioView;
      const disclosure = element("camera-disclosure");
      disclosure.textContent = scenarioView?.cameraDisclosure ?? "";
      disclosure.hidden = !scenarioView?.cameraDisclosure;
      const page = createScenarioPage(summary.id, {
        summary,
        workspace,
        content: scenarioContent,
      });
      if (page) scenarioPage.replaceChildren(page);
      installSession(config, current);
      page?.querySelector<HTMLElement>("h1")?.focus();
    } else {
      element("landing-heading").focus();
    }
    if (fromHistory || invalid)
      history.replaceState(null, "", routeFor(nextId));
    else history.pushState(null, "", routeFor(nextId));
    const navigationStatus = element("navigation-status");
    navigationStatus.hidden = closingOutcome !== "incomplete";
    navigationStatus.textContent = navigationStatus.hidden
      ? ""
      : "The previous session ended locally; final Azure usage is unconfirmed.";
    if (invalid) showError("That experience is not available.");
  }

  start.onclick = () => {
    if (sessionBusy() || navigating || !selectedScenarioId) return;
    scenarioView?.reset();
    resetConversation(
      summaries.find((entry) => entry.id === selectedScenarioId),
    );
    renderCaptions();
    void session?.start(selectedScenarioId);
  };
  end.onclick = () => {
    scenarioView?.reset();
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
  async function changeCamera(switching: boolean): Promise<void> {
    const current = generation;
    camera.disabled = true;
    cameraFacing.disabled = true;
    try {
      await session?.toggleCamera(cameraFacing.value, switching);
    } finally {
      if (current === generation) {
        camera.disabled = state !== "active" || navigating;
        cameraFacing.disabled = state !== "active" || navigating;
      }
    }
  }
  camera.onclick = () => void changeCamera(false);
  cameraFacing.onchange = () => void changeCamera(true);
  element("back").onclick = () => void navigate(undefined);
  element("home").onclick = (event) => {
    event.preventDefault();
    void navigate(undefined);
  };
  window.addEventListener("hashchange", () => void navigate(routeId(), true));
  window.addEventListener("beforeunload", (event) => {
    if (sessionBusy()) event.preventDefault();
  });
  window.addEventListener("pagehide", () => {
    ++generation;
    scenarioView?.reset();
    session?.unload();
    session = undefined;
    state = "idle";
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void navigate(undefined, true);
  });
  updateState(
    "idle",
    "Ready. Start with audio, then share your camera when you choose.",
  );
  const initialRoute = routeId();
  if (initialRoute !== undefined) await navigate(initialRoute, true);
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
