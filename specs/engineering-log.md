# Engineering decisions, issues and learnings

This log records investigations, decisions, open risks and dated implementation,
test and deployment evidence. Each entry describes its own verification scope;
historical results are not a claim of current production readiness. Update it
when an investigation produces reusable evidence or a decision; do not include
credentials, transcripts, SDP, raw media or personal data.

For the current implemented automation and runnable workflows, see the
[engineering and testing guide](../docs/engineering-and-testing.md). Entries
below preserve the chronology of decisions and verification; early open items
must be read alongside later resolutions.

| Date | Finding / issue | Decision or next check | Evidence |
|---|---|---|---|
| 2026-12-22 | Source says “duplex video” but model details list video input and audio/text output. | Specify live video input concurrently with full-duplex audio, not generated video. | [Model details](https://developers.openai.com/api/docs/models/gpt-live-1.2) |
| 2026-12-22 | The provided screenshot shows the OpenAI Live guide and Responses delegation, but its API examples target OpenAI, not necessarily the Azure contract. | Use the Azure GPT-Live documentation for Azure request/auth details; treat examples and deployment names as provider-specific. | [OpenAI Live](https://developers.openai.com/api/docs/guides/live); [Azure Live WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc) |
| 2026-12-22 | Azure's generic Realtime WebRTC page describes ephemeral client keys, while Azure GPT-Live WebRTC explicitly says GPT-Live does not support them. The supplied Microsoft blog's short-lived-token wording is ambiguous for this specific flow. | Use the GPT-Live-specific trusted backend SDP/session flow with Entra credentials; don't copy the generic Realtime token endpoint. Verify against the target deployment. | [Azure GPT-Live WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc); [Azure Realtime WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio-webrtc) |
| 2026-12-22 | Provider docs describe an optional WebSocket sideband for server control, which could be confused with the user's “WebRTC, not WebSockets” requirement. | Primary audio/video is WebRTC; any sideband carries events/control only. If all WebSockets are prohibited, treat secure tool coordination as a feasibility gate. | [Azure GPT-Live sideband](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live#observe-a-session-with-a-sideband-websocket) |
| 2026-12-22 | Native GPT-Live transcripts already contain independent speaker deltas; the separate `gpt-live-transcribe` model uses a transcription session. | Default to native events and treat the second model as optional, separate and subject to privacy, media-routing and cost review. | [Azure GPT-Live transcripts](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live#read-transcripts); [transcription model](https://developers.openai.com/api/docs/models/gpt-live-transcribe) |
| 2026-12-22 | Scenario configuration and deployment access have not been tested; the given Foundry URL alone does not establish a project, Azure OpenAI base endpoint, model deployment or RBAC. | Resolve and verify them in the target environment before implementation; do not guess URLs or claim model access. | [Requirements index](requirements.md); [Azure Live WebRTC](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc) |
| 2026-12-22 | GPT-Live model, voice, reply eagerness and delegation mode are startup settings; changing scenario in place could retain instructions and state. | Create a fresh session on scenario switch, isolate events/tools and treat the transition as reconnecting. | [Live session configuration](https://developers.openai.com/api/docs/guides/live-conversations#configuration-fields) |

## Initial verification plan (historical)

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
| 2026-12-22 | Default live tests injected a Responses question, which did not prove microphone speech recognition/delegation. | Added optional synthetic WAV microphone input and exercised it: the spoken test question triggered the previous demo tool and Live output captions contained its result. No real microphone recording was used. |
| 2026-12-22 | Video packet transmission alone does not prove model visual interpretation. | Streamed a synthetic canvas word not present in the prompt, asked the model to read it, and verified the spoken-response captions identified it. Live audio send/receive, H.264 video send, previous demo tool execution and graceful final usage all passed in the same Azure test. |
| 2026-12-22 | Injecting a standalone Responses user item in a test could complete its tool without reliably causing the Live frontend to speak. | The earlier live test prompted the Live frontend to delegate instead of bypassing it, and waited for spoken captions containing the previous demo tool's result. Both that mode and the synthetic spoken-microphone mode passed. |
| 2026-12-22 | GitHub could not render the architecture sequence diagram because semicolons in message labels were parsed as Mermaid statement separators. | Replace semicolons in sequence-message text with words or commas, and render all diagrams locally with Mermaid before updating them. |
| 2026-12-23 | The architecture sequence omitted the Responses deployment, making delegated reasoning appear to occur entirely in GPT-Live. | Show GPT-Live managing Responses delegation, wrapped function events reaching Node.js over the sideband, and the function output plus continuation returning through GPT-Live. The checked-in Responses deployment is `gpt-6-luna` and is configurable. See [Azure delegation](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-delegation), `src/server/azure-live.ts`, and `src/server/sessions.ts`. |
| 2026-12-23 | The architecture called the observability component “redacted metrics and traces”, but the code emits selected JSON logs and has no general redaction engine, metrics exporter or distributed tracing. Provider error code and parameter fields are length-limited, not comprehensively sanitized. | Describe the actual events and privacy limitations, label the diagram as structured server logs, and retain richer observability as a proposed target. Evidence: `src/server/errors.ts`, `src/server/azure-live.ts`, `src/server/app.ts`, and `src/server/sessions.ts`. |
| 2026-12-23 | Read-only Azure inspection found the deployed Container App's external ingress has an IP allow rule, unlike the earlier unrestricted-ingress snapshot. The app uses a user-assigned identity, a shared registry and a Log Analytics workspace, while its configured AI resource is in another resource group and region. | Document this as a point-in-time deployment view without IP addresses or credentials. The Bicep default has no IP restrictions and can overwrite portal rules; check ingress and access again before relying on them. |
| 2026-12-23 | The previous demo tool was replaced with a dynamic Frankfurter reference-rate lookup. | The Node.js tool validates currency codes and the provider response, bounds the request and reports failures without a fabricated result. Unit, browser and synthetic-speech Azure Live tests passed. Azure redeployment subsequently completed as recorded below. [Frankfurter API](https://frankfurter.dev/) |
| 2026-12-23 | The first Azure Live run for the new tool connected and sent synthetic media, but an injected instruction did not produce a tool event within 30 seconds. The cause was not established. | Two subsequent tests using a synthetic spoken exchange-rate question triggered the server tool and passed. The live test now uses a checked-in synthetic speech fixture by default rather than the unreliable instruction injection. |

### Implemented scope and remaining gates

The current app is a loopback-only single-scenario demo with opaque local browser ownership, Entra backend authentication, direct WebRTC media, trusted sideband tool execution and transient captions. It does not implement production multi-user web authentication, scenario switching, distributed state or the proposed production NFR benchmarks. No persistent Azure infrastructure/RBAC was changed; real integration tests created short-lived billable Live/Responses sessions.

The point-in-time Copilot Fusion development model, token and tool-call record for this version is kept separately in [version 1 development usage](development-usage-v1.md).

## Lobby kiosk deployment

- The kiosk must not require user sign-in. The user explicitly approved temporary unrestricted HTTPS access for the initial Azure test and intends to add an allowlist afterward. Until then, anyone on the internet can access the demo and incur model charges. Do not infer lobby addresses from the deployment machine. An IP rule trusts the egress network, not an individual device; after configuring it, verify access from the lobby and rejection from a separate network.
- The local app currently binds only to loopback and allows only HTTP localhost origins. Container deployment needs an explicit hosted origin and bind address without relaxing the local defaults. Keep the app's managed identity for model inference separate from this ingress decision.

### Internal Container Apps deployment

- 2026-12-22: Built the image remotely using ACR and deployed the app with internal-only ingress in the existing Container Apps environment. A user-assigned identity has resource-scoped `AcrPull` and `Cognitive Services OpenAI User` assignments. One replica remains active and incurs compute charges.
- The internal HTTPS bootstrap returned 200 from inside the container; its managed identity obtained a token and a Responses model request returned 200. The revision is healthy. A public browser receives 404 because internal ingress is reachable only from apps in the same environment. End-to-end GPT-Live media and Live model access from this deployment remain unverified.
- Container Apps HTTP ingress has a documented 240-second request timeout. The app closes its session when its server-sent event connection errors; verify long-running sessions in the target environment before relying on them.
- Public access remains blocked by the workspace requirement for application authentication and deployment hardening. The user's requested temporary unauthenticated internet access conflicts with that requirement; the ownership cookie and Host/Origin checks are not authentication.
- A Node `fetch` loopback probe with a custom Host header returned 403 even though the configured host was correct. A direct `node:http` probe and an internal HTTPS ingress probe both returned 200; do not infer an ingress failure from that loopback `fetch` result.
- At a later check the app's ingress had independently changed to external, with no IP restrictions, while `ALLOWED_ORIGINS` still named the internal host; the public hostname returned 403 `host_denied`. Ingress visibility changes the hostname, so the allowed origin must change with it.

### Public anonymous deployment

- 2026-12-22: The user removed the workspace's no-public-exposure requirement and waived user authentication in FR-14 for this demo. Redeployed the same image with external ingress and the public origin. Anyone on the internet can use it until `allowedIpRanges` is set.
- Against the public URL, the live test passed with synthetic media: GPT-Live session via managed identity, audio both ways, outbound video, the previous demo tool, a camera word read-back and close. A separate session stayed `active` for 265 seconds, so the 240-second ingress request timeout did not cut the server-sent event stream. Longer sessions up to the 900-second limit and the physical kiosk browser are unverified. These historical checks do not validate the documented Frankfurter exchange-rate tool.

### Exchange-rate image-only redeployment

- 2026-12-23: Used Azure CLI against the existing subscription, registry and Container App. `az acr build` succeeded; deployed the resulting image pinned by digest with `az containerapp update --image`. No infrastructure deployment, azd initialization or `azure.yaml` was required. Environment-specific identifiers are omitted.
- The new revision became healthy and ready with 100% traffic. Compared pre/post settings: the existing IP allow rule, all ingress configuration, managed identity, registry configuration, environment variables, scaling and other non-image template settings were unchanged. Read-only RBAC checks confirmed `AcrPull` and `Cognitive Services OpenAI User`; no role assignments were changed.
- Before deployment, build/typecheck, 22 unit/server tests and formatting passed. Against the deployed HTTPS origin, the synthetic-speech Playwright test passed in 53.5 seconds: USD-to-INR Frankfurter tool result, assistant currency captions, outgoing audio/video, incoming audio, visual word recognition and bounded close. Bootstrap returned HTTP 200 with the new exchange-rate scenario. These checks used synthetic media and incurred Azure usage; physical kiosk/browser testing and longer sessions remain unverified.
- Container App update completion preceded revision readiness: an immediate bootstrap probe still saw the old scenario. Wait for the new ready revision and verify application content, not just provisioning success. A temporary Playwright configuration outside the repository needed an `.mts` extension to import the existing ESM configuration using `import.meta.url`.
- 2026-12-23: Repeated deployment attempts were diverted into an azd workflow despite the existing Azure CLI route. The user explicitly requested that future deployments follow the successful CLI procedure. Added mandatory routing in `AGENTS.md` and `.github/copilot-instructions.md`, with the shared procedure in `docs/deployment.md` linked from README. Missing azd artifacts are not a blocker for image-only CLI redeployment; preserve existing resources and non-image settings.

### Workspace documentation

- 2026-12-23: Added a README contents list and `docs/workspace-guide.md` to explain source ownership, TypeScript/Vite build configuration, Playwright/Vitest tests, deployment files and generated folders. The guide distinguishes mocked browser tests from billable Azure integration tests and build/test tooling from the production container runtime. Existing configs, npm scripts and the multi-stage Dockerfile are the implementation evidence; no runtime behavior changed.

### Environment identifier hygiene

- 2026-12-23: Actual Azure target names, subscription IDs, hostnames, revision names and image references had been copied into public configuration and documentation. Replaced them with portable descriptions and committed placeholder templates; preserved the local target in Git-ignored `.env` and `.env.deploy.local`. The deployment script parses targets as data, rejects unresolved/invalid configuration and continues to use image-only Azure CLI deployment.
- Runtime `AZURE_OPENAI_ENDPOINT` is now required from environment configuration rather than a checked-in fallback. Unit/browser fixtures use synthetic endpoints. Existing hosted apps that relied on the baked endpoint need an explicitly authorized container environment setting before deploying the new image; the script must fail rather than silently mutate non-image settings.
- At cleanup time, a read-only check confirmed that the existing hosted container lacked that explicit endpoint setting. No Azure configuration or deployment was changed during the cleanup; the subsequent requested migration/redeployment is recorded below.
- This cleanup does not remove identifiers from Git history, existing clones or built images, and does not change Azure resources. Shared-history rewriting or resource renaming requires separate approval. Non-secret identifiers do not by themselves require credential rotation.
- Validation: 51 unit/server/deployment tests, build/typecheck, formatting and two mocked browser tests passed; the parameterized Bicep template compiled. The populated ignored deployment file passed `deploy:check`, while the unfilled template was rejected without Azure calls. A scan found no configured private target values in tracked text or the committed deployment template.

### Private-configuration Azure redeployment

- 2026-12-23: On the user's subsequent deployment request, resolved the target from ignored local configuration and verified the runtime endpoint against Azure discovery. Read-only role checks confirmed the existing identity's registry-pull and model-inference permissions; no RBAC was changed.
- Added only `AZURE_OPENAI_ENDPOINT` to the configured existing container environment, waited for the migration revision to be ready and compared its settings against the original baseline. The existing image and every other setting were unchanged during this prerequisite migration.
- Ran `npm run deploy` successfully through the private-file-driven Azure CLI script. It performed build/typecheck, unit/deployment tests and formatting, built the image in the existing registry, pinned it by digest and verified the ready/healthy revision and bootstrap response. The final before/after comparison allowed only the new endpoint setting and target container image; ingress/IP restrictions, identity, registry configuration, scaling and other settings were preserved.
- The deployed synthetic-speech live test passed in 52.9 seconds: managed-identity session creation, Frankfurter tool result and assistant currency captions, outgoing microphone/video, incoming audio, visual word recognition and bounded close. This incurred Azure usage. Temporary test configuration/output was removed; no raw media, private transcripts, resource identifiers or endpoints were recorded here. Physical kiosk testing and longer sessions remain unverified.

### Managed identity design clarification

- 2026-12-23: Documented that user-assigned identity is a deployment choice, not an application requirement. The current backend selects it using `AZURE_CLIENT_ID`; without that variable, its `DefaultAzureCredential` path can use a configured system-assigned identity. Either option requires appropriate RBAC and registry configuration. Evidence: credential selection in `src/server/azure-live.ts` and the current user-assigned wiring in `infra/container-app.bicep`. Documentation only; no code, identity, role or Azure configuration was changed.

### Engineering automation inventory

- 2026-12-23: Added [engineering workflow and testing automation](../docs/engineering-and-testing.md), linked from README and the workspace guide. It documents the test layers, synthetic WAV microphone and canvas camera inputs, local/deployed Azure test procedures, private configuration, guarded image deployment and limits of each check. Fixture inspection confirmed mono 16-bit PCM at 16 kHz, about 38 seconds including roughly 30 seconds of initial silence; the test reuses the file rather than generating speech on each run.
- Recorded how the Copilot instruction files guide the inspect/change/verify/refine/document loop, how later scoped subagent work was coordinated and integrated, and how the historical Fusion v1 record differs from later delegation. Distinguished these assistant practices from executable repository tooling: no checked-in CI/scheduler, autonomous development daemon or persistent subagent orchestrator is implemented.
- Evidence was reviewed against npm scripts, Playwright/Vitest configuration and test sources, the deployment script and the historical development-usage record. Documentation only; no new model calls, test-suite execution, deployment or application behavior change was required.

### Post-v1 orchestration evidence review

- 2026-12-23: Reviewed three local Copilot session event logs after the delegation-instruction edit. Added [post-v1 engineering evidence](development-usage-post-v1.md) with an explicit UTC window and sanitized event-derived counts: three background subagent launches, five result reads and four same-task follow-up messages. Cases cover hosted-runtime corrections, documentation parallel to scenario implementation, and deployment-script review/regressions. Preserved the original v1 snapshot rather than retroactively attributing later delegation to it.
- The continued original conversation contains 39 Fusion completion records in that window, all `pattern: single`; the two later logs have no Fusion completion records. Documented that visibility limit and the distinction between configured/first-dispatched models, coding-agent delegation and application Responses delegation. No combined token/cost or speedup claim is justified by these records.
- Correlated assignments, lifecycle events, follow-ups and returned handoffs with the existing engineering evidence. Raw logs, private identifiers and reasoning traces were not copied into the repository. This was a documentation-only retrospective; historical check/deployment results are labeled as such, with no new application tests, deployment or live inference run.
- Condensed the reader-facing record to the observed engineering loop and key takeaways, replacing detailed case timelines and accounting tables while retaining its evidence window and limitations.

### Clone-to-first-run onboarding

- 2026-12-23: Expanded README's local quickstart from cloning and dependency installation through root `.env` configuration, Azure CLI sign-in and the first conversation. Verified against npm launch scripts, the configuration loader and credential selection: both local launch commands read `.env`, inherited environment values take precedence, and `AZURE_CLIENT_ID` selects managed identity rather than the normal local developer credential path. Distinguished runtime settings from deployment-only configuration and startup from actual inference verification. Documentation only; no Azure changes or live sessions.

### End-to-end code walkthrough

- 2026-12-23: Added `docs/code-walkthrough.md`, linked from README and the workspace guide. Traced configuration consumers, browser-created SDP offer/Azure answer, direct WebRTC media, native transcript-to-caption handling, trusted sideband tools and explicit Responses continuation back to Live speech. Azure documentation confirms that client delegation means application-owned orchestration, not necessarily browser execution, and that WebRTC audio is media rather than JSON audio events.
- Kept provider limitations explicit: the app omits the previously rejected eagerness field; Azure's reviewed reference documents `marin` but no complete voice enumeration. Upstream GPT-Live voice examples are labeled as not Azure-validated. The walkthrough distinguishes provider-managed reasoning from Node-owned functions and does not imply a separate application `/responses` request or a complete event/usage dashboard. Documentation only; no application settings, Azure resources or live sessions changed.

### Repository organization and local quality gates

- 2026-12-23: Reviewed the tracked source, configuration, tests, packaging,
  instructions and documentation. Kept conventional root tool configurations
  and existing `src/client`, `src/server`, `src/shared`, `src/scenarios`, `config`,
  `tests`, `scripts`, `infra`, `docs` and `specs` boundaries; no runtime
  restructuring was justified.
- Found three broken Markdown links and an instruction prerequisite pointing to
  the absent `specs/requirements.md`. Added an explicitly synthesized requirements
  index linking the four specifications and distinguishing the implemented demo
  from proposed production targets. Added local file/heading link checks to
  Vitest, without network requests or a new dependency.
- Added a Windows/Linux GitHub Actions workflow for existing non-live build,
  formatting, unit/mocked-deployment and browser checks, with immutable action
  references and read-only permissions. It never authenticates to Azure, runs
  live model tests or deploys. Hosted workflow execution and required branch
  protection remain separate repository-side verification/configuration.
- Git inspection found `core.autocrlf=true` and mixed working-tree line endings.
  Added repository LF text attributes, with the WAV explicitly binary, so fresh
  Windows checkouts do not conflict with Prettier's LF expectation. Existing
  tracked text was already LF in the Git index; no mass rewrite was needed.
- Clarified the log's historical evidence scope and corrected the outdated
  loopback-only instruction to acknowledge the existing explicit hosted mode.
  No application behavior, private environment values or Azure resources changed.
- No license file is present. License selection requires the repository owner's
  legal/publishing decision; this review does not grant reuse rights. Automatic
  dependency updates/scans and production acceptance remain outside these local
  quality gates.
- Local verification: build/typecheck, 67 Vitest cases (including 16 documentation
  files), formatting and both mocked browser cases passed. The new GitHub-hosted
  Windows/Linux matrix has not run from this workspace; verify it after pushing.

### Recorded demo entrypoint

- 2026-12-23: Added a [README video preview](../README.md#watch-the-demo) linking
  to the user's published YouTube recording, with a capability summary based on
  the user's description: live phone visuals, overlapping JPY/USD conversion
  requests, backend reference-rate tools, expressive speech and a Hindi greeting.
  The preview uses YouTube's hosted thumbnail rather than copying camera imagery
  into the repository. This is a demo illustration, not new live-test evidence.

### GitHub discoverability

- 2026-12-23: Replaced the generic README heading and opening with a descriptive
  Azure GPT-Live/WebRTC title and a concise explanation of the implemented
  TypeScript/Node.js voice agent. Preserve the Live Studio name and existing demo,
  onboarding and architecture links; do not imply generated video or production
  readiness.
- Repository metadata uses a concise capability-focused description, relevant
  GitHub discovery topics and the public demo as the About website. Topics are
  not release/version tags. These changes improve descriptive metadata and
  navigation, not a guarantee of search ranking. GitHub renders the README;
  HTML SEO meta tags, hidden keywords and keyword stuffing are not appropriate.
  No Azure runtime, access controls, deployment or application behavior changes
  are part of this publishing update.
- 2026-12-24: The user replaced the demo recording with
  [a new video](https://youtu.be/TfX5beKij0U). Updated the README preview and
  the repository About link. The earlier 480×360 `hqdefault` thumbnail was narrow
  and letterboxed; use the 1280×720 `maxresdefault` thumbnail with `width="100%"`,
  checking that this size exists for any future video.
- 2026-12-25: The public repository already had relevant topics and its About
  link pointed to the video. Updated its About description and made the README
  title, opening and video link more explicit about Microsoft Foundry, GPT-Live
  1.2, live video input and full-duplex voice. A web search returned a cached
  older repository page, not evidence that the current content or video is
  indexed by Google. Changes to the README require publication before crawlers
  can see them.
- GitHub Pages was not enabled. A separate site is optional for repository
  discovery and was not created. Google says crawling can take days to weeks,
  without an indexing guarantee; requesting indexing requires control of a
  Search Console property. A linked thumbnail alone is not an embedded video
  watch page. See [Google's recrawling guidance](https://developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl)
  and [video guidance](https://developers.google.com/search/docs/appearance/video).
  No Azure runtime, deployment or video settings were changed.
