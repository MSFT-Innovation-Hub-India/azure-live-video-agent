# Solution design

**Status:** The base live-questions slice and Frankfurter exchange-rate tool are implemented locally and verified against Azure using synthetic speech. Future multi-scenario/production acceptance gates remain open. See [README](../README.md) for actual implementation scope.
**Inputs:** [requirements](requirements.md), [functional specification](functional-requirements.md), [NFRs](non-functional-requirements.md), [architecture](solution-architecture.md), and the supplied GPT-Live screenshot (OpenAI's getting-started page showing full-duplex conversation, video input and Responses delegation). OpenAI examples illustrate concepts; Azure's GPT-Live contract governs the actual Azure implementation.

## 1. Design criteria

| Criterion | Design consequence |
|---|---|
| WebRTC, not WebSockets for media | A single browser-to-Azure peer carries incoming microphone, outgoing speech and optional incoming camera; data channel carries events. Server HTTPS is for setup. Optional server-side WebSocket is restricted to control/events, not media. |
| Native full duplex | Input capture, playback, caption assembly and tool work are independent, concurrent paths. No conventional STT → LLM → TTS turn barrier; do not pause capture merely because the model speaks. |
| Live visual context | Video is opt-in and send-only; local preview shows what is shared. GPT-Live may miss fast frames or small details. Explicitly mark camera-off context as historical. No generated video is promised. |
| Isolation and extensibility | Generic runtime depends on stable scenario contracts, never on a specific scenario's prompts, business schemas or handler implementations. Authorize scenario and tool on the server. |
| Security and privacy | Managed identity/Entra on trusted backend, least privilege and default-deny tools; explicit confirmation for writes. Camera off by default, no recording/persistent captions by default. |
| Declarative behavior | Validate versioned manifests and settings; startup-only changes apply on a new session. Configuration cannot override security, execute arbitrary code or make an unsupported model capability exist. |
| Observable, resilient experience | Show lifecycle, device and task state; fail visibly, bound cleanup and keep final usage distinct from estimates. |

## 2. Session and media lifecycle

### 2.1 State model

Use explicit application states: `idle → requesting-permission → connecting → active → closing → closed`. Permission/connection/transport failures enter `failed`; a bounded close that lacks confirmation enters `closed-incomplete`. A switch is `active → closing → connecting → active` for a **new** scenario/session; it is not an in-place trust-context mutation. Guard state transitions with a unique generation ID; ignore stale asynchronous events from prior generations.

The UI indicates progress, supports cancel during connection, and never enables a second overlapping start. On cancellation after a remote create succeeded, attempt to close the orphan by its server-owned ID. All cleanup paths are idempotent.

### 2.2 Establishment and camera control

1. Authenticate the user; retrieve approved scenario summaries. On explicit start, request microphone capture in a secure context (HTTPS or localhost); handle denial and missing devices.
2. Create `RTCPeerConnection`, add microphone audio, a **send-only video transceiver before `createOffer()`**, and the provider data channel before the offer. Register all event handlers early. Gather ICE per the applicable Azure contract. Negotiate H.264 video as documented in the [OpenAI Live WebRTC guide](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live#share-video); verify the answer and actual Azure deployment support.
3. Send SDP offer, scenario ID and a fresh application correlation ID to a same-origin authenticated backend endpoint. Do not send browser-supplied prompts, tool definitions or Azure credentials as authoritative inputs.
4. Backend validates user, scenario, payload, configuration and deployment; obtains an Entra token using managed identity in Azure or developer identity locally; sends the offer and trusted session config to Azure `POST /openai/v1/live/sessions`. Resolve the actual resource endpoint rather than constructing it from the supplied resource-style URL. Azure's example uses token scope `https://cognitiveservices.azure.com/.default`; verify current API/identity configuration before coding. Set `session.model` to the Azure deployment name.
5. Backend retains the provider session ID for its own correlation, returns the answer without caching, and optionally attaches the control sideband. Browser applies answer and waits for `session.started`; handle provider errors even after ready. Do **not** send a second `session.start` for an HTTP-created WebRTC session.
6. On separate camera user action, request video permission; use the pre-negotiated sender's `replaceTrack(videoTrack)`, show that track locally and clearly mark it shared. To stop: replace with null, stop capture, clear preview and signal camera-off context. Audio continues. On resume, request/attach a live track and signal new frames. Handle device loss and browser track `ended`. If video was not negotiated or rejected, explain that a new session is required.
7. Audio and video use WebRTC media tracks; do not send `session.input_audio.append` or expect output audio chunks on the data channel. Audio playback may require a user gesture when autoplay is blocked.

The shared camera control offers browser-default, front and back facing
selection. A change while sharing stops the old capture before requesting the
selected facing, accommodating devices that cannot open both cameras at once.
The replacement uses the existing video sender without restarting audio. If
selection or capture fails, the camera remains off and the user can choose
another option; a request completing after session close is stopped.

The prompt for sharing-off should say earlier images are historical and there is no current view. This is a behavioral aid, **not** a data deletion guarantee: previously shared frames and buffered frames may remain in context or in delegated work.

### 2.3 Stop, failure and switching

On explicit end or switch, immediately stop local microphone and camera tracks and clear preview so capture stops even if the network is unavailable. Send `session.close` over a still-open event channel, keep the data channel/peer alive for a bounded finalization window, and wait for `session.closed` before closing transport; whether stopped media permits service drain must be validated against Azure. If the event is missing or transport fails, mark usage/finalization unconfirmed, close locally and request server-side cleanup when feasible. Do not retain open capture while waiting. A browser unload is best-effort; backend timeout/reaper must not rely on it.

On switch: stop accepting A tasks; cancel where safe or quarantine completion under A's generation; close A with a bounded timeout; clear A's captions, preview and state; authorize and start B. Do not carry conversation history by default. Define device re-acquisition and user gestures per browser policy, and communicate the brief reconnect. No A result, delayed event or in-flight side effect can be represented as belonging to B. A side effect already committed before cancellation must be reconciled and reported under A, not claimed undone.

## 3. Captions and playback

- Process `session.input_transcript.delta` and `session.output_transcript.delta` separately. Append the exact text fragments in order per speaker, preserving whitespace and timeline `start_ms`/`end_ms`; deltas may interleave and are not authoritative turn-complete events.
- Group into display bubbles using a documented UI heuristic, not as evidence of actual turn boundaries. Use interval/order handling for delayed events, bounded memory and per-session generation IDs.
- Assistant transcript is **generated spoken content**, not proof of what reached the speakers. Playback can lag, be blocked, be interrupted or omit content. Do not merge delegated backend output into spoken captions until corresponding Live output transcript arrives.
- Show captions as approximate and potentially inaccurate; use accessible live regions without overwhelming screen readers. If transcript events fail, keep audio functional and indicate captions are unavailable.
- Native Live transcript deltas are the default. `gpt-live-transcribe` is a distinct optional transcription-only service/session; do not configure it as the `gpt-live-1.2` conversational model or assume it is a switch inside Live. If needed, separately design media duplication, Azure availability, consent, data handling, timing alignment and failure/cost policy. [Azure model overview](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio) lists it as a transcription model.

## 4. Scenario extension contract

### 4.1 Ownership

| Shared reusable modules | Scenario-specific modules |
|---|---|
| Landing page, reusable WebRTC transport, media controls, playback and caption state | Page layout, name, description, prompt and optional visual instructions |
| Server session broker, identity, authorization, event router, lifecycle and telemetry | Approved delegation deployment/settings and domain policy |
| Registry validation, tool dispatcher, schemas, common timeouts/idempotency and audit interfaces | Tool definitions and handlers, dependencies, input/output schemas, confirmations, fixtures and tests |
| Error mapping, standardized status and accessibility | Domain-specific interpretation and escalation |

Dependency direction is `scenario → shared contracts`, never `shared media → scenario`. Scenarios are trusted versioned build/deployment artifacts, not arbitrary scripts uploaded by a browser user. A registry binds a stable ID/version to its reviewed manifest and server-side handlers. The client sees only safe summary metadata.

The browser uses a generic scenario landing page and routes to a trusted
registered scenario-owned page *before* starting a session. Each page
may compose the reusable preview, controls, captions, media/session client and
error components in its own layout; it does not duplicate or fork the WebRTC
runtime. A route is selected from a static build-time registry, and the server
independently authorizes the scenario and tools. Navigating away during a
session must confirm the exit, stop capture, close the old session and suppress
late events before opening another scenario. Direct links and unknown scenario
IDs require the same validation. The registered shopping view owns its result
and capture UI; Live questions does not mount it. This registry is reviewed
application code, not a server-provided module URL or a plugin sandbox.

### 4.2 Authoring a scenario

1. Choose a stable unique ID and add a versioned manifest, short conversation instructions, delegation instructions and explicit camera-off/uncertainty behavior.
2. Declare scenario-owned functions using strict input/output schemas; implement handlers behind the shared tool interface. Define permissions, whether each operation changes state, confirmation requirements, timeout and idempotency/reconciliation policy.
3. Register through the trusted server registry and supply an isolated synthetic fixture. Reject duplicate IDs, unknown handlers/fields and unsafe overrides at validation/startup.
4. Add unit tests for handler validation, negative authorization, error and side-effect paths; add contract tests proving another scenario cannot invoke the tool. Add representative voice/video and prompt-injection evaluations.
5. Configure a supported Azure deployment/voice; run the integration acceptance checks and document domain-specific limitations. No edits to shared media, caption or session modules should be necessary.

Suggested initial sample scenarios: `device-help` with `lookup_device_guide` and `product-explorer` with `lookup_product`; use only synthetic, read-only data until actual integrations are approved.

### 4.3 Exchange-rate tool contract

The live-questions scenario's tool is `get_exchange_rate`. It accepts `base_currency` and `quote_currency`, each a validated uppercase three-letter currency code. For example, `{ "base_currency": "USD", "quote_currency": "INR" }` requests the latest available rate for one US dollar in Indian rupees.

The trusted Node.js handler calls Frankfurter's [public v2 API](https://frankfurter.dev/) endpoint, `https://api.frankfurter.dev/v2/rate/{base}/{quote}`, over HTTPS. Its tool result contains `base`, `quote`, `rate`, `date` and `source` (identifying Frankfurter). The `date` is the date supplied by the reference-rate service; the `rate` is not a live executable trading quote. Frankfurter requires no API key and offers no uptime guarantee. Validate inputs and the external response, and surface unsupported currency pairs, malformed responses, timeouts and service errors without fabricating a rate or silently substituting stale data.

The handler uses a five-second timeout, rejects redirects, bounds response size and validates the returned currency pair. Its Azure Live flow passed a synthetic spoken-question test using the local backend.

## 5. Delegation and tool execution

GPT-Live manages the live conversation; a backend handles complex reasoning and scenario tools. Choose and bind one delegation mode at session creation:

- **Responses delegation:** recommended starting option if Azure deployment supports it. Configure an approved Responses deployment, backend instructions and the scenario's tool definitions. `session.delegation.created` identifies work; `response.event` wraps Responses events. Dispatch by nested event type while retaining `delegation_id`, `response_id` and tool call ID. The application executes custom functions and returns matching results using the documented continuation flow. Hosted tools and model support need separate approval.
- **Client delegation:** use when custom orchestration, context selection or result review is required. `session.delegation.created` contains metadata, not the task text; derive appropriate bounded context from transcript/application state and return results using documented delegation-scoped append events. Transcripts may be incomplete or wrong.

For production tool authority, the trusted server consumes provider events via a supported authenticated server-side attachment, verifies session/user/scenario/generation ownership, validates tool arguments and authorization, obtains confirmation where needed, and dispatches only allowlisted handlers. Never trust a browser assertion that the model requested a tool. Restrict browser event permissions when provider support allows; validate sideband attachment behavior, message ordering and whether client commands can mutate tool settings for the deployed Azure version. If trusted event ownership cannot be assured, block sensitive tools rather than relying on client-side controls.

Use per-call correlation and duplicate detection. Record state as `requested → authorized → running → completed | failed | cancelled | outcome-unknown`; apply deadlines and backpressure. A user interruption does **not** automatically cancel background work. For a correction or scenario switch, decide whether to cancel/finish per tool semantics, quarantine stale results, and reconcile potentially committed writes. Never retry a non-idempotent action blindly or report success before a verified result. Responses updates/settings may validate asynchronously; surface `responses_validation_failed` and runtime failures.

## 6. Declarative configuration

The following is an **application manifest example**, not an Azure API payload or existing file. Azure's adapter maps only verified fields to the provider contract.

```yaml
schemaVersion: 1
scenario:
  id: device-help
  version: "1"
  displayName: Device help
  enabled: true
  instructionsRef: device-help-conversation
  backendInstructionsRef: device-help-backend
  tools:
    - name: lookup_device_guide
      handler: deviceHelp.lookupGuide
      access: read
      timeoutMs: 5000
session:
  modelDeployment: ${AZURE_LIVE_DEPLOYMENT}
  voice: marin
  speechEagerness: medium
  delegation:
    mode: responses
    deployment: ${AZURE_RESPONSES_DEPLOYMENT}
media:
  cameraInitiallyEnabled: false
  allowCamera: true
  transport: webrtc
limits:
  sessionTimeoutSeconds: 900
```

Define and validate an actual schema in implementation. Reject unknown fields, unresolved variables, duplicate scenario/tool IDs, non-allowlisted deployments/voices, unapproved handler references, invalid timeout ranges and any non-WebRTC media setting. Secrets and tokens are never manifest values. Environment-specific deployment names are server-controlled. `speechEagerness` values `low`, `medium`, `high` control reply timing, not speaking speed. Changes to model, voice, speech eagerness and delegation mode require a new session; only provider-documented Responses settings may be updated within that mode. Verify Azure support for every proposed field/version before relying on it.

**Verified Azure baseline difference:** the tested endpoint rejects `session.speech_eagerness`. The implemented `config/communication.json` therefore intentionally omits that proposed setting rather than exposing a control that does not work.

**Environment separation:** `config/communication.json` contains portable defaults,
not resource identifiers. `AZURE_OPENAI_ENDPOINT` is required from ignored local
`.env` or the server environment and is validated before startup. Runtime
deployment overrides use that same boundary. Azure CLI deployment targets are
read separately from ignored `.env.deploy.local`, based on the committed
placeholder template `.env.deploy.example`; they are not browser configuration.
See the [deployment runbook](../docs/deployment.md) for validation and migration.

### Managed identity selection

The current deployment uses a **user-assigned managed identity by choice, not
as an application requirement**. Its client ID is configured in the Container
App's `AZURE_CLIENT_ID` environment variable. The backend reads this value and
passes it to `ManagedIdentityCredential` to select the attached identity.
The client ID is an identifier, not a credential; Azure obtains and rotates
the authentication tokens.

The application can also use a **system-assigned managed identity**. In that
configuration, omit `AZURE_CLIENT_ID`: the backend's `DefaultAzureCredential`
path can use the Container App's system-assigned identity without reading an
identity client ID from an environment variable. Local development continues
to support Azure CLI authentication.

Either identity type needs the appropriate Azure role assignments. Changing
the deployed identity also requires configuring and verifying model access
and registry image-pull authentication; removing the environment variable
alone does not migrate the deployment. The existing infrastructure template
currently configures a user-assigned identity. No identity change is implied
by documenting the alternative.

## 7. Logical interfaces and project layout

Proposed interfaces, independent of language/framework:

| Interface | Contract |
|---|---|
| `ScenarioRegistry` | List safe summaries; resolve enabled authorized ID/version into trusted manifest and handler map. |
| `SessionBroker` | Accept bounded SDP + scenario ID for authenticated user; create provider session; return answer/application correlation ID or structured error; record ownership. |
| `MediaSession` | Create/close peer, attach/detach tracks, publish lifecycle and device states, expose event stream; no business logic. |
| `TranscriptStore` | Append speaker/timeline deltas and expose bounded, approximate display groups; clear on session transition. |
| `ToolDispatcher` | Verify session/generation, permissions and schema; perform confirmation and idempotency checks; invoke scenario handler and return correlated result. |
| `ScenarioTool` | Declare name, schemas and policy; execute with explicit user/session/scenario context, deadline and cancellation; return structured success/error. |

Illustrative organization (not existing files or a mandated technology stack):

```text
client/       app-shell, media, transcripts, scenario-selector
server/       session-broker, identity, delegation, tool-dispatch, observability
contracts/    scenario, configuration, event and tool schemas
scenarios/    device-help/, product-explorer/ (manifest, prompts, tools, tests)
tests/        contract, integration, e2e, accessibility, load and evaluations
specs/        requirements, architecture and design
```

## 8. Verification and unresolved decisions

1. **Azure contract spike:** verify supplied endpoint's resource/project relationship, deployment name/region, Entra RBAC/token scope, Azure session request/answer, H.264/video, transcripts, sideband, Responses function continuation, session close and limits. Do not infer success from documentation or a screenshot.
2. **WebRTC/duplex acceptance:** browser statistics show audio send/receive plus live video send on one peer; test interruptions, speech during audio, changing camera scene, camera toggle, denied devices, blocked autoplay, firewall failures and clean close.
3. **Isolation/security:** cross-scenario tool calls and stale events fail; malicious browser events cannot authorize a tool; confirmation, duplicate calls, model/tool injection and interrupted writes are tested.
4. **Quality:** measure the NFR benchmarks, captions, accessibility, scenario extension with two examples, representative language/noise/video limitations, and end-to-end costs. Record evidence and deviations rather than treating draft targets as achieved.
5. **Open decisions:** exact application stack/hosting; supported browser versions; identity and user authorization model; approved initial domains; target Azure regions and deployment; tool side-effect policies; actual retention/legal requirements; final production SLOs; provider support for speech eagerness/video and trusted sideband controls in the target deployment.

## 9. Primary references

- [Azure GPT-Live WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc), [Azure GPT-Live overview and events](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live), [Azure delegation](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-delegation), and [Azure GPT-Live event reference](https://learn.microsoft.com/en-us/azure/foundry/openai/gpt-live-reference).
- [Microsoft Foundry announcement](https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/gpt-live-1-2-in-microsoft-foundry-smarter-more-steerable-real-time-voice/4583700), [OpenAI GPT-Live guide](https://developers.openai.com/api/docs/guides/live), [model](https://developers.openai.com/api/docs/models/gpt-live-1.2), [announcement](https://openai.com/index/introducing-gpt-live-1-2/).
- [OpenAI WebRTC video](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live#share-video), [speech eagerness and transcripts](https://developers.openai.com/api/docs/guides/live-conversations#choose-when-to-start-a-reply), [visual prompting](https://developers.openai.com/api/docs/guides/live-prompting#help-a-caller-with-what-they-show-you), [delegation](https://developers.openai.com/api/docs/guides/live-delegation), and [transcription model](https://developers.openai.com/api/docs/models/gpt-live-transcribe).
- [Azure GPT-Live concepts](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/gpt-live)
- [delegation and tools in gpt-live](https://developers.openai.com/api/docs/guides/live-delegation)