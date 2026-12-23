# Live Studio: video + audio agent

A working local browser application for the first **Live questions** scenario:

- Microphone input, live camera input and spoken replies over **one WebRTC connection** to Azure GPT-Live.
- Full-duplex conversation, independent camera sharing and microphone mute, a local preview, and streaming user/agent captions.
- A server-side `get_exchange_rate` tool that looks up the latest available Frankfurter reference rate for a currency pair, such as USD to INR.
- Reusable media/session/caption modules; scenario prompts and tools live separately under `src/scenarios`.

## Contents

- [Run locally](#run-locally)
- [Container Apps](#container-apps) and [Azure CLI deployment runbook](docs/deployment.md)
- [How it works](#how-it-works)
- [Configuration and extension](#configuration-and-extension)
- [Workspace guide: files, tooling and their purposes](docs/workspace-guide.md)
- [Verification](#verification)
- [Engineering workflow and testing automation](docs/engineering-and-testing.md)
- [Post-v1 Copilot orchestration evidence](specs/development-usage-post-v1.md)
- [Boundaries and troubleshooting](#boundaries-and-troubleshooting)

## Run locally

Requires **Node.js 22.18+**, npm, an Azure CLI sign-in or managed identity with inference permissions, and a current desktop Chromium-based browser with microphone/camera support.

```powershell
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Set AZURE_OPENAI_ENDPOINT in .env to your Azure resource endpoint.
az login
npm run dev
```

Open **http://127.0.0.1:3000**. Select **Start conversation** and allow microphone access. Then select **Share camera** if wanted. Ask **“How many Indian rupees is one US dollar?”** The trusted Node.js backend calls [Frankfurter's public v2 API](https://frankfurter.dev/) and returns the base currency, quote currency, rate, date and source.

Frankfurter rates are the latest available **reference rates**, not live executable trading rates. The public service is keyless but has no uptime guarantee. A failed or unavailable lookup is reported as an error rather than replaced with a fabricated rate. The tool accepts `base_currency` and `quote_currency` as uppercase three-letter currency codes.

`config/communication.json` contains portable defaults such as the `gpt-live-1.2` and `gpt-6-luna` deployment names. The Azure resource endpoint must be set using `AZURE_OPENAI_ENDPOINT` in your ignored `.env` or server environment; there is no checked-in environment-specific endpoint. Set `AZURE_LIVE_DEPLOYMENT` and `AZURE_RESPONSES_DEPLOYMENT` if your deployment names differ. Do not overwrite an existing `.env` when setting up the project. No resources are created by this application and no API keys are used.

When using managed identity, grant the identity the appropriate Azure OpenAI inference role at the resource scope. `AZURE_CLIENT_ID` selects a user-assigned managed identity; otherwise `DefaultAzureCredential` supports local Azure CLI identity or the environment's default managed identity. Do not put credentials in the client or source control.

Press **F5** in VS Code to run the local browser-app launch configuration. This app is not a Python hosted agent and does not use Agent Inspector. Restart the server after backend/config changes. For built assets:

```powershell
npm run build
npm start
```

## Container Apps

Use the [Azure CLI deployment runbook](docs/deployment.md) for subsequent
deployments. This repository uses `az`, not azd.

The exchange-rate version was deployed and verified on 2026-12-23.
Environment-specific resource names and URLs are intentionally not published.
Its existing IP allow rule and managed
identity were preserved. Synthetic speech verified the deployed backend's
Frankfurter tool, full-duplex audio and video input.
The subsequent configuration-hygiene update was also deployed on that date:
the hosted endpoint now comes from the container environment rather than a
checked-in default. The private-file-driven deployment script completed and
the deployed synthetic-media round trip passed.

The Dockerfile builds the application without local Docker using `az acr build`;
`.dockerignore` limits the uploaded build context to required source files.
`infra/container-app.bicep` deploys a single-replica app with **public HTTPS
ingress and no user sign-in**, using an existing user-assigned managed identity.
Set `BIND_HOST=0.0.0.0` and `ALLOWED_ORIGINS` to the exact HTTPS app origin; the
default bind and origins remain local-only. Set `AZURE_CLIENT_ID` to the assigned
identity's client ID.

While `allowedIpRanges` is empty, anyone on the internet can use the app and incur
model charges. To restrict it, redeploy with that parameter set to the allowed
CIDR ranges. Rules added only in the portal are overwritten by the next template
deployment. The one always-on replica incurs compute charges; horizontal scaling
is unsafe until session ownership is shared or requests are routed to their
owning replica.

For application-only redeployments, copy `.env.deploy.example` to the ignored
`.env.deploy.local` and fill in the existing target values. Run
`npm run deploy:check` to validate configuration without Azure calls, then
`npm run deploy` when deployment is requested. The script uses Azure CLI
`az acr build` followed by `az containerapp update --image` with the built image
digest. It requires the runtime endpoint to be configured on the existing app;
see the runbook's migration note. No `azure.yaml` is
required. Verify the new revision is healthy and ingress/identity settings are
unchanged; do not reapply the Bicep template merely to update code.

## How it works

The browser offers audio, a send-only H.264 video transceiver and a data channel. The Node backend obtains an Entra token and exchanges SDP with Azure's `/openai/v1/live/sessions`. The browser then streams media directly to Azure. An authenticated backend **WebSocket sideband carries control/tool events only**; primary media is never relayed over WebSockets.

GPT-Live delegates exchange-rate questions to the configured Responses deployment. Its function-call event reaches the trusted backend, which validates the active scenario, tool name and arguments, calls Frankfurter's public v2 reference-rate API over HTTPS, submits the result and continues the response. The API result contract is `{ base, quote, rate, date, source }`, with `source` identifying Frankfurter. The UI shows server-originated tool activity over same-origin server-sent events. This external lookup is performed by the backend; browser media remains on WebRTC and the optional authenticated sideband carries control/tool events only.

Camera sharing starts off and can be stopped/resumed without restarting audio. End stops capture immediately and awaits bounded Azure finalization. Closing the tab requests cleanup; a server lease handles lost browsers. No raw media, SDP or transcripts are saved by this app. Azure data-handling/billing policies still apply; captions are approximate and do not prove audio playback.

## Configuration and extension

`config/communication.json` contains portable server-side deployment defaults, voice, connection/close/lease timeouts and concurrency cap. It is schema-validated; unknown settings are rejected. Environment-specific endpoints and deployment targets belong in ignored environment files or Azure settings, not tracked configuration or documentation. The tested Azure endpoint rejects OpenAI's `speech_eagerness`, so it is intentionally absent.

`src/scenarios/live-questions/index.ts` owns this scenario's metadata, conversational instructions, backend instructions, tool schema and read-only handler. Add future scenarios there and register them in `src/server/scenarios.ts`; the shared WebRTC code does not need modification. Additional scenarios and in-session switching are deliberately deferred for this first base-experience slice.

See the [workspace guide](docs/workspace-guide.md) for the source-file map,
Playwright tests, TypeScript/Vite configurations, generated folders and what
actually runs in the deployed container.

## Verification

See [engineering workflow and testing automation](docs/engineering-and-testing.md)
for the test layers, synthetic WAV/camera inputs, local versus deployed Azure
verification, safeguards and Copilot/subagent engineering practices.

```powershell
npm run build
npm run format:check
npm test
npm run test:browser
# Calls real Azure deployments and incurs usage charges:
npm run test:live
```

Browser tests use synthetic microphone/camera devices, not your actual devices. On Windows they use installed Edge; set `PLAYWRIGHT_CHANNEL=chrome` to use installed Chrome. On other platforms install Playwright's Chromium if it is missing (`npx playwright install chromium`).

The live test uses a checked-in synthetic WAV to ask the USD-to-INR question over the microphone, exercises the backend tool, checks the spoken-response captions, and verifies WebRTC audio/video, visual word recognition and graceful close. Set `LIVE_AUDIO_FILE` to an absolute path to use a different synthetic WAV; allow around 30 seconds of initial silence for connection setup. No real user recording is needed.

Headless tests disable GPU video acceleration because the tested environment's accelerated path ended camera capture before video packets were sent. Normal interactive browsers retain their own settings. If real-device sharing ends, the UI reports it and keeps voice available; retry sharing or check the browser's camera/graphics settings.

## Boundaries and troubleshooting

**Demo only:** by default the server binds to `127.0.0.1`, restricts Host/Origin and scopes sessions with an HttpOnly SameSite ownership cookie. An explicitly configured container deployment is also supported. It does **not** implement user sign-in, distributed state or a production SLA; the cookie and Host/Origin checks are not authentication.

- **Authentication failure:** ensure `az login` uses the intended identity/subscription and that identity has inference permissions. The app does not change RBAC automatically.
- **Azure HTTP rejection:** the UI reports status/code/parameter without exposing tokens or SDP. Check the exact deployment name and Azure GPT-Live contract, not the generic Realtime API.
- **No connection:** check outbound Azure media/ICE connectivity and browser WebRTC support. There is no WebSocket media fallback.
- **Camera/audio blocked:** grant permissions from the browser UI; a missing/denied camera does not require ending voice. Use the audio playback control if autoplay is blocked. Headphones help prevent acoustic feedback.
- **Finalization unconfirmed:** local capture has stopped, but final provider usage was not received. Do not interpret that as zero billed usage.

See the [requirements and design](specs/solution-design.md), [engineering log](specs/engineering-log.md), [version 1 development usage](specs/development-usage-v1.md), and [agent instructions](AGENTS.md). Production NFR targets remain proposals, not measured guarantees.
