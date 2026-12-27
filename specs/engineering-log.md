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

### Shop the Look requirements discovery

- 2026-12-25: Reviewed the earlier multimodal shopping demo and performed a
  read-only schema inspection of the requested catalog. Its field layout differs
  from the reference demo: the requested index has a searchable description,
  an image filepath and a 1,024-dimensional image vector, but no dedicated
  category, price, product URL or image URL fields. A single sampled filepath
  was not an HTTPS URL; this is not evidence that images are inaccessible or
  that any particular storage mapping is correct.
- Azure MCP's initial schema request returned 401; a read-only request using
  the existing Azure CLI identity succeeded. The cause of the MCP failure is
  unverified. No credentials, product data, resource identifiers or endpoints
  were recorded here; no cloud configuration was changed.
- A vector's dimensions do not establish which embedding model created it.
  Azure's documentation requires compatible embedding models and describes
  each image vector as representing the whole image. Verify model/version and
  decide how to obtain a consented, correctly targeted still before committing
  to image search. Do not infer backend access to Live's WebRTC frames.
- Added a draft [scenario requirements specification](shop-the-look/functional-requirements.md).
  Image-consent and item-selection UX, source-image access, categorization and
  live-test authorization remain open; detailed design and implementation
  depend on resolving them.
- The clarification form returned that the user was unavailable and requested
  pragmatic defaults. Documented a proposed
  [technical design](shop-the-look/technical-design.md) with per-still consent,
  a manual targeting fallback, clearly inferred categories and no assumption
  of permission for billable live tests. Image-source access and embedding
  provenance remain evidence gates, not solved by these defaults.
- Microsoft documents retirement of Azure Vision Image Analysis on
  September 25, 2028 and recommends image-embedding alternatives. The notice
  explicitly scopes the retired API to `/imageanalysis`; applicability to
  `/computervision/retrieval` remains unverified. A future embedding replacement
  may require reindexing because models are not interchangeable. This is a
  planning risk, not authorization to modify the index.
- Further read-only discovery found no vectorizer in the target index and no
  indexer targeting it. A Search service identity has a role on a candidate
  AI Services resource, but this does not establish index embedding provenance
  or application identity access. No source mapping for the catalog's image
  filepaths was found. Obtain the catalog owner's indexing/source information
  and verify backend access before enabling real image or vector retrieval;
  neither a matching dimension nor the earlier demo proves compatibility.
- Started a standalone scenario-owned results component with inferred category
  labels, keyboard-scrollable groups and safe text/image fallbacks. It accepts
  only opaque same-origin product-image paths; the corresponding backend
  endpoint is not implemented and must not redirect externally. The component
  is not registered, mounted or connected to search, so it is not a working
  Shop the Look scenario.
- Component development used synthetic browser fixtures only. Build/typecheck,
  formatting, 69 Vitest cases and all six browser tests passed. An initial
  Vitest placement would have required a browser before the existing CI install
  step, so the four component checks were moved to the Playwright suite. No
  live model or embedding test, manual accessibility review or deployment was
  performed.

### New Shop the Look catalog discovery

- 2026-12-26: The user supplied a new catalog and its indexing pipeline.
  Read-only Search schema and statistics confirmed 42,531 documents, category
  and image URL fields, a 1,024-dimensional non-retrievable `imageVector`,
  and a 1,536-dimensional non-retrievable `textVector`. No query-time vectorizer
  is configured. The pipeline specifies Vision multimodal model `2023-04-15`
  and `text-embedding-3-small`, respectively; its local recorded verifier
  reports successful representative search modes and five missing image URLs.
  No new embedding or live search evaluation was performed.
- The pipeline keeps images at an external retailer CDN and deliberately
  excludes intimate apparel. It has no price, inventory, brand or purchase-link
  fields. Its image-query helper uses URLs, so camera-byte handling and safe
  CDN delivery need separate implementation and verification.
- Read-only role inspection found the existing application identity's direct
  Foundry model role, but no direct Search or Vision role at the checked scopes.
  Group-based/effective access and network reachability were not tested. No
  roles, Azure resources or deployment settings were changed.
- The pipeline's Vision error path can include input and provider responses in
  exceptions. A live adapter must not copy that behavior, because queries and
  image locators may contain private information.
- 2026-12-27: The supplied pipeline description identifies the text embedding
  input as product metadata excluding price. Vision and text-model vectors use
  different embedding spaces; query each field with its compatible model rather
  than comparing vectors across fields.
- 2026-12-27: Microsoft describes Azure AI Search as now called
  [Foundry IQ](https://learn.microsoft.com/en-us/azure/foundry/agents/concepts/what-is-foundry-iq).
  This scenario uses direct search index queries, not a Foundry IQ knowledge base
  or agentic retrieval; the naming update does not change its implementation.

### Shop the Look implementation

- Implemented the scenario as separate prompts, catalog tool, adapter and
  presentation within the existing WebRTC shell. Text search combines keyword
  retrieval with compatible image and text vectors; image search requires a
  separately approved, transient still and permits a keyboard-controlled crop.
  Categories use catalog metadata, with conservative single-category matching.
- Added session-owned capture challenges, cancellation and timeout, stale
  search suppression, and opaque product-image references. The image proxy
  restricts destinations to an explicitly configured host and rejects
  redirects, unsupported types and oversized responses. Catalog and provider
  errors are sanitized; no image, query, transcript or endpoint is logged.
- Synthetic checks covered the catalog adapter, API ownership, capture
  lifecycle, stale results, browser JPEG compatibility, grouped results and
  existing scenario behavior. A standalone capture is not an automatically
  identified object: targeted matching requires the user to select the region.
  Provider continuation ordering under overlapping real delegations remains
  unverified even though synthetic stale-result suppression passes.
- No live model, embedding, Search, CDN or spoken-acknowledgement test was run;
  real relevance, effective identity access, network reachability, image-source
  rights and manual accessibility remain release gates. Runtime settings
  must be supplied privately. No Azure resource, role or deployment was changed.

### Shop the Look live verification

- 2026-12-26: With the user's authorization, configured ignored local runtime
  settings from the supplied indexing pipeline. The signed-in developer identity
  read the catalog and ran two bounded text searches. A catalog image
  self-retrieval returned its source first. A synthetic speech and video
  session completed a catalog search, loaded a product image, exchanged audio
  and video, and showed a search-related assistant caption before results.
  These observations do not establish hosted-identity access or general
  matching quality.
- An initial live cropped-image request stalled: the assistant asked for still
  approval but did not call the tool that opens the approval controls. Changed
  the instructions to delegate image requests before asking the user to approve
  the still, which remains protected by the server-side consent challenge.
  Two subsequent bounded synthetic image flows completed; the latter verified
  that the selected crop produced one group for the requested category.
- The first live-test selector used a Windows path as a Playwright regex and
  matched no tests; a filename pattern selected the intended test. This was
  a runner invocation issue, not evidence about the application.
- Search-related captions appeared before results and inbound audio was
  observed during one live text-search test; that does not prove that the
  acknowledgement was audibly played. Representative relevance, CDN usage
  rights, manual accessibility, hosted managed-identity access and overlapping
  real delegation behavior remain unverified. No Azure resource or role was
  modified and the application was not deployed.

### Accumulated shopping results and scenario views

- 2026-12-26: User observation showed sequential searches replaced prior
  category cards. The browser now retains completed groups for the current
  session, merges matching labels and product IDs, preserves prior results on
  empty or failed searches, and offers an explicit clear control. Results
  remain bounded and are cleared on session end or scenario change.
- Keeping cards alone was insufficient: the server previously revoked their
  image tokens when a later search began. Image references are now
  session-owned, deduplicated and bounded across searches, while ownership
  checks and close cleanup remain in effect. Clearing the visible list does
  not revoke image references before session close.
- A trusted static client registry mounts scenario-owned views inside the
  common media and conversation shell. This keeps future scenario presentation
  out of the generic controller without navigating away from an active WebRTC
  session. The shopping list is not a cart, checkout or order integration.
- The integrated build, 108 unit/API tests and 14 synthetic browser tests
  passed. The first targeted browser invocation found its test port occupied;
  the listener exited before retry, and no process was terminated. No new
  billable live test or Azure deployment was performed for this change.

### Shopping search not invoked in a user session

- 2026-12-26: A user screenshot showed an assistant saying it could not open
  live product listings while backend activity still showed no tool calls.
  The screenshot did not include the scenario selector, so it does not
  establish which scenario was active or why no call was reported.
- The running app advertised both scenarios and defaulted to Live questions,
  which has no catalog tool. Shop the Look must be selected before starting a
  new session; its catalog is searchable but does not provide authoritative
  brand, current price, inventory or retailer purchase links. A previous
  bounded live catalog search passed; it does not prove this session searched
  successfully. The next check is an explicit catalog request in a fresh
  Shop the Look session, observing backend activity and results.

### Automatic frames for shopping

- 2026-12-26: User rejected per-search snapshot and crop prompts. Shop the Look
  now discloses frame transfer before optional camera sharing and automatically
  supplies one current frame when a visual catalog search requests it. The
  server retains session-bound, single-use requests and image validation.
  Camera-off, session close and superseded encoding do not send a stale frame;
  a frame already submitted cannot be recalled.
- A whole-frame image embedding does not isolate a particular object. Image
  retrieval now also uses a compatible target-description vector and keyword
  query; the model supplies the requested category and visible description.
  This may improve focus but is not localization or proof of relevance.
- Build, 113 unit/API tests and 13 synthetic browser tests passed. Two bounded
  synthetic live sessions were run with the local developer identity. The
  second verified exactly one successful automatic frame upload, a requested
  category group and a loaded catalog image; the first ended without waiting
  for image loads, so it did not establish that behavior. These checks do not
  establish representative relevance, real-device behavior, hosted identity
  access or that a user heard an acknowledgement. No Azure resource or
  deployment was changed.
- A later browser-suite run reported an occupied Vite WebSocket port while
  parallel local app processes were running; all 13 tests passed. No existing
  process was stopped, and this warning does not establish hot-reload health.

### Proposed shopping relevance and scenario pages

- 2026-12-26: User reported that a visual multi-category shopping request
  included unrelated categories. Current shopping code passes an empty category
  for multi-category requests and only filters the returned candidates when a
  single category is set. This is a plausible contributor, not proof of the
  individual session's exact model arguments or sole cause.
- The supplied catalog pipeline defines filterable category, `gender`,
  `season` and `usage` fields and records a gender/category filter check.
  The current app selects category metadata and applies its single-category
  check after retrieval, but does not select or filter by `gender`, `season`
  or `usage`. Actual live index values, field coverage and filter support were
  not rechecked for this documentation update.
- Updated proposed requirements and design for a generic landing page and
  scenario-owned pages, explicit per-recipient product preferences, strict
  requested-category filtering, optional compatible secondary suggestions,
  progressive display, climate context and an accessible immersive layout.
  Do not infer a person's gender or department from visual appearance; use a
  stated or confirmed shopping preference instead. Treat catalog labels as
  product metadata, not identity. No application code, Azure resources or
  deployment were changed for this specification update.
- Current `latestOnly` cancellation and one final tool result do not establish
  safe multi-phase behavior or early grounded speech. Verify request/phase
  correlation and actual provider continuation before implementation claims.
  Relevance, catalog coverage, complementary policy and measured latency
  remain open; the recorded implementation estimate is preliminary.

### Shop catalog schema and metadata check

- A read-only Entra-authenticated index and facet query succeeded against the
  selected catalog. Category, department, season, usage and colour metadata
  fields are retrievable, filterable and facetable. The catalog reported
  42,531 records and the department values Men, Women, Unisex, Boys and Girls.
  Season facets included Summer, Fall, Winter, Spring and 21 blank values.
  Article-type labels include `Tshirts`, `Trousers`, `Shorts` and `Sunglasses`.
- Two count-only checks combining an exact article type with Men or Unisex
  returned only the requested category and departments in their facets. This
  validates that simple filter shape against the live index, not the complete
  hybrid/vector search pipeline or the suitability of any particular result.
- The same schema check confirmed non-retrievable, searchable image and text
  vector fields with 1,024 and 1,536 dimensions respectively. Schema shape
  alone does not establish embedding provenance or semantic compatibility.
- Two read-only hybrid queries using a synthetic unit vector, pre-filtering,
  and Men-or-Unisex department constraints returned 20 records apiece; every
  returned record matched its requested article type and department. No model
  or embedding service was invoked. This checks the Search request shape and
  filtering, not end-to-end embedding behavior or relevance.

### Scenario-owned shopping experience

- Implemented the landing page and separately registered scenario layouts over
  the shared WebRTC runtime. Navigation confirms an active-session exit,
  stops capture, waits for bounded close and suppresses stale events.
- Shopping now validates a bounded category and department policy before
  querying and checks returned metadata again. User-stated preferences and
  unisex inclusion choices are session-only and isolated by designated
  recipient; appearance, voice and relationships are not evidence of a
  department preference. An explicitly exclusive request suppresses
  companions, and multiple requested categories do not add companions.
- Request-correlated primary cards arrive before optional secondary cards;
  distinct request/recipient history, terminal status, explicit errors and
  accessible horizontal rails preserve context across searches. No separate
  early spoken continuation is claimed. Whole-frame embeddings do not isolate
  the target item or establish visual similarity or outfit compatibility.
- The integrated build and formatting check passed, along with 155 unit/API
  and 21 synthetic browser tests. The browser runner reported an occupied Vite
  HMR port but completed all tests; no unrelated process was stopped. An
  initially broken documentation heading link was corrected before the final
  passing run.
- Three subagents handled the shopping backend, shopping presentation and
  scenario navigation in separate file scopes. The integration used no new
  billable model/embedding test and made no deployment or Azure resource
  changes. The new tool schema and conversational interpretation, real
  search relevance, audible acknowledgement, hosted identity, manual
  screen-reader use and real-device behavior remain unverified. A separately
  authorized, bounded live evaluation and representative relevance review
  are the next acceptance checks.
- These are aggregate schema and metadata observations, not evidence that
  any particular item is relevant, available for purchase or correctly
  classified. A missing season must not exclude an otherwise suitable result;
  seasonal context is a soft signal, not a weather forecast.

### Shop carousel containment

- The user observed product cards extending outside their result frame. A
  grid item's automatic minimum width expanded the rail beyond the available
  space; allowing the category group to shrink confines overflow to its
  horizontally scrollable rail.
- Synthetic browser checks reproduced the overflow at desktop and mobile
  widths before the fix. Afterward, 16 shopping browser tests passed,
  including primary and secondary frame bounds, keyboard scrolling and access
  to the last card. The build, formatting and documentation-link checks
  passed. The test server reported the known occupied HMR port; no existing
  user process was stopped.

### Shop catalog price evidence

- Read-only index inspection confirmed `price` is retrievable, filterable,
  sortable `Edm.Int32` and `currency` is retrievable, filterable, sortable
  `Edm.String`. At the check, all 42,531 records had INR and non-null prices.
  The supplied indexing pipeline generates demo prices; they are not verified
  current retailer offers.
- Read-only synthetic-vector hybrid queries with strict and inclusive upper
  bounds, a decimal upper bound, an inclusive range and a strict lower bound
  each succeeded and returned only records meeting the specified price and
  currency constraints. These checks do not exercise conversational parsing,
  embeddings, image search or the application integration.
- Implemented validated INR catalog prices and per-item budget bounds in
  scenario-owned search and cards. Budget prefilters and returned records are
  checked independently; identified recipients retain their own session
  budget. The focused backend tests cover boundaries, invalid prices,
  follow-ups and cancellation; browser tests cover displayed prices and stale
  updates. The full unit suite passed (188 tests), the shopping browser suite
  passed (19 tests), and build and formatting checks passed.
- A Windows path passed directly as a Playwright file regex matched no tests;
  rerunning with the scenario name matched and passed the intended suite. The
  known occupied HMR-port warning remained; no other process was stopped.
  Actual spoken budget interpretation and the empty-range Foundry IQ search filter
  have not been verified live. The synthetic queries do not establish either.

### Shop shoe and sock search

- The screenshot showed field definitions, not category values. Read-only
  aggregate facets confirmed that generic shoes span several article types
  within a Shoes subcategory, while Socks is an article type. The existing
  allowlist had neither generic shoes nor socks and treated an unspecified
  catalog range as requiring clarification. This explains the identified code
  limitations, not the exact unrecorded arguments from the user's session.
- The Shoes subcategory contains two Sandals records and the Socks subcategory
  includes Booties. A reviewed shoe article-type mapping and an exact Socks
  mapping therefore constrain and revalidate results. A separate range
  selection defaults to all supported catalog ranges when unspecified,
  remains visible and correctable, and does not infer a person's preference.
  Stated recipient preferences and budgets retain their existing isolation.
- Read-only hybrid queries with a synthetic vector, a men's/unisex range and
  an INR price ceiling returned 20 shoes and 20 socks, with no records outside
  their respective reviewed categories, range or price constraints. They do
  not verify embeddings, relevance, spoken interpretation or deployed
  behavior. The focused backend and documentation checks passed (142 tests),
  as did the shopping browser suite (19 tests), build and formatting.
  Browser testing again reported the occupied HMR port; no process was stopped.

### Shop dynamic taxonomy and style confirmation

- The previous category and shoe-type allowlists required code changes when
  the catalog changed. Shopping now discovers master categories, subcategories,
  article types and master/subcategory relationships from bounded Search
  facets, lazily on first shopping use with a 60-second process cache. A
  separate reviewed companion policy remains curated. The server validates
  and escapes resolved field/value filters and rechecks returned metadata.
  Taxonomy errors, ambiguity and truncation fail explicitly.
- A read-only developer-identity check returned seven master categories,
  44 subcategories and 135 article types. It resolved shoes to a subcategory
  and socks to an article type. Synthetic-vector queries with recipient and
  price constraints returned 20 records for each selected field with no
  metadata constraint violations. Catalog classifications can be imperfect;
  for example the Shoes subcategory includes records labeled Sandals. These
  checks do not prove relevance.
- The initial live taxonomy attempt timed out after ten seconds; repeated
  credential acquisition for each facet query was a possible contributor,
  not a proven cause. One token per refresh and a bounded 30-second deadline
  resolved the observed failure on the next check.
  A timeout is now reported distinctly from a user cancellation.
- Unknown recipient style choices now require a stated or confirmed selection
  before a search, rather than silently defaulting to all. A tentative garment
  styling suggestion is not proof of a person's identity or preference.
  Recipient choices stay session-local; spoken confirmation and correct
  real-time model tool use remain unverified. Prompt instructions and
  model-provided tool arguments are not independent proof of confirmation.
- One subagent implemented the taxonomy adapter and its tests; the lead
  integrated orchestration, presentation, documentation and tests. No Azure
  resources were changed and no billable model or embedding test was run.
  The final unit/integration suite passed (235 tests), as did the shopping
  browser suite (19 tests), build, typecheck and formatting. The known
  occupied HMR-port warning did not prevent the browser tests from passing.

### Shop layout and latency assessment

- The supplied print capture shows expanded shopping history; its reflow does
  not establish the live viewport layout. The shopping stylesheet uses equal
  desktop columns, while captions are bounded and result history can grow.
- The tool emits primary groups before it finishes optional companion searches,
  but the sideband sends its function output and requests model continuation
  only after the handler completes. This can put cards ahead of grounded speech;
  no stage-level or end-to-end live latency was measured in this assessment.
- Text and vision vectorization are currently sequential, and per-category
  searches can repeat compatible work. Taxonomy refresh and product image
  fetching are other possible contributors, not established bottlenecks.
  Measure privacy-safe stage durations on cold and warm runs before prioritizing
  parallelization, request-scoped reuse or taxonomy warming. Earlier grounded
  speech needs provider-validated continuation and cancellation behavior.

### Shop synthetic latency checks

- Two bounded synthetic text-shopping runs after adding stage timings both
  completed. First primary cards reached the DOM about 8.8 and 10.0 seconds
  after the search notice; complete notices took about 15.7 and 18.5 seconds.
  The first output-caption deltas after completion arrived about 1.9 and
  3.9 seconds later. Caption deltas are not proof of audible playback.
- Each run performed a taxonomy refresh, taking about 4.6 and 8.7 seconds;
  neither establishes a warm-cache comparison. On this local configuration,
  individual cognitive and Search token acquisitions took roughly 2.9–3.8
  seconds each, including repeated acquisitions for a later category query.
  These small, synthetic samples are diagnostic evidence, not an SLA or a
  before/after performance benchmark. No raw captions, images, identifiers or
  endpoint settings are recorded here.
- After request-scoped token reuse and parallel authentication, two synthetic
  text runs reached first cards in about 6.7 and 13.6 seconds. The slower run
  refreshed taxonomy during the search after an earlier cached lookup; the
  refresh alone took about 5.7 seconds. This is too small and variable a sample
  for an improvement claim. Two synthetic image runs produced one successful
  automatic-frame search; the other completed taxonomy discovery but did not
  initiate a search within the test timeout. Its cause is not established.
- Nonblocking Shop-session taxonomy warming now shares refreshes across callers
  and keeps the existing 60-second freshness and fail-closed behavior. In two
  subsequent text runs, first-card DOM insertion took about 6.2 and 6.0 seconds
  after search notice; caption-to-notice took about 2.1 and 10.6 seconds. The
  first run used prewarmed taxonomy, while the second warm cache expired before
  its taxonomy tool call and refreshed for about 9.8 seconds. Completion-to-next
  output-caption delta took about 4.2 and 4.1 seconds. These are small synthetic
  samples, not evidence of audible playback, a latency guarantee or a controlled
  improvement.
- With a revised synthetic camera request explicitly naming the recipient, two
  further live runs returned products but the model delegated text searches
  instead of submitting a camera frame, so the image-path assertions failed.
  The earlier timeout and these mode-selection failures are unresolved; synthetic
  browser tests verify the automatic-frame mechanics, not the model's choice
  or visual relevance. Do not equate product results with verified image search.
- Two subagents handled the shopping UI/browser tests and backend search
  optimization/taxonomy warming respectively; the integration also added
  privacy-limited diagnostics and reviewed the asynchronous warmup failure path.

### Shop session shortlist

- Added product selection and a separate, bounded in-memory shortlist to the
  shopping view. Product IDs deduplicate across current and earlier results;
  toggles stay synchronized, and individual removal and clearing are distinct
  from clearing search results. The list resets with the session or scenario
  and does not create an order or send selection state to the server or model.
  Displayed product images continue to use the existing backend image proxy.
- Browser coverage exercises keyboard controls, focus across progressive
  results, secondary and historical products, duplicate IDs, session and
  scenario cleanup, and absence of browser-storage changes or selection
  requests in the tested no-image flow. The shortlist is an exploratory UI,
  not verified pricing, stock, checkout or purchase integration.
- The initial full browser run exposed a keyboard-order assertion that
  preceded the new shortlist control. Updated the assertion to verify the
  shortlist summary and the following results control are reachable in order;
  the subsequent full browser run passed all 35 cases. The build, formatting
  check and 262 unit/integration cases also passed.
- One subagent owned scenario requirements, design and README updates while
  the lead implemented and verified the shopping interface and tests.

### Shop catalog discovery

- Added an optional, searchable product-type overlay that loads catalog-wide
  article facets and counts on demand before or during a session. Counts
  represent indexed records, not live stock. They use the existing 60-second
  taxonomy cache; invalid, incomplete or excessive responses fail visibly
  instead of falling back to a hard-coded list.
- Scenario routes are registered through the trusted server registry. During
  integration, mixed-case API paths were found to bypass a case-sensitive
  middleware check; the check now matches Express routing, including owner,
  host, origin and no-store handling. A separate eight-waiter limit for catalog
  browsing preserves shared refresh capacity for shopping tools.
- A read-only probe through bootstrap and the new endpoint returned 135
  validated article types from the configured catalog. All 291 unit and
  integration tests and 38 browser tests passed, as did the build and
  formatting checks. The browser test server reported the pre-existing Vite
  HMR port conflict; it did not prevent the tests from passing.
- One subagent owned the scenario facet/API implementation and backend tests;
  the lead integrated the shopping UI, documentation and verification.

### Shop search activity

- Added a scenario-owned activity indicator driven by actual backend embedding
  and hybrid-search operations, including their success or failure. Concurrent
  operations are correlated individually; reused request-scoped embeddings do
  not produce fictitious work. Image embedding is labeled as using the whole
  frame. Stale and cancelled session events are suppressed, and activity
  notices omit queries, media, vectors and provider data.
- Existing adapter tests verify both hybrid request shapes: text keywords with
  Vision text and text-model vectors; and image-target keywords with whole-frame
  and target-text Vision vectors. Relevance and the live model's choice of
  image versus text mode remain separate, unverified behaviors.
- The first focused test run exposed a newly added test accidentally nested
  inside an existing test; moving it to suite scope resolved the failure.
  The integrated unit/integration suite passed 297 tests, the browser suite
  passed 41, and build and formatting checks passed. A subsequent focused
  browser run also passed the new bounded-activity case. The pre-existing
  Vite HMR port warning did not prevent browser testing. No new Azure
  live-media test was run for this change.
- One subagent owned the shopping presentation and focused browser tests; the
  lead implemented backend activity events, integration tests and documentation.

### Shop spoken result summaries

- Updated the shopping Live and Responses instructions to summarize returned
  categories after searches instead of narrating individual cards by default.
  Explicitly requested, identifiable items may still be discussed using
  returned details; ambiguous references require clarification. The prompts
  do not imply that the model knows which card is visible or shortlisted.
- A focused check confirms both instructions are included in the session
  configuration and remain specific to shopping; existing orchestration tests
  cover returned products, empty and partial failures. The first test run found
  the new suite nested inside another test; moving it to suite scope resolved
  the failure. The focused 50 tests, build and formatting checks passed.
- This is probabilistic model guidance, not deterministic audio/card
  synchronization. No new Azure live-media evaluation was run, so adherence and
  audible playback remain unverified. No subagent was used for this small,
  tightly coupled instruction change.

### Development WebSocket port conflict

- Vite middleware had hot module replacement disabled, but Vite 8 separately
  enabled its development WebSocket on port 24678. Two development instances
  reproduced the warning even though both application servers were usable.
  Disabling Vite's WebSocket as well removes the conflict without changing the
  application's WebRTC media or Azure control sideband.
- A regression test starts two application instances on separate loopback
  ports and verifies both serve the client without the warning. It failed before
  the change and passed afterward; build and typecheck also passed. No existing
  process was stopped.

### Shop deployment preflight

- The existing Container App uses a user-assigned managed identity, but its
  container lacks all six shopping runtime settings. The local configuration
  resolves to existing Search, Vision and embedding resources, and the text
  embedding deployment is provisioned.
- The identity already has an OpenAI inference role on the embedding
  resource, but no inherited or direct role assignment was found for the
  shopping index or Vision resource. An index-scoped Search Index Data Reader
  assignment was added and verified. The standard Vision user role also
  permits listing account keys, so its suitability for least-privilege access
  requires care; do not assume it is inference-only. The data-plane-only
  alternative is in preview and its Vision embedding access remains unverified.
- Azure's published provider operations include separate Vision image and text
  vectorization actions. No existing custom role containing both exact
  actions was found; whether a role restricted to those actions is sufficient
  for these API calls still requires a deployed-identity check.
- No image, application configuration or Vision role was changed during this
  preflight. An image-only deployment cannot enable shopping without the
  missing settings; configuration changes and Vision data-plane access must
  be resolved before a deployed shopping verification can succeed.

### Shop deployment

- After separate authorization, six shopping settings were added without
  changing the previous image or existing app settings. A custom role limited
  to the two published Vision vectorization data actions was created and
  assigned at the Vision resource; it does not grant account key access.
- The image was built in the existing registry and deployed by digest. The new
  revision was healthy and received all traffic, existing non-image settings
  were preserved, and deployed bootstrap advertised shopping. Catalog browsing
  returned populated article types through the app's managed identity.
- Local build, 299 unit/integration tests, 42 browser tests and formatting
  checks passed. Three synthetic deployed voice checks connected but did not
  trigger a product search, including one retry with a different audio format
  and timing. This does not establish a product defect; a user reported that
  the deployed app worked manually.
- A separate synthetic check executed inside the running container using its
  managed identity. Vision image and text vectorization and the text embedding
  deployment returned valid vectors, and both image-plus-keyword and
  text-plus-keyword hybrid searches returned catalog results. This verifies
  the scoped Vision role and service integration, not the live model's
  selection of image mode or the failed synthetic voice test.

### Front and back camera selection

- Added browser-default, front and back camera choices to the shared media
  controls. Switching releases the previous camera before acquiring the new
  facing, updates the existing WebRTC sender and leaves microphone capture
  running. Failed switches leave the camera off; late captures are stopped.
- Synthetic browser checks cover requested facing constraints, sender and
  preview replacement, microphone continuity, unavailable cameras and capture
  completing after session close. Build, formatting, 299 unit/integration tests
  and 44 browser tests passed. Real phone cameras, browser-specific facing
  support and deployed behavior have not been verified; no deployment or
  Azure live-media session was performed.

### Camera selection deployment

- Deployed the updated image by digest to the existing Container App using the
  Azure CLI deployment script. The managed identity's registry-pull and Live
  inference roles were verified beforehand. The new revision became healthy
  and received all traffic; the script verified non-image settings unchanged.
- The deployed page and JavaScript contain the camera selector and facing-mode
  track replacement, and bootstrap advertises both scenarios. No billable
  Live session or physical front/back camera test was run for this deployment.

### Shopping frame-transfer documentation

- Clarified the shared architecture and shopping sequence: the backend emits a
  session-bound capture request over SSE, the browser captures its current
  camera preview, and a separate HTTPS POST supplies a JPEG for Vision embedding.
  The backend does not receive the continuous WebRTC video stream.
- Documented that capture happens after request validation and category
  resolution, and that one frame can serve multiple categories. The update
  describes existing code; it does not change runtime behavior or add live
  verification.
