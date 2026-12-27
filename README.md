# Microsoft Foundry GPT-Live 1.2 Demo: Live Video and Voice with WebRTC

**Live Studio** is a browser-based demo of **GPT-Live 1.2 in Microsoft Foundry**.
It combines live camera video input, full-duplex voice conversation and trusted
server-side tool calling using **Azure GPT-Live**, **WebRTC**, **TypeScript**
and **Node.js**. Video is input; the agent responds with audio and text.

The implemented **Live questions** scenario provides:

- Microphone input, live camera input and spoken replies over **one WebRTC connection** to Azure GPT-Live.
- Full-duplex conversation, independent camera sharing and microphone mute, a local preview, and streaming user/agent captions.
- A server-side `get_exchange_rate` tool that looks up the latest available Frankfurter reference rate for a currency pair, such as USD to INR.
- Reusable media/session/caption modules; scenario prompts and tools live separately under `src/scenarios`.

The **Shop the Look** scenario adds text and automatic shared-camera-frame
catalog search, with requested-category product rails and separately labeled
companion suggestions. It keeps recipient style choices for the current
session, asks rather than guessing, and does not infer a person's gender from
appearance. Primary cards can appear before optional companions. Bounded live
checks exercised the earlier implementation with a developer identity;
relevance, hosted identity access and audible acknowledgement for this
revision remain unverified.

Choose an experience on the landing page to open its own layout. The pages
share the conversation and media runtime, while shopping owns its product
presentation. Returning to the landing page ends any active session.
Catalog suggestions are not a shopping cart or a way to place orders.

## Contents

- [Watch the demo](#watch-the-demo)
- [Clone, configure and run locally](#run-locally)
- [Container Apps](#container-apps) and [Azure CLI deployment runbook](docs/deployment.md)
- [How it works](#how-it-works)
- [End-to-end code walkthrough](docs/code-walkthrough.md)
- [Configuration and extension](#configuration-and-extension)
- [Workspace guide: files, tooling and their purposes](docs/workspace-guide.md)
- [Verification](#verification)
- [Engineering workflow and testing automation](docs/engineering-and-testing.md)
- [Post-v1 Copilot orchestration evidence](specs/development-usage-post-v1.md)
- [Boundaries and troubleshooting](#boundaries-and-troubleshooting)

## Watch the demo

<a href="https://youtu.be/TfX5beKij0U">
  <img src="https://i.ytimg.com/vi/TfX5beKij0U/maxresdefault.jpg" alt="Watch the Azure GPT-Live demo: live vision, full-duplex conversation and backend tools" width="100%">
</a>

**I interrupted an AI mid-task — and it kept up (GPT-Live 1.2 demo)**

[Watch the GPT-Live 1.2 live video and voice demo on YouTube](https://youtu.be/TfX5beKij0U).
The recorded conversation showcases:

- **Live visual understanding:** enable the camera and show a phone; the assistant
  describes visible details such as its apparent brand, wallpaper and displayed date.
- **Listening while speaking:** ask for USD-to-INR conversion while the assistant
  is still answering a JPY-to-INR question. It acknowledges the additional request
  and addresses both, demonstrating full-duplex conversation rather than a rigid
  turn-by-turn exchange.
- **Tool-backed currency answers:** the exchange-rate scenario uses GPT-Live's
  Responses delegation and a trusted Node.js tool to retrieve Frankfurter
  reference rates for Japanese yen and US dollars against Indian rupees.
- **Expressive speech:** ask for a joke delivered with emotion, shifting from
  practical assistance to a more playful speaking style.
- **Multilingual conversation:** ask for a greeting in Hindi before ending
  the session.

## Run locally

**Local application settings go in one place: `.env` in the repository root.**
Both `npm run dev` and `npm start` load it automatically. Azure sign-in is handled
separately by Azure CLI; no API key or browser-side environment file is needed.

Before starting, you need:

- **Git**, **Node.js 22.18+** with npm, and **Azure CLI** installed.
- A current desktop **Edge or Chrome**, a microphone, and optionally a camera.
- An existing Azure OpenAI resource in Microsoft Foundry with a GPT-Live
  deployment and a compatible Responses deployment, available quota and network
  access. The defaults are deployment names `gpt-live-1.2` and `gpt-6-luna`;
  use your actual deployment names if different.
- Your Azure sign-in must have inference access to that resource, such as
  **Cognitive Services OpenAI User** at the resource scope. Ask the resource
  owner to grant access if needed; cloning/running the app does not create
  deployments or grant permissions.

The examples below use **PowerShell**. Docker and Playwright browser installation
are not required to run the app locally.

### 1. Clone and install

```powershell
git clone https://github.com/MSFT-Innovation-Hub-India/azure-live-video-agent.git
Set-Location azure-live-video-agent
npm ci
```

### 2. Configure your local environment

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Open `.env` in your editor and fill in the values:

| Variable | What to set |
|---|---|
| `AZURE_OPENAI_ENDPOINT` | **Required.** Replace the placeholder with your Azure OpenAI resource endpoint, such as `https://<your-resource>.openai.azure.com`. Use the resource endpoint, not a Foundry project URL or a URL containing `/openai/v1`. |
| `AZURE_LIVE_DEPLOYMENT` | Your GPT-Live deployment name. The template uses `gpt-live-1.2`. |
| `AZURE_RESPONSES_DEPLOYMENT` | Your compatible Responses deployment name. The template uses `gpt-6-luna`. |
| `AZURE_CLIENT_ID` | **Leave commented out/unset for normal local development.** It selects a user-assigned managed identity on an Azure host; setting it locally bypasses the normal developer credential path. |
| `PORT` | Optional; defaults to `3000`. If changed, use that port in the browser URL below. |

`.env` is Git-ignored; never commit your populated file. Keep the portable defaults
in `config/communication.json` unchanged for normal setup. No `VITE_*` variables
or frontend configuration edits are needed, and Azure credentials stay on the
Node.js backend.

For **Shop the Look**, also configure the six `SHOP_*` settings documented in
`.env.example`: the Search service and index, Vision endpoint, Foundry
embeddings endpoint and deployment, and the exact approved product-image host.
The existing index must use Vision multimodal `2023-04-15` image vectors and
1,536-dimensional `text-embedding-3-small` text vectors. The backend identity
needs effective access to the Search index, Vision and embedding deployment.
These settings are separate from the Live model settings; the app neither
creates resources nor grants roles. Confirm image-source usage rights before
enabling the proxy. The selected index includes INR demo prices; these are not
verified current retailer prices. It supplies no verified stock or purchase
links.

For background on the index and its preparation, see the
[image catalog indexing pipeline](https://github.com/MSFT-Innovation-Hub-India/image-catalog-index-pipeline).
Its `textVector` is a 1,536-dimensional `text-embedding-3-small` embedding of
product metadata (gender, category, article type, colour, season, year, usage
and product name), excluding price. Its `imageVector` is a 1,024-dimensional
Azure Vision multimodal embedding of the product image, not the image itself.
The pipeline reported five products without image URLs or image vectors.
Text searches query both vector fields using their respective embedding models;
image searches query `imageVector` using the shared frame and, when available,
the target description. The two vector fields use different embedding spaces
and their vectors must not be compared directly.

Microsoft now calls Azure AI Search [Foundry IQ](https://learn.microsoft.com/en-us/azure/foundry/agents/concepts/what-is-foundry-iq).
This app queries the search index directly; it does not use a Foundry IQ
knowledge base or agentic retrieval. Foundry IQ offers an
[Azure Vision multimodal embeddings skill](https://learn.microsoft.com/en-us/azure/search/cognitive-search-skill-vision-vectorize)
for indexing images and text (public preview). For direct API use, see
[image retrieval using multimodal embeddings in Foundry Tools](https://learn.microsoft.com/en-us/azure/ai-services/computer-vision/how-to/image-retrieval?tabs=csharp).
This app calls the Vision API directly; it does not require the indexing skill.

![Search index fields, including 1,024-dimensional imageVector and 1,536-dimensional textVector](docs/images/shop-search-index.png)

*Search index schema snapshot; document counts and storage may change.*

For localhost, leave `BIND_HOST`, `ALLOWED_HOSTS` and `ALLOWED_ORIGINS` unset:
the app supplies loopback-only defaults for the selected port. Do not copy
hosted-container settings into your local setup. Existing terminal environment
variables take precedence over `.env`; clear stale overrides if the app uses
unexpected settings. Restart the server after changing `.env`.

**`.env.deploy.local` is only for Azure deployment tooling**, not local startup.
You do not need to create it to run this app. A deployed container receives its
runtime settings through Azure environment configuration instead of your local
`.env`; see the [deployment runbook](docs/deployment.md).

### 3. Sign in to Azure

```powershell
az login
az account set --subscription "<your-subscription-id-or-name>"
```

Choose the directory and subscription containing your Azure OpenAI resource.
If it is in another directory, use `az login --tenant "<your-tenant-id>"`.
Leave `AZURE_CLIENT_ID` unset in both `.env` and your terminal; the backend's
`DefaultAzureCredential` can then use your Azure CLI sign-in. Do not copy access
tokens or passwords into `.env`. Sign-in alone does not grant inference access.

### 4. Start and try a conversation

From the repository root:

```powershell
npm run dev
```

Development hot reload is disabled: refresh the browser after frontend changes
and restart the server after backend changes. Vite's development WebSocket is
disabled; the application's Azure control sideband is unaffected.

Keep the terminal running and open **http://127.0.0.1:3000**. Choose
**Live questions** on the landing page, select **Start conversation** and
allow microphone access. Select **Front camera**, **Back camera**, or the
browser default under **Camera**, then select **Share camera** if wanted.
Changing the selection while sharing switches cameras without ending the
conversation; if the selected camera is unavailable, sharing stops and can
be restarted. Camera sharing is off until you enable it. Browser and device
support for facing selection varies. Ask
**“How many Indian rupees is one US dollar?”** The trusted Node.js backend calls
[Frankfurter's public v2 API](https://frankfurter.dev/) and returns the currencies,
rate, date and source. No Frankfurter API key is required.

**Live conversations incur Azure model usage charges.** A page loading
successfully does not yet verify Azure credentials or model access; starting a
conversation exercises that path. If it fails, see
[Boundaries and troubleshooting](#boundaries-and-troubleshooting).
Select **End** to stop media capture, then use **Ctrl+C** in the terminal to stop
the server.

To try shopping once configured, choose **Shop the Look** on the landing page and
describe an item. If your preferred men's, women's, unisex or all styles are
not known, the assistant asks before searching. It remembers your confirmed
choice for the recipient during the session; say if the recipient or preference
changes. Product categories are discovered from the catalog when shopping,
with a short-lived server cache. Previous searches remain available as labeled history until
**Clear results** or session end; expand **Previous searches** to revisit them.
Use each product card's toggle to add or remove it from the **Shortlist**, which
shows selected catalog details and deduplicates products by catalog ID. Remove
individual products or clear the shortlist separately; selections remain
through later searches and **Clear results**, but only in browser memory for the
current Shop the Look session. Ending/resetting the session or changing
scenarios clears it. Shortlist state is not explicitly sent to the backend,
tools or model, and is not persisted; displayed images use the existing backend
image proxy. It is not a cart: selection does not reserve stock,
promise availability or place an order.
Use **Browse catalog** before or during a conversation to see and filter the
available product types and indexed record counts. Counts are not live stock or
purchase availability; the list is retrieved on demand from the catalog.
**Search activity** shows the actual embedding and hybrid catalog-search steps,
including failures, for the current request. Image embeddings use the whole
shared frame; the agent may instead choose a text search.
After a search, the assistant is instructed to summarize result categories
rather than narrate individual cards. To discuss one item, describe it
explicitly; the assistant cannot see which card you scrolled to or shortlisted.
You can include a per-item budget, such as
“trousers under 4,000 rupees,” and refine or clear it in conversation.
Budget filtering supports INR per item; ambiguous or unsupported currencies
require clarification, and no currency conversion is performed.
For image similarity, share the camera and ask about an item:
the app automatically sends a current frame to the backend and Azure Vision
for that search. Sharing is optional, the transfer is disclosed before sharing,
and stopping the camera prevents new captures. The app does not save frames.
Search uses the whole frame and the requested item's description; it does not
isolate objects, and matches are suggestions rather than guaranteed matches.
Additional Azure services incur usage charges.
Starting a shopping session also starts a nonblocking catalog-category refresh
when the 60-second cache is stale. Concurrent lookups share that refresh;
failures do not block session startup, but searches report unavailable catalog
categories instead of inventing them.
Optional local latency diagnostics and their limitations are described in the
[shopping technical design](specs/shop-the-look/technical-design.md#5-presentation-and-contracts).

Frankfurter rates are the latest available **reference rates**, not live executable trading rates. The public service is keyless but has no uptime guarantee. A failed or unavailable lookup is reported as an error rather than replaced with a fabricated rate. The tool accepts `base_currency` and `quote_currency` as uppercase three-letter currency codes.

### Other ways to run

After the same configuration/sign-in steps, press **F5** in VS Code to use the
local browser-app launch configuration, or run built assets:

```powershell
npm run build
npm start
```

`npm start` also reads the root `.env`. This app does not use Agent Inspector.
Restart the server after backend/config changes.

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

For a source-linked tour of configuration, signaling, media, captions,
delegation/tools and session cleanup, see the
[end-to-end code walkthrough](docs/code-walkthrough.md).

The browser offers audio, a send-only H.264 video transceiver and a data channel. The Node backend obtains an Entra token and exchanges SDP with Azure's `/openai/v1/live/sessions`. The browser then streams media directly to Azure. An authenticated backend **WebSocket sideband carries control/tool events only**; primary media is never relayed over WebSockets.

GPT-Live delegates exchange-rate questions to the configured Responses deployment. Its function-call event reaches the trusted backend, which validates the active scenario, tool name and arguments, calls Frankfurter's public v2 reference-rate API over HTTPS, submits the result and continues the response. The API result contract is `{ base, quote, rate, date, source }`, with `source` identifying Frankfurter. The UI shows server-originated tool activity over same-origin server-sent events. This external lookup is performed by the backend; browser media remains on WebRTC and the optional authenticated sideband carries control/tool events only.

Camera sharing starts off and can be stopped/resumed without restarting audio. End stops capture immediately and awaits bounded Azure finalization. Closing the tab requests cleanup; a server lease handles lost browsers. No raw media, SDP or transcripts are saved by this app. Azure data-handling/billing policies still apply; captions are approximate and do not prove audio playback.

## Configuration and extension

`config/communication.json` contains portable server-side deployment defaults, voice, connection/close/lease timeouts and concurrency cap. It is schema-validated; unknown settings are rejected. Environment-specific endpoints and deployment targets belong in ignored environment files or Azure settings, not tracked configuration or documentation. The tested Azure endpoint rejects OpenAI's `speech_eagerness`, so it is intentionally absent.

`src/scenarios/live-questions/index.ts` owns the Live questions metadata,
instructions, tool schema and read-only handler. Shopping-specific code lives
under `src/scenarios/shop-the-look`. Register trusted scenarios in
`src/server/scenarios.ts`; keep scenario-specific code separate from shared
WebRTC modules. A scenario change requires a new isolated session.

See the [workspace guide](docs/workspace-guide.md) for the source-file map,
Playwright tests, TypeScript/Vite configurations, generated folders and what
actually runs in the deployed container.

## Verification

See [engineering workflow and testing automation](docs/engineering-and-testing.md)
for the test layers, synthetic WAV/camera inputs, local versus deployed Azure
verification, safeguards and Copilot/subagent engineering practices.

The [CI workflow](.github/workflows/ci.yml) runs the non-live build, formatting,
unit/documentation and mocked browser checks on Windows and Linux. It does not
authenticate to Azure, deploy or run billable model tests.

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

For the opt-in shopping live tests, configure the `SHOP_*` settings first and
provide a synthetic WAV with a shopping request and initial silence. Set
`LIVE_SHOP_TEST=1` and run `npm run test:live -- shop-azure` for a text request;
for an image request use `LIVE_SHOP_IMAGE_TEST=1` and
`npm run test:live -- shop-image-azure`. The latter test generates a synthetic
camera scene and automatically submits a frame. Both call Azure and incur usage charges.

Headless tests disable GPU video acceleration because the tested environment's accelerated path ended camera capture before video packets were sent. Normal interactive browsers retain their own settings. If real-device sharing ends, the UI reports it and keeps voice available; retry sharing or check the browser's camera/graphics settings.

## Boundaries and troubleshooting

**Demo only:** by default the server binds to `127.0.0.1`, restricts Host/Origin and scopes sessions with an HttpOnly SameSite ownership cookie. An explicitly configured container deployment is also supported. It does **not** implement user sign-in, distributed state or a production SLA; the cookie and Host/Origin checks are not authentication.

- **Authentication failure:** ensure `az login` uses the intended identity/subscription and that identity has inference permissions. The app does not change RBAC automatically.
- **Azure HTTP rejection:** the UI reports status/code/parameter without exposing tokens or SDP. Check the exact deployment name and Azure GPT-Live contract, not the generic Realtime API.
- **No connection:** check outbound Azure media/ICE connectivity and browser WebRTC support. There is no WebSocket media fallback.
- **Camera/audio blocked:** grant permissions from the browser UI; a missing/denied camera does not require ending voice. Use the audio playback control if autoplay is blocked. Headphones help prevent acoustic feedback.
- **Finalization unconfirmed:** local capture has stopped, but final provider usage was not received. Do not interpret that as zero billed usage.

See the [requirements index](specs/requirements.md), [detailed design](specs/solution-design.md), [engineering log](specs/engineering-log.md), [version 1 development usage](specs/development-usage-v1.md), and [agent instructions](AGENTS.md). Production NFR targets remain proposals, not measured guarantees.
