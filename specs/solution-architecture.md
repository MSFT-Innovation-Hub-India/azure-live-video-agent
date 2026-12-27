# Solution architecture

**Status:** The local app implements a generic landing page and distinct
scenario-owned Live questions and Shop the Look page layouts using shared
media and session components. Production architecture targets remain proposed; see
[README](../README.md) for implemented scope.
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
    subgraph CLIENT[User side]
        U[User] --> B[Browser client: TypeScript]
    end
    NET((Internet))
    subgraph SERVER[Custom application: server-side components]
        API[Application backend: Node.js]
        REG[Scenario registry and policy]
        TOOLS[Scenario tool handlers]
        OBS[Structured server logs]
        API --> REG
        API --> TOOLS
        API --> OBS
    end
    B -->|HTTPS: scenarios, SDP offer / answer| NET
    NET -->|HTTPS: scenarios, SDP offer / answer| API
    B <-->|WebRTC: audio both ways, video to Azure, data events| NET
    NET <-->|WebRTC media and data| LIVE[Azure OpenAI GPT-Live deployment]
    API -->|Entra managed identity or developer identity| AAD[Microsoft Entra ID]
    API -->|HTTPS: create Live session with SDP| LIVE
    API -.->|Server-side WebSocket: control / tool events only| LIVE
    LIVE -->|Responses delegation| RESP["Azure OpenAI Responses model in Microsoft Foundry<br/>gpt-6-luna by default"]
    TOOLS --> EXT[Approved external systems]
```

The TypeScript browser client runs on the user's device, outside the trusted Node.js server-side boundary. For remote use, signaling and WebRTC travel over the internet; a local deployment can use localhost for browser-to-backend signaling. Azure and approved external systems remain outside the application.

The **sideband WebSocket is not the primary media path**. It is a provider-documented server control/event channel, used by the current implementation for tool execution and monitoring; the media remains WebRTC. If a deployment policy prohibits *all* WebSockets, server-side event/tool authority needs an alternative provider-supported design and a feasibility spike; do not silently move media to WebSockets or trust browser-supplied tool events.

| Boundary | Generic responsibility | Scenario-owned responsibility |
|---|---|---|
| Browser | Landing page, permissions, preview, peer, playback, captions, lifecycle UI | Display name, description, page layout and optional presentation/configuration |
| Backend | User auth, validated registry, session creation, delegation dispatch, policy enforcement, telemetry | Conversation and backend instructions, tool schemas/handlers, domain policies |
| Azure | Entra-authenticated Live deployment and optional Responses deployment | Deployment selections approved for a scenario |
| Integrations | Common authorization/timeout/idempotency abstractions | Specific adapters, domain validation, read/write semantics |

**Presentation:** a trusted scenario landing page opens a
scenario-owned page, which composes reusable media, caption and session
components. Returning to the landing page or choosing another scenario closes
the current isolated session; it does not transfer conversation state. See the
[shopping design](shop-the-look/technical-design.md#51-landing-and-shopping-experience).

### Shop the Look camera-frame path

The optional shopping image search uses a separate, bounded frame transfer in
addition to the continuous WebRTC media. It does not expose the WebRTC stream
to the Node.js backend.

```mermaid
flowchart LR
    C["User-approved camera"] --> B["Browser camera stream<br/>and local preview"]
    B -->|"Continuous WebRTC video input"| L["Azure GPT-Live"]
    L -->|"Delegated tool call<br/>through control sideband"| S["Trusted Node.js backend"]
    S -->|"SSE capture event<br/>with request ID"| B
    B -->|"HTTPS POST<br/>one JPEG and request ID"| S
    S -->|"JPEG for image embedding"| V["Azure Vision"]
    V -->|"Image vector"| S
    S -->|"Vector and keyword search"| A["Foundry IQ<br/>search index"]
```

The capture event travels from the backend over the browser's existing
server-sent events (SSE) connection. The browser then captures the current
camera **preview**, not a screenshot of the screen, and uploads the JPEG in a
separate HTTPS request. The search waits for that response before embedding it.
See the [shopping interaction sequence](shop-the-look/technical-design.md#3-interaction-and-search-lifecycle)
for timing, validation and cancellation details. The capture is separate from
the video that continues to flow directly to GPT-Live.

### Azure deployment

This view shows the Azure resource roles and deployed Frankfurter integration, verified on 2026-12-23. Environment-specific resource names, hostnames, IDs and region selections are intentionally omitted; target values are kept in ignored local configuration. Unrelated shared resources are also omitted.

```mermaid
flowchart LR
    subgraph CLIENT["User device"]
        BROWSER["User and browser<br/>TypeScript client"]
    end
    NET(("Internet"))
    subgraph AZURE["Microsoft Azure"]
        subgraph RGAPP["Application resource group"]
            APP["Azure Container App<br/>HTTPS ingress with IP allow rule<br/>Node.js backend"]
            IDENTITY["User-assigned managed identity"]
            ACR["Azure Container Registry<br/>Container image"]
            LOGS["Log Analytics<br/>Application logs"]
        end
        subgraph FOUNDRY["AI resource group · Microsoft Foundry · Azure OpenAI"]
            LIVE["Azure OpenAI GPT-Live<br/>gpt-live-1.2"]
            RESP["Azure OpenAI Responses model<br/>gpt-6-luna"]
            LIVE -->|"Delegated reasoning"| RESP
        end
    end
    FRANKFURTER["Frankfurter public v2 reference-rate API"]
    BROWSER <-->|"HTTPS and WebRTC"| NET
    NET <-->|"HTTPS: app and session setup"| APP
    NET <-->|"Direct WebRTC: audio, video input and events"| LIVE
    APP <-->|"HTTPS session setup and WebSocket control sideband"| LIVE
    APP -.->|"Uses identity"| IDENTITY
    APP -->|"HTTPS reference rate"| FRANKFURTER
    ACR -->|"Image pull"| APP
    APP -->|"Structured stdout logs"| LOGS
```

The browser exchanges signaling and status with the app over HTTPS, but its WebRTC audio and video connect directly to GPT-Live, not through the container. GPT-Live manages the Responses delegation; the Node.js backend executes the scenario tool and returns its result over the control sideband. The exchange-rate lookup is a separate backend HTTPS request to Frankfurter; it does not change the WebRTC media or trusted sideband tool path.

The deployed tool calls Frankfurter's public v2 API from the trusted Node.js backend over HTTPS. For `get_exchange_rate`, the backend validates uppercase three-letter `base_currency` and `quote_currency` values and returns `base`, `quote`, `rate`, `date` and `source`. These are latest available reference rates, not live executable trading rates. The public service is keyless and has no uptime guarantee. At the deployment check, the new revision was healthy and received all traffic; a synthetic-media test against its Azure URL verified the tool round trip, audio both ways, video input and visual word recognition.

The app and its environment, registry, identity and Log Analytics workspace share an application resource group; the Foundry resource is in a separate AI resource group. The app uses a user-assigned managed identity with Entra ID for model access (`Cognitive Services OpenAI User`) and registry image pulls (`AcrPull`). The environment routes application logs to Log Analytics; this does not add the metrics or distributed tracing described as future work below.

The deployed ingress currently has an IP allow rule and the app has no user sign-in. These are point-in-time settings, not an identity-based access control: the template's default empty `allowedIpRanges` permits public access and a redeployment can overwrite portal rules. See [Container Apps](../README.md#container-apps).

## 3. Runtime flow

```mermaid
sequenceDiagram
    actor User
    participant Browser as TypeScript browser client
    participant API as Trusted Node.js backend
    participant Live as Azure GPT-Live
    participant Responses as Azure OpenAI Responses model in Microsoft Foundry<br/>gpt-6-luna by default
    participant Tool as Scenario tool
    participant Frankfurter as Frankfurter public v2 API
    User->>Browser: Select scenario, start and grant microphone permission
    Browser->>Browser: Create peer, audio, send-only video transceiver and data channel, then gather ICE
    Browser->>API: HTTPS offer + selected scenario
    API->>API: Validate scenario and session request
    API->>Live: Entra-authenticated session creation with SDP and Responses configuration
    Live-->>API: Session ID + SDP answer
    API->>Live: Attach authenticated control sideband
    API-->>Browser: Answer + application correlation ID
    Browser->>Browser: Apply SDP answer
    Browser->>Live: Establish WebRTC media and data channel
    Live-->>Browser: session.started, transcript deltas and audio track
    User->>Browser: Opt in to camera sharing
    Browser->>Live: Attach video track on negotiated sender
    User->>Browser: Ask for an exchange rate
    Browser->>Live: Send microphone audio over WebRTC
    Live->>Responses: Delegate reasoning with configured tools
    Responses-->>Live: Function call request
    Live-->>API: Wrapped function call event via sideband
    API->>Tool: Validate and execute allowlisted get_exchange_rate
    Tool->>Frankfurter: HTTPS GET latest rate for base and quote
    Frankfurter-->>Tool: Reference rate, date and currency pair
    Tool-->>API: base, quote, rate, date and source or explicit error
    API->>Live: Send function output with call ID and response.create
    Live->>Responses: Continue delegated response
    Responses-->>Live: Delegated response output
    Live-->>Browser: Audio and incremental spoken captions
    User->>Browser: End session
    Browser->>Browser: Stop capture immediately
    Browser->>API: Request session close
    API->>Live: Send session.close over sideband
    alt Azure confirms closure
        Live-->>API: session.closed with final usage
        API-->>Browser: Confirmed final status
    else Close times out
        API-->>Browser: Unconfirmed final status
    end
    Browser->>Browser: Close peer and clear state
```

The Responses deployment is configured server-side; the checked-in default is `gpt-6-luna` and can be overridden. GPT-Live manages the Responses delegation; Node.js does not issue a separate Responses request for this flow. Function-call events are wrapped by GPT-Live and handled by the backend, which sends the output and continuation through the sideband. The diagram shows one successful tool call; delegation is conditional, and listening, speaking and video input can continue during delegated work. The sideband carries control/events, not media.

The local demo does not authenticate individual users or implement the proposed scenario-switching and production authorization policies. Browser/server event duplication, provider command permissions and authorization for sensitive tools remain production validation gates.

## 4. Security and data boundaries

- A resource-style address such as `https://<resource>.services.ai.azure.com` is not a verified project path or guaranteed Live base URL. Resolve the actual Azure OpenAI resource endpoint and deployment name from configuration/discovery; do not derive one hostname from another. Store real endpoints in ignored `.env` or Azure environment settings, not tracked files.
- The [Azure GPT-Live WebRTC guide](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc) describes a trusted backend sending `POST /openai/v1/live/sessions` with Entra credentials and an SDP offer; `session.model` is the **deployment name**, which can differ from `gpt-live-1.2`. Its GPT-Live flow does not support ephemeral client keys. The generic Realtime API's ephemeral-token examples are not interchangeable with GPT-Live.
- Browser authentication to the application is separate from application authentication to Azure. Authorize the selected scenario and validate SDP size, origin and request rate server-side. The SDP answer and session ID are sensitive operational data; use `Cache-Control: no-store`, no raw logs and per-session ownership.
- Scenario manifests are trusted, reviewed application configuration, never arbitrary browser-supplied prompts, tool definitions or endpoints. Treat transcript, video, tool output and user input as untrusted; enforce tool authorization independently of model output.
- Only permitted and confirmed tool actions execute. Use scoped identity, audit metadata, idempotency keys and output sanitization. Avoid retaining media, captions or raw SDP by default.

## 5. Deployment and operations

Deploy browser assets and the stateless session/API tier using an approved hosting platform; select actual services and topology after latency, network, security and cost validation. Instances can scale horizontally, but active sideband sockets and in-flight work have an owner; route or persist minimal state appropriately and define owner-loss cleanup. Azure deployment availability, quota, regional networking, model and Responses compatibility remain explicit release prerequisites.

### Implemented observability

The Node.js server writes selected structured JSON events to standard output using [`log()`](../src/server/errors.ts). These are application logs, not a separate metrics or distributed tracing system:

| Event | Information logged |
|---|---|
| `server_ready` | Bind host, port and configured Live deployment. |
| `session_created` | Application session ID, scenario ID and server-side creation duration in milliseconds, including the Azure session and sideband setup. This is not browser time-to-ready. |
| `session_closed` | Application session ID and whether Azure confirmed closure. |
| `tool_completed` | Session ID, scenario ID, tool name and execution duration in milliseconds. |
| `tool_failed` | Session ID, scenario ID and execution duration. |
| `request_failed` | Application error code and HTTP status. |
| Azure and control errors | Event names and limited diagnostic fields, such as error kind, provider error code, HTTP status or parameter. |

The UI separately displays tool progress and, when available, Azure's final session usage in seconds. If closure is not confirmed, it reports final usage as unconfirmed rather than zero. These notices are not a billing report.

The application selects fields rather than logging raw media, transcripts, SDP, tokens, or tool arguments and results in these events. **There is no general-purpose redaction engine**: some provider-supplied error code and parameter strings are logged with length limits, not comprehensive content sanitization. Review log access, collection and retention in the hosting environment; platform log collection is separate from application instrumentation.

There is no dedicated metrics exporter, distributed tracing, tracing spans, alerting or cost dashboard implemented in this code. In particular, it does not measure caption lag, interruption quality, browser time-to-ready, active-session metrics or aggregate costs. Comprehensive telemetry and the [NFR observability targets](non-functional-requirements.md) remain proposed. Never treat a completed backend task as proof the user heard its result.

## 6. Decisions and alternatives

| Decision | Choice and rationale | Tradeoff / gate |
|---|---|---|
| Transport | WebRTC directly to Azure for native audio + video and network media handling. | Requires compatible browsers, SDP/ICE, codec/network testing; primary WebSocket media rejected. |
| Tool coordination | Trusted backend; provider sideband WebSocket only for control where supported. | Persistent connection ownership and scale complexity; “no WebSockets at all” needs a different validated design. |
| Switching | Close old session and create a new scenario-bound session. | Clear isolation and immutable settings, but reconnection delay; not a seamless media handoff. |
| Speech | Native Live voice, with selectable supported voice. | A separate neural TTS engine is not assumed to be compatible with native duplex and needs a separate design. |
| Transcription | Native input/output transcript events by default. | Optional `gpt-live-transcribe` uses a separate transcription API/session, with additional cost, latency and privacy review. |
| Delegation | Prefer Azure Responses delegation with scenario-specific backend tools if supported; client delegation if application needs full control. | Validate selected deployment, continuation events and server ownership; delegation mode is session-immutable. |
