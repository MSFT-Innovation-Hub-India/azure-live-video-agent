# Code walkthrough: from connection to spoken answer

Read this alongside the [local setup](../README.md#run-locally). The flow is:
**configure -> negotiate WebRTC -> stream media -> delegate when needed ->
execute a server tool -> continue the spoken response -> close**.
The browser is a TypeScript client; the trusted backend is Node.js.

## 1. Configuration, prompts and Entra authentication

| Definition | Consumer and purpose |
|---|---|
| Root `.env`, based on [`.env.example`](../.env.example) | The [npm launch commands](../package.json) load it; [`loadConfig()`](../src/server/config.ts) applies endpoint/deployment overrides. Azure-hosted runs use container environment settings. |
| [`config/communication.json`](../config/communication.json), below | `loadConfig()` validates portable defaults. [`server/index.ts`](../src/server/index.ts) constructs `AzureLiveGateway`, `Sessions` and the HTTP app from them. |
| [`live-questions/index.ts`](../src/scenarios/live-questions/index.ts) | Defines live-model `instructions`, delegated-model `backendInstructions`, function JSON Schema and the handler. [`scenarios.ts`](../src/server/scenarios.ts) registers this trusted scenario. These definitions are TypeScript objects, not another JSON settings file. |

```json
{
  "liveDeployment": "gpt-live-1.2",
  "responsesDeployment": "gpt-6-luna",
  "voice": "marin",
  "sessionTimeoutSeconds": 900,
  "leaseTimeoutSeconds": 60,
  "connectTimeoutMs": 30000,
  "closeTimeoutMs": 10000,
  "maxSessions": 4,
  "port": 3000
}
```

In [`azure-live.ts`](../src/server/azure-live.ts), `sessionOptions()` maps these
definitions to `session.model`, `instructions`, `audio.output.voice` and
`delegation: { type: "responses", responses: ... }`. The Responses configuration
contains the model, backend instructions, function declarations,
`tool_choice: "auto"` and `parallel_tool_calls: false`. Deployment names are
configurable; the current delegated Azure OpenAI model is `gpt-6-luna` in
**Microsoft Foundry**.

`AzureLiveGateway` selects `ManagedIdentityCredential` when `AZURE_CLIENT_ID`
identifies the Azure host's user-assigned identity; otherwise it uses
`DefaultAzureCredential`, including local `az login` credentials. A configured
system-assigned identity can also work through that latter path. `create()`
obtains an Entra token for `https://cognitiveservices.azure.com/.default` and
uses `Authorization: Bearer ...` for session creation and the control sideband.
The identity needs inference RBAC; credentials never go to the browser.
This authenticates the backend to Azure, not the person using the demo.

## 2. Browser offer, Azure session and WebRTC connection

**SDP means Session Description Protocol**: text describing proposed media,
codecs and connection information, not the audio/video itself. The browser
**creates the offer**; Azure supplies the answer through Node.js.

1. [`client/main.ts`](../src/client/main.ts) loads `GET /api/bootstrap`.
   [`createApp()`](../src/server/app.ts) returns scenario summaries, model, voice
   and timeouts, and sets an opaque browser-ownership cookie.
2. The user selects a trusted scenario on the landing page, opening its own
   registered layout. Clicking **Start conversation** calls
   [`LiveSession.start()`](../src/client/live-session.ts). It requests microphone
   access, creates `RTCPeerConnection`, adds audio tracks, reserves a send-only
   H.264 video transceiver and creates the `oai-events` data channel.
3. `start()` calls `createOffer()` and `setLocalDescription()`, then
   `gatherIce()` waits for network-candidate gathering. It posts
   `{ scenarioId, sdp }` to `/api/sessions`.
4. `createApp()` validates the request. [`Sessions.create()`](../src/server/sessions.ts)
   selects the registered scenario and calls `AzureLiveGateway.create()`, which
   posts to Azure's `/openai/v1/live/sessions` with this body:

```typescript
JSON.stringify({
  session: sessionOptions(this.config, scenario),
  transport: { type: "webrtc", sdp },
})
```

The gateway validates Azure's answer and attaches a control-only authenticated
**WebSocket sideband** at
`/openai/v1/live/sessions/{azure-session-id}/attach`; it does not send another
`session.start`. `Sessions` keeps an ownership-bound application session ID,
distinct from Azure's ID, and returns it with the SDP answer.

The browser calls `setRemoteDescription({ type: "answer", sdp: result.sdp })`.
Negotiated media now flows **browser <-> Azure directly**, not through Node.js.
The incoming `session.started` event changes the UI to **Live session**.
There is no browser Azure login or ephemeral API key in this handshake.

## 3. Audio, video, duplex operation and captions

The media controls live in [`LiveSession`](../src/client/live-session.ts);
[`main.ts`](../src/client/main.ts) connects its callbacks to the UI elements
declared in [`index.html`](../src/client/index.html).

| Path | Implementation | What the user sees/hears |
|---|---|---|
| Microphone -> GPT-Live | `start()` uses `getUserMedia()` with echo cancellation, noise suppression and automatic gain control; `peer.addTrack()` sends microphone audio. | The permission prompt, then an active conversation. |
| GPT-Live -> speakers | `peer.ontrack` attaches the incoming stream to the `audio` element and calls `play()`. | Spoken replies; a notice directs the user to Play if autoplay is blocked. |
| Camera -> GPT-Live | `toggleCamera()` explicitly requests video and uses the pre-negotiated sender's `replaceTrack(track)`. Stopping replaces it with `null`. | **Share camera / Stop camera**, sharing status and a local preview. The preview is not model-generated video. |

**Duplex is not a JSON switch here.** Microphone transmission remains active
while incoming audio plays and optional video is sent on the same connection.
There is no application loop that stops listening until speech finishes.
The scenario prompt requests natural backchannels and interruption handling;
the model manages conversational behavior. Interrupting speech does not itself
cancel an already-running backend tool.

Native `session.input_transcript.delta` and `session.output_transcript.delta`
events arrive on the data channel. `channel.onmessage` invokes the event callback
in `main.ts`, which calls [`Transcripts.append()`](../src/client/transcripts.ts)
and `renderCaptions()`. Timed fragments are validated, deduplicated and grouped
per speaker; the UI labels them **YOU** and **LIVE AGENT**.
No separate transcription deployment or Speech-to-Text SDK is used.
Fragments can overlap and are approximate, not authoritative completed turns.

## 4. Responses delegation, the tool and the return to speech

Follow the question **"How many Indian rupees is one US dollar?"**

1. The live instructions in the scenario require delegation for exchange-rate
   questions. With `delegation.type: "responses"`, **Azure GPT-Live initiates and
   manages the Responses call** to the configured model. Node.js does not make
   a separate `/responses` HTTP request for each question.
2. The delegated model sees `backendInstructions` and the tool declaration
   produced by `sessionOptions()`. It requests `get_exchange_rate` with
   `base_currency: "USD"` and `quote_currency: "INR"`.
3. The gateway's `socket.on("message")` forwards sideband events to
   [`Sessions.handle()`](../src/server/sessions.ts). That handler unwraps
   `response.event`, accepts nested `response.output_item.done` function calls,
   validates the call and suppresses duplicate `call_id` values.
4. [`executeTool()`](../src/server/scenarios.ts) allows only tools registered in
   the active scenario and validates arguments/output.
   [`getExchangeRate()`](../src/scenarios/live-questions/index.ts) calls
   keyless Frankfurter over HTTPS with a five-second timeout and bounded response,
   returning `{ base, quote, rate, date, source }`. Failures produce an explicit
   error, never a fabricated rate.
5. `Sessions.handle()` sends the result and continuation over the sideband:

```typescript
session.connection.send({
  type: "response.item.create",
  event_id: randomUUID(),
  item: { type: "function_call_output", call_id: call.call_id, output },
});
session.connection.send({
  type: "response.create",
  event_id: randomUUID(),
});
```

**Returning a tool result alone does not resume the delegated response.**
The explicit `response.create` continues it. The Responses model uses the result
to finish its answer, and Azure feeds that output text into GPT-Live
automatically. GPT-Live communicates the answer in its voice over the existing
browser audio track. Delegated text deltas are not themselves audio, and backend
completion does not prove the user heard it.

The UI's tool status follows a separate path: `Sessions.emit()` -> the
`/api/sessions/:id/events` server-sent events (SSE) route -> `LiveSession`'s `EventSource` ->
`main.ts`'s notice callback. It shows **Running get_exchange_rate...** followed
by the server's reference-rate summary.

**Why not client delegation?** Azure's alternative `delegation.type: "client"`
means the *application* owns delegated work, not necessarily the browser.
It handles `session.delegation.created`, runs its own reasoning/orchestration,
then supplies context with `session.commentary.append` or
`session.thinking.append`, correlated by `delegation_id`. This sample needs only
managed Responses reasoning plus one trusted function, so that custom
orchestrator is not implemented. Running a function in Node.js does not turn
Responses delegation into client delegation.

## 5. Event-to-code and UI reference

In the Azure API, **client events** mean application -> Azure, even when Node.js
sends them; **server events** mean Azure -> application. Application SSE notices
are a separate [`Notice`](../src/shared/contracts.ts) contract, not raw Azure events.

| Event / signal | Transport and handler | Effect |
|---|---|---|
| `session.started` | Data channel -> `LiveSession.start()`'s `channel.onmessage` | Connected status and enabled controls. |
| `session.input_transcript.delta` / `session.output_transcript.delta` | Data channel -> event callback -> `Transcripts.append()` | User/assistant caption bubbles. |
| Incoming audio track | WebRTC -> `peer.ontrack` | Audio playback, **not** JSON audio decoding. |
| `session.input_audio.mute` / `session.input_audio.unmute` | `toggleMute()` -> data channel | Sends input control alongside changing the microphone track's `enabled` flag. |
| `session.instructions.append` | Camera start/stop -> data channel | Updates the model's camera context with `delegation_id: null`; not a tool authorization. |
| `response.event` -> nested function call | Azure sideband -> `Sessions.handle()` | Validated server tool execution; SSE tool notices update the UI. |
| `response.item.create` / `response.create` | `Sessions.handle()` -> sideband | Returns function output and resumes Responses generation. |
| `error`, including nested delegated failures | Data-channel handler / `Sessions.handle()` -> UI notices | Error reporting; server-side failure paths close the session. |
| `session.close` / `session.closed` | Backend close command / incoming data channel or sideband | Bounded finalization and final status/usage. |

The capture hooks are `channel.onmessage` in the browser and
`socket.on("message")` in the gateway. The current app does **not** render every
available event: `session.delegation.created`, nested `response.output_text.delta`
and `response.completed` are not shown as a separate reasoning transcript.
It also does not collect a complete backend token-usage dashboard.
Under WebRTC, do not expect `session.output_audio.delta` or send
`session.input_audio.append`: those JSON audio events are for WebSocket media.

## 6. Voice, eagerness and ending the session

**Voice:** `communication.json` selects `marin`; `sessionOptions()` places it in
`audio.output.voice`, and bootstrap exposes it for the model/voice UI label.
Change the JSON and restart with a new session to change it; there is no voice
picker or separate Azure Speech synthesis call. Azure documents `marin` as the
default and voice as immutable after startup.

For other choices, the [upstream GPT-Live voice catalog](https://developers.openai.com/api/reference/resources/live)
includes names such as `alloy`, `ash`, `ballad`, `cedar`, `coral`, `echo`,
`sage`, `shimmer` and `verse`. **This is not an Azure compatibility guarantee:**
the [Azure reference](https://learn.microsoft.com/en-us/azure/foundry/openai/gpt-live-reference)
reviewed here does not enumerate a complete voice catalog; only `marin` was
verified in this sample. Do not substitute Azure Speech's neural-voice/SSML
catalog or assume another product's voices work on this deployment.

**Eagerness:** the app sends **no `speech_eagerness` setting**. The tested Azure
deployment rejected it as `unknown_parameter`, so it was removed. Prompted
backchannel/interruption policies are not an equivalent numeric setting; no
particular eagerness value is claimed. See the [engineering log](../specs/engineering-log.md#base-experience-implementation).

**Cleanup:** `LiveSession.stop()` stops capture immediately, then posts
`/api/sessions/:id/close`. `Sessions.close()` sends `session.close` and waits,
within the configured bound, for `session.closed`. That event confirms final
cumulative voice usage; a lost connection/time limit instead yields
**Finalization unconfirmed**, not zero usage. Heartbeats renew the server lease,
and lifetime/lease timers also clean up abandoned sessions. Context checks ignore
stale client callbacks; active-state checks prevent late tool output after close.
Captions are transient; the app does not persist raw media, SDP or transcripts.
The ownership cookie and Host/Origin checks are not user authentication.

Provider contracts: [Azure WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc),
[Responses/client delegation](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-delegation)
and [full-duplex behavior](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/gpt-live).
For exercised checks and remaining physical-device limitations, see
[engineering and testing](engineering-and-testing.md).
