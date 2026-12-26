# Functional requirements specification

**Status:** Proposed baseline; not an implemented or validated system.  
**Source:** [Requirements index](requirements.md); [architecture](solution-architecture.md); [design](solution-design.md).

**Terminology:** “Full duplex” means the model can listen while speaking and process the live camera input concurrently. The requested model accepts video input and produces audio/text; it does **not** imply generated or returned video.

**Implementation slice:** The local implementation contains a generic
landing page and scenario-owned Live questions and Shop the Look layouts,
composed with shared media and session controls. Returning to the landing page
ends an active session; it does not transfer an in-call conversation.
Production web sign-in is not implemented. Full baseline acceptance is not
claimed.

## 1. Purpose and scope

Provide a reusable browser-based showcase for multiple scenarios using an Azure OpenAI `gpt-live-1.2` deployment in Microsoft Foundry. Users choose a scenario, speak naturally, optionally share a camera, and see an ongoing conversation. Scenarios supply their own instructions, policies and tools while common components own media, session lifecycle, captions and infrastructure integration.

**Actors:** end user; scenario author; operator; application identity; external services invoked by scenario tools.

**Out of scope for this baseline:** telephony, WebSocket as the primary media transport, generated video, recording or persistent transcripts by default, autonomous high-impact actions, deployment of Azure resources, and a specific production domain integration. Example scenarios are illustrative; their production data and actions require separate requirements.

## 2. Functional requirements and acceptance

“Shall” describes target behavior, not an assertion that the current workspace implements it. Each criterion is a demonstrable acceptance test.

| ID | Requirement | Acceptance criterion |
|---|---|---|
| FR-01 | Present an accessible scenario selection landing page sourced from an approved registry, with a description and visible active scenario. | At least two registered test scenarios appear; selecting one opens its experience and unknown or disabled IDs cannot start a session. |
| FR-02 | Support switching scenarios without a page reload, while isolating prompts, tools, task state and conversation context. | Switch from A to B during an active call: A is closed or boundedly terminated, B starts as a new session, old results cannot reach B, and B has only B's approved context and tools. Media permissions may need renewed user action; the UI clearly reports transition and failure. |
| FR-03 | Establish browser-to-model audio and optional video on a single WebRTC peer connection; HTTPS is used for application signaling. Do not use WebSocket for primary audio/video. | Inspect browser peer statistics: outbound microphone and camera tracks and inbound audio exist on the peer; video and speech are not relayed as WebSocket media by the application backend. |
| FR-04 | Support simultaneous user speech, model speech and live video analysis without imposing a push-to-talk or turn-based pipeline. | While the assistant is speaking and camera is active, speak a correction about a visible change; input remains live, the assistant can respond to the correction, and no UI design disables microphone capture during output. Evaluate interruption behavior rather than guarantee zero overlap. |
| FR-05 | Obtain microphone permission on user action; provide start, mute/unmute, and end controls plus capture and connection indicators. | Denying the microphone yields actionable feedback; muting prevents microphone media transmission and is reflected in the UI; ending releases tracks and the peer. |
| FR-06 | Camera sharing is opt-in, off initially, independently stoppable and resumable without ending audio where negotiated. Offer browser-default, front and back camera selection, and show a local preview and explicit sharing state. | Start voice with camera off, select and share an available camera, switch cameras, stop sharing, continue speaking and re-enable it in the same session; stopped tracks are released, preview matches the selected source, and unavailable or unsupported selections fail visibly. |
| FR-07 | Prompt the agent to distinguish current camera frames from prior visual context and acknowledge uncertainty or request a closer view. | After camera off, ask what is currently visible; test that the response does not claim a current live view. Treat any residual buffered frames or prior observations as historical. |
| FR-08 | Play the model's native generated speech using a configurable, provider-supported voice; do not require a separate TTS service in the conversational path. | A supported configured voice is audibly rendered; an unsupported voice causes a visible configuration error. A separate Azure neural TTS integration is optional and requires separate compatibility/latency approval. |
| FR-09 | Display incremental user and assistant transcripts as a conversation, independently and concurrently. | Interleaved input/output transcript deltas update the correct speaker without waiting for the other speaker; missing/late deltas do not block audio. Clearly distinguish captions from confirmed playback and label them as potentially inaccurate. |
| FR-10 | Use GPT-Live's native transcript events as the default. Consider `gpt-live-transcribe` only as an independently configured optional transcription session if a need and Azure support are validated. | Default chat works without a second transcription model. If the optional path is enabled, verify its separate session, consent, data flow, cost and results; it never replaces or blocks the primary WebRTC audio path. |
| FR-11 | Permit each scenario to register a distinct, allowlisted set of function definitions and server-side handlers. | A invokes its authorized test tool; B's tool and an unregistered/altered tool are rejected. Tool inputs and outputs are schema-validated and failures are surfaced. |
| FR-12 | Allow the live conversation to continue during delegated reasoning/tool work; check authorization, confirmation, timeout, cancellation and idempotency before side effects. | During a delayed test tool, user audio remains active; a correction triggers the configured continue/cancel policy; a side-effecting tool is not executed without required authorization and explicit confirmation. |
| FR-13 | Configure voice, reply eagerness, instructions, delegation settings, scenario IDs, timeouts and media preferences declaratively within validated boundaries. | Changing a valid configuration changes the next session without code edits; an invalid, unknown, forbidden or unsupported setting is rejected with a meaningful error. Session-immutable settings require a new session. |
| FR-14 | No user authentication is required in the App to be implemented since this is only a demo. Access from browser clients over the public internet would subsequently be disabled and restricted only to specific IPs locally in that network. For this solution, disregard user authentication requirements|
| FR-15 | Display connection, camera, microphone, delegated-work and error states, including permission denial, unsupported browser, Azure access failure, network loss and model unavailability. | Inject each failure and observe a non-sensitive, actionable status; no failure is presented as successful connection or execution. |
| FR-16 | On stop, navigate away, failure or switch, release local resources and attempt graceful session close; report incomplete finalization when final usage is unavailable. | End a session and confirm tracks, peer, event listeners and server task ownership are released; if `session.closed` does not arrive by timeout, show/log incomplete finalization rather than confirmed usage. |
| FR-17 | Expose a documented scenario extension contract and validate scenario registration before use. | Add a second independent sample scenario by adding its manifest, prompts, tool handlers and tests; no edits to generic media/session/caption modules are required. |
| FR-18 | Tell users they are interacting with AI, obtain required consent before media capture and before any recording/storage, and support user-controlled stopping. | Before capture, disclosure and controls are visible; no recording or persistent transcript is enabled by default, and revocation immediately stops the applicable local capture. |
| FR-19 | The live-questions scenario shall expose `get_exchange_rate` with `base_currency` and `quote_currency` inputs, each an uppercase three-letter currency code. The trusted Node.js backend shall retrieve the latest available Frankfurter public v2 reference rate and return `base`, `quote`, `rate`, `date` and `source`. | For USD to INR, verify the server request targets Frankfurter's v2 rate endpoint and the result includes the requested pair, numeric rate, provider date and Frankfurter source. Reject invalid codes and report unsupported pairs or service failures explicitly without inventing a fallback rate. Clearly label rates as reference rates, not live executable trading rates. |
| FR-20 | Present a generic landing page of trusted pre-baked scenarios; selecting one opens that scenario's own experience and implementation while reusing common runtime services. | Select two scenarios and observe distinct scenario-owned page layouts and only their registered tools. Unknown routes are rejected. Navigating away from an active session warns the user, closes the session and prevents stale state crossing scenarios. |

## 3. Scenarios and workflows

**Illustrative scenarios, not approved safety procedures:** (1) visual device help with a read-only device-guide lookup; (2) product exploration with a read-only catalog lookup. Each must use its own prompt, tool name/handler, schema, policy and synthetic test fixtures. An additional scenario may use entirely different backend dependencies without changing shared media code.

**Happy path:** choose scenario → view AI/privacy disclosure → start and grant microphone access → backend authorizes and creates the Live session → WebRTC connects → speak and optionally share the camera → see both speakers' captions and tool progress → stop camera or switch scenario → end and release resources.

**Switch semantics:** a switch is a new security and conversation boundary, not a prompt update on the old session. The UI can keep the selected option visible while reconnecting, but must not claim uninterrupted conversation. By default do not transfer transcripts, video frames, tool state or conversation history; explicit cross-scenario transfer requires a separately approved policy and user consent.

## 4. Traceability

| Source requirement | Functional IDs | Design coverage |
|---|---|---|
| Scenario selector, seamless switching, extensibility | FR-01, FR-02, FR-17 | [Scenario boundary](solution-design.md#4-scenario-extension-contract) |
| Live duplex audio/video, WebRTC | FR-03–FR-07 | [Media and lifecycle](solution-design.md#2-session-and-media-lifecycle) |
| Scenario-specific tools | FR-11–FR-12 | [Delegation](solution-design.md#5-delegation-and-tool-execution) |
| Voice and live text chat | FR-08–FR-10 | [Captions](solution-design.md#3-captions-and-playback) |
| Declarative communication settings | FR-13 | [Configuration](solution-design.md#6-declarative-configuration) |
| Keyless Entra / managed identity | FR-14 | [Identity](solution-architecture.md#4-security-and-data-boundaries) |
| Reuse, scalability and performance | FR-17; NFR-01–NFR-04 | [Architecture](solution-architecture.md); [NFRs](non-functional-requirements.md) |

## 5. Acceptance dependencies

The base integration spike confirmed the resource's returned Azure OpenAI endpoint and existing `gpt-live-1.2`/`gpt-6-luna` deployments. A later synthetic-media live check confirmed spoken-question delegation to the exchange-rate tool, outbound audio and H.264 video, inbound audio, assistant captions mentioning the currency, visual word recognition and graceful finalization. These checks are not a production capacity, security or full baseline acceptance certification. See the [engineering log](engineering-log.md).
