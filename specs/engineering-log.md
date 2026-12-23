# Engineering decisions, issues and learnings

This log records verified documentation findings and open risks, not claims that the application has been built or tested. Update it when an investigation produces reusable evidence or a decision; do not include credentials, transcripts, SDP, raw media or personal data.

| Date | Finding / issue | Decision or next check | Evidence |
|---|---|---|---|
| 2026-12-22 | Source says “duplex video” but model details list video input and audio/text output. | Specify live video input concurrently with full-duplex audio, not generated video. | [Model details](https://developers.openai.com/api/docs/models/gpt-live-1.2) |
| 2026-12-22 | The provided screenshot shows the OpenAI Live guide and Responses delegation, but its API examples target OpenAI, not necessarily the Azure contract. | Use the Azure GPT-Live documentation for Azure request/auth details; treat examples and deployment names as provider-specific. | [OpenAI Live](https://developers.openai.com/api/docs/guides/live); [Azure Live WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc) |
| 2026-12-22 | Azure's generic Realtime WebRTC page describes ephemeral client keys, while Azure GPT-Live WebRTC explicitly says GPT-Live does not support them. The supplied Microsoft blog's short-lived-token wording is ambiguous for this specific flow. | Use the GPT-Live-specific trusted backend SDP/session flow with Entra credentials; don't copy the generic Realtime token endpoint. Verify against the target deployment. | [Azure GPT-Live WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc); [Azure Realtime WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio-webrtc) |
| 2026-12-22 | Provider docs describe an optional WebSocket sideband for server control, which could be confused with the user's “WebRTC, not WebSockets” requirement. | Primary audio/video is WebRTC; any sideband carries events/control only. If all WebSockets are prohibited, treat secure tool coordination as a feasibility gate. | [Azure GPT-Live sideband](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live#observe-a-session-with-a-sideband-websocket) |
| 2026-12-22 | Native GPT-Live transcripts already contain independent speaker deltas; the separate `gpt-live-transcribe` model uses a transcription session. | Default to native events and treat the second model as optional, separate and subject to privacy, media-routing and cost review. | [Azure GPT-Live transcripts](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live#read-transcripts); [transcription model](https://developers.openai.com/api/docs/models/gpt-live-transcribe) |
| 2026-12-22 | Scenario configuration and deployment access have not been tested; the given Foundry URL alone does not establish a project, Azure OpenAI base endpoint, model deployment or RBAC. | Resolve and verify them in the target environment before implementation; do not guess URLs or claim model access. | [Original requirements](requirements.md); [Azure Live WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc) |
| 2026-12-22 | GPT-Live model, voice, reply eagerness and delegation mode are startup settings; changing scenario in place could retain instructions and state. | Create a fresh session on scenario switch, isolate events/tools and treat the transition as reconnecting. | [Live session configuration](https://developers.openai.com/api/docs/guides/live-conversations#configuration-fields) |

## Open verification work

Perform the design's Azure contract spike, confirm browser/codec/network support, validate actual Entra permissions, and agree production SLOs, domain actions and retention. Record results with a date, sanitized evidence and disposition here. No cloud resources were changed while producing these specifications.

## Base experience implementation

| Date | Finding / issue | Resolution / remaining work |
|---|---|---|
| 2026-12-22 | Azure management-plane discovery confirmed the requested resource's Azure OpenAI endpoint and succeeded `gpt-live-1.2` and `gpt-6-luna` deployments. | Use the returned endpoint, not a hostname inferred from the Foundry URL. No resources were provisioned. |
| 2026-12-22 | Native Node type stripping does not support TypeScript constructor parameter properties; typechecking caught them under `erasableSyntaxOnly`. | Use explicit fields and assignments; run TypeScript directly with Node 22.18+ and compile production output. |
| 2026-12-22 | Node watch mode repeatedly restarted the process while Vite initialized its config/module machinery. A non-watch launch served bootstrap correctly. | The development script starts without Node watch; restart for backend/config changes. Browser tests use an owned, bounded server. |
| 2026-12-22 | Actual Azure Live HTTP creation rejected `session.speech_eagerness` with `unknown_parameter`, despite the OpenAI guide documenting it. | Do not send that field or expose an ineffective configuration setting in this Azure baseline. Keep the provider compatibility gate explicit. |
| 2026-12-22 | The first synthetic-media Azure test established audio and the tool round trip, but video capture ended before RTP frames were sent. The remote SDP had accepted send-only H.264, so a local preview alone was insufficient evidence. | Isolated synthetic capture, disabled GPU video acceleration in the automated test browser, and confirmed outbound H.264 video packets/frames. Normal interactive browser settings are unchanged. The application now explicitly reports camera-source ending. |
| 2026-12-22 | A socket can close immediately after delivering `session.closed`, before the asynchronous event queue processes final usage. | Queue the transport-loss finalizer behind received events; a regression test ensures confirmed final usage wins over incomplete finalization. |
| 2026-12-22 | Default live tests injected a Responses question, which did not prove microphone speech recognition/delegation. | Added optional synthetic WAV microphone input and exercised it: the spoken Bengaluru question triggered the actual server tool and Live output captions contained the temperature. No real microphone recording was used. |
| 2026-12-22 | Video packet transmission alone does not prove model visual interpretation. | Streamed a synthetic canvas word not present in the prompt, asked the model to read it, and verified the spoken-response captions identified it. Live audio send/receive, H.264 video send, tool execution, temperature response and graceful final usage all passed in the same Azure test. |
| 2026-12-22 | Injecting a standalone Responses user item in a test could complete its tool without reliably causing the Live frontend to speak. | The repeatable live test now prompts the Live frontend to delegate instead of bypassing it, and waits for spoken temperature captions. Both that mode and the synthetic spoken-microphone mode passed. |
| 2026-12-22 | GitHub could not render the architecture sequence diagram because semicolons in message labels were parsed as Mermaid statement separators. | Replace semicolons in sequence-message text with words or commas, and render all diagrams locally with Mermaid before updating them. |

### Implemented scope and remaining gates

The current app is a loopback-only single-scenario demo with opaque local browser ownership, Entra backend authentication, direct WebRTC media, trusted sideband tool execution and transient captions. It does not implement production multi-user web authentication, scenario switching, distributed state or the proposed production NFR benchmarks. No persistent Azure infrastructure/RBAC was changed; real integration tests created short-lived billable Live/Responses sessions.

The point-in-time Copilot Fusion development model, token and tool-call record for this version is kept separately in [version 1 development usage](development-usage-v1.md).

## Lobby kiosk deployment

- The kiosk must not require user sign-in. The user explicitly approved temporary unrestricted HTTPS access for the initial Azure test and intends to add an allowlist afterward. Until then, anyone on the internet can access the demo and incur model charges. Do not infer lobby addresses from the deployment machine. An IP rule trusts the egress network, not an individual device; after configuring it, verify access from the lobby and rejection from a separate network.
- The local app currently binds only to loopback and allows only HTTP localhost origins. Container deployment needs an explicit hosted origin and bind address without relaxing the local defaults. Keep the app's managed identity for model inference separate from this ingress decision.

### Internal Container Apps deployment

- 2026-12-22: Built the image remotely using ACR and deployed `videoagent-live` with internal-only ingress in the existing `pcdotai-agent` environment. A user-assigned identity has resource-scoped `AcrPull` and `Cognitive Services OpenAI User` assignments. One replica remains active and incurs compute charges.
- The internal HTTPS bootstrap returned 200 from inside the container; its managed identity obtained a token and a Responses model request returned 200. The revision is healthy. A public browser receives 404 because internal ingress is reachable only from apps in the same environment. End-to-end GPT-Live media and Live model access from this deployment remain unverified.
- Container Apps HTTP ingress has a documented 240-second request timeout. The app closes its session when its server-sent event connection errors; verify long-running sessions in the target environment before relying on them.
- Public access remains blocked by the workspace requirement for application authentication and deployment hardening. The user's requested temporary unauthenticated internet access conflicts with that requirement; the ownership cookie and Host/Origin checks are not authentication.
- A Node `fetch` loopback probe with a custom Host header returned 403 even though the configured host was correct. A direct `node:http` probe and an internal HTTPS ingress probe both returned 200; do not infer an ingress failure from that loopback `fetch` result.
- At a later check the app's ingress had independently changed to external, with no IP restrictions, while `ALLOWED_ORIGINS` still named the internal host; the public hostname returned 403 `host_denied`. Ingress visibility changes the hostname, so the allowed origin must change with it.

### Public anonymous deployment

- 2026-12-22: The user removed the workspace's no-public-exposure requirement and waived user authentication in FR-14 for this demo. Redeployed the same image with external ingress and the public origin. Anyone on the internet can use it until `allowedIpRanges` is set.
- Against the public URL, the live test passed with synthetic media: GPT-Live session via managed identity, audio both ways, outbound video, the temperature tool, a camera word read-back and close. A separate session stayed `active` for 265 seconds, so the 240-second ingress request timeout did not cut the server-sent event stream. Longer sessions up to the 900-second limit and the physical kiosk browser are unverified.
