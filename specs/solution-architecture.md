# Solution architecture

**Status:** The local base communication slice is implemented with Azure GPT-Live integration verified using synthetic media. Multi-scenario and production architecture targets remain proposed; see [README](../README.md) for implemented scope.  
**Related:** [Functional requirements](functional-requirements.md), [NFRs](non-functional-requirements.md), [detailed design](solution-design.md), [engineering log](engineering-log.md).

## 1. Architecture principles and decisions

1. **WebRTC is the primary transport, not WebSocket.** Microphone audio and optional live camera video travel directly between browser and Azure on negotiated media tracks; generated audio returns on the peer connection. JSON control/events use its data channel. HTTPS carries application signaling, not continuous media.
2. **Full duplex is a behavioral property, not merely two-way networking.** The model can listen while speaking and receive video simultaneously; captions, playback and delegated work must not lock one another into sequential turns.
3. **Video is an input.** GPT-Live-1.2 generates audio and text, not a remote generated video stream. The displayed video is the user's local preview; “duplex video” in the source is interpreted as video input concurrent with bidirectional audio.
4. **Separate generic from scenario-specific.** Shared media, session, captions, identity and tool-dispatch infrastructure must not depend on scenario names or business logic. Scenarios provide declarative metadata, instructions, schemas, policies and handlers.
5. **Keep authority on the trusted server.** Enforce identity, authorization, tool policy, confirmations and state in code. The browser and model are not trust anchors. Never expose an Azure API key or long-lived Entra credential to the browser.
6. **Model output is not fact or authorization.** Visual perception can miss frames or misread details; verify sensitive claims against authoritative systems. Human approval is required for designated actions.

## 2. Context and containers

```mermaid
flowchart LR
    U[User] --> B[Browser application]
    B -->|HTTPS: auth, scenarios, SDP offer / answer| API[Application backend]
    API -->|Entra managed identity or developer identity| AAD[Microsoft Entra ID]
    API -->|HTTPS: create Live session with SDP| LIVE[Azure OpenAI GPT-Live deployment]
    B <-->|WebRTC: mic audio, optional camera video, generated audio| LIVE
    B <-->|WebRTC data channel: session and transcript events| LIVE
    API -.->|Optional server-side WebSocket: control / tool events only| LIVE
    API --> REG[Scenario registry and policy]
    API --> TOOLS[Scenario tool handlers]
    TOOLS --> EXT[Approved external systems]
    API --> OBS[Redacted metrics and traces]
```

The optional **sideband WebSocket is not the primary media path**. It is a provider-documented server control/event channel, useful for trusted tool execution and monitoring; the media remains WebRTC. If a deployment policy prohibits *all* WebSockets, server-side event/tool authority needs an alternative provider-supported design and a feasibility spike; do not silently move media to WebSockets or trust browser-supplied tool events.

| Boundary | Generic responsibility | Scenario-owned responsibility |
|---|---|---|
| Browser | Selector shell, permissions, preview, peer, playback, captions, lifecycle UI | Display name, description, optional presentation/configuration |
| Backend | User auth, validated registry, session creation, delegation dispatch, policy enforcement, telemetry | Conversation and backend instructions, tool schemas/handlers, domain policies |
| Azure | Entra-authenticated Live deployment and optional Responses deployment | Deployment selections approved for a scenario |
| Integrations | Common authorization/timeout/idempotency abstractions | Specific adapters, domain validation, read/write semantics |

## 3. Runtime flow

```mermaid
sequenceDiagram
    actor User
    participant Browser
    participant API as Trusted backend
    participant Live as Azure GPT-Live
    participant Tool as Scenario tool
    User->>Browser: Select scenario, start and grant microphone permission
    Browser->>Browser: Create peer, audio, send-only video transceiver and data channel, then gather ICE
    Browser->>API: HTTPS offer + selected scenario
    API->>API: Authenticate, authorize, validate scenario/config
    API->>Live: Entra-authenticated session creation + SDP offer
    Live-->>API: Session ID + SDP answer
    API-->>Browser: Answer + application correlation ID
    Browser->>Live: Apply answer and establish WebRTC
    Live-->>Browser: session.started, transcript deltas and audio track
    User->>Browser: Opt in to camera sharing
    Browser->>Live: Attach video track on negotiated sender
    Live-->>API: Delegation/tool event via optional sideband
    API->>Tool: Validate + authorize + execute approved call
    Tool-->>API: Result or explicit error
    API-->>Live: Send correlated result / update
    Live-->>Browser: Audio and incremental spoken captions
    User->>Browser: End or switch
    Browser->>Live: Close session and wait bounded time for session.closed
    Browser->>Browser: Stop tracks, close peer, clear state
```

The diagram is logical: choose a single trusted event consumer/command owner and handle any browser/server duplication. Validate the sideband and tool continuation flow for the selected Azure deployment before implementation. Attachments do not mean the backend receives media.

## 4. Security and data boundaries

- The supplied `https://ai-foundry-common-ihub.services.ai.azure.com` is a resource-style address to verify, not a verified project path or guaranteed Live base URL. Resolve the actual Azure OpenAI resource endpoint and deployment name from configuration/discovery; do not derive one hostname from another.
- The [Azure GPT-Live WebRTC guide](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc) describes a trusted backend sending `POST /openai/v1/live/sessions` with Entra credentials and an SDP offer; `session.model` is the **deployment name**, which can differ from `gpt-live-1.2`. Its GPT-Live flow does not support ephemeral client keys. The generic Realtime API's ephemeral-token examples are not interchangeable with GPT-Live.
- Browser authentication to the application is separate from application authentication to Azure. Authorize the selected scenario and validate SDP size, origin and request rate server-side. The SDP answer and session ID are sensitive operational data; use `Cache-Control: no-store`, no raw logs and per-session ownership.
- Scenario manifests are trusted, reviewed application configuration, never arbitrary browser-supplied prompts, tool definitions or endpoints. Treat transcript, video, tool output and user input as untrusted; enforce tool authorization independently of model output.
- Only permitted and confirmed tool actions execute. Use scoped identity, audit metadata, idempotency keys and output sanitization. Avoid retaining media, captions or raw SDP by default.

## 5. Deployment and operations

Deploy browser assets and the stateless session/API tier using an approved hosting platform; select actual services and topology after latency, network, security and cost validation. Instances can scale horizontally, but active sideband sockets and in-flight work have an owner; route or persist minimal state appropriately and define owner-loss cleanup. Azure deployment availability, quota, regional networking, model and Responses compatibility remain explicit release prerequisites.

Observe connection outcomes, time-to-ready, caption lag, interruption quality, tool latency/errors, active sessions, network failures, final usage and cost. Never treat a completed backend task as proof the user heard its result. Separate playback, transcription and task status.

## 6. Decisions and alternatives

| Decision | Choice and rationale | Tradeoff / gate |
|---|---|---|
| Transport | WebRTC directly to Azure for native audio + video and network media handling. | Requires compatible browsers, SDP/ICE, codec/network testing; primary WebSocket media rejected. |
| Tool coordination | Trusted backend; provider sideband WebSocket only for control where supported. | Persistent connection ownership and scale complexity; “no WebSockets at all” needs a different validated design. |
| Switching | Close old session and create a new scenario-bound session. | Clear isolation and immutable settings, but reconnection delay; not a seamless media handoff. |
| Speech | Native Live voice, with selectable supported voice. | A separate neural TTS engine is not assumed to be compatible with native duplex and needs a separate design. |
| Transcription | Native input/output transcript events by default. | Optional `gpt-live-transcribe` uses a separate transcription API/session, with additional cost, latency and privacy review. |
| Delegation | Prefer Azure Responses delegation with scenario-specific backend tools if supported; client delegation if application needs full control. | Validate selected deployment, continuation events and server ownership; delegation mode is session-immutable. |
