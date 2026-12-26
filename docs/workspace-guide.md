# Workspace guide: files and tooling

This solution has a TypeScript browser client and a Node.js backend. Most
root-level configuration files support building, checking or testing that code;
they are not additional application services.

Keep tool entrypoint configurations at the root, application code under `src`,
portable runtime settings under `config`, and deployment tooling under `scripts`
and `infra`. `docs` explains the implemented solution; `specs` holds requirements,
design and dated engineering evidence. Generated output and private environment
configuration stay out of source control.

## Contents

- [Application source](#application-source)
- [TypeScript and frontend builds](#typescript-and-frontend-builds)
- [Tests: Playwright and Vitest](#tests-playwright-and-vitest)
- [Dependencies, configuration and deployment](#dependencies-configuration-and-deployment)
- [Documentation and coding-assistant instructions](#documentation-and-coding-assistant-instructions)
- [Generated folders](#generated-folders)
- [What runs locally and in Azure](#what-runs-locally-and-in-azure)

## Application source

| File | Purpose in this solution |
|---|---|
| `src\client\index.html` | Browser page structure and accessible controls. |
| `src\client\style.css` | Browser layout and visual styling. |
| `src\client\main.ts` | Connects UI controls, session status, captions and server-originated tool activity. |
| `src\client\scenario-views.ts` | Trusted client registry for scenario-owned pages and optional views. |
| `src\client\live-session.ts` | Reusable WebRTC connection, microphone/camera capture and media lifecycle. |
| `src\client\transcripts.ts` | Handles streaming user/assistant captions. |
| `src\client\env.d.ts` | Type declarations for frontend tooling; not executable code. |
| `src\server\index.ts` | Starts Node/Express, wires dependencies, serves the frontend and handles shutdown. |
| `src\server\app.ts` | HTTP API, browser ownership and request-boundary checks. |
| `src\server\azure-live.ts` | Entra authentication, Azure GPT-Live session setup and trusted control sideband. |
| `src\server\sessions.ts` | Session ownership/lifecycle, provider events and server-side tool coordination. |
| `src\server\scenarios.ts` | Scenario registry, tool contracts and validated tool dispatch. |
| `src\server\config.ts` | Loads and validates server configuration. |
| `src\server\errors.ts` | Application errors and structured server logging helpers. |
| `src\shared\contracts.ts` | Shared client/server data contracts. |
| `src\scenarios\live-questions\index.ts` | Scenario-specific prompts, suggestions, tool schema and Frankfurter exchange-rate handler. |
| `src\scenarios\live-questions\page.ts` / `page.css` | Live questions page layout. |
| `src\scenarios\shop-the-look\` | Shopping-owned page, presentation, prompts, catalog adapter and policy. |

Media travels directly between the browser and GPT-Live over WebRTC. The
backend executes tools; the browser does not call Frankfurter directly.

## TypeScript and frontend builds

| File | Purpose |
|---|---|
| `tsconfig.json` | Shared TypeScript rules for source, tests and tooling configs. Enables strict checks, unused-code checks and safer indexed access. `noEmit: true` means the default check generates no JavaScript. `erasableSyntaxOnly` keeps syntax compatible with Node's native type stripping. |
| `tsconfig.server.json` | Extends the shared rules, enables JavaScript output and source maps, and compiles server/shared/scenario code into `dist`. Rewrites relative `.ts` import extensions for the compiled output. |
| `vite.config.ts` | Sets `src\client` as the frontend root and builds browser-ready HTML, JavaScript and CSS into `dist\client`. Vite also provides frontend middleware during local development. |

`npm run build` first typechecks, then runs the Vite frontend build, then
compiles the backend with `tsconfig.server.json`. Vite builds/transforms frontend
code; the separate TypeScript check catches type errors.

## Tests: Playwright and Vitest

**Vite builds the frontend; Vitest tests code; Playwright tests browser behavior.**

For runnable testing workflows and how the WAV/camera fixtures exercise real
Azure sessions, see [engineering workflow and testing automation](engineering-and-testing.md).
That guide also distinguishes implemented safeguards from Copilot instructions
and describes how coding subagents were used.

| File / folder | Purpose | Command / Azure usage |
|---|---|---|
| `vitest.config.ts` | Selects `tests\**\*.test.ts` for unit/server tests without launching a browser. | `npm test`; no real Azure model calls. |
| `tests\app.test.ts` | HTTP API and request-boundary behavior. | Vitest. |
| `tests\sessions.test.ts` | Session lifecycle, tool coordination and finalization behavior. | Vitest. |
| `tests\tools.test.ts` | Tool validation and exchange-rate success/failure paths using simulated provider responses. | Vitest. |
| `tests\transcripts.test.ts` | Streaming caption behavior. | Vitest. |
| `tests\deployment.test.ts` | Local deployment-file validation and mocked Azure CLI image-only deployment, failure and drift checks. | Vitest; no Azure changes or charges. Requires PowerShell 7; explicitly skipped with a diagnostic if unavailable. |
| `tests\documentation.test.ts` | Checks local inline Markdown file links and Markdown heading anchors, excluding fenced examples. | Vitest; no external URL requests. |
| `.github\workflows\ci.yml` | Runs build, formatting, unit/documentation/deployment tests and mocked browser tests on Windows and Linux with Node 22.18. | GitHub Actions on pull requests, pushes to `main` and manual invocation; no Azure credentials, live tests or deployment. |
| `playwright.config.ts` | Starts a local app on port 4173; configures Chromium-based browser tests, permissions and synthetic media. Uses installed Edge on Windows by default. | `npm run test:browser`. |
| `tests\browser\experience.spec.ts` | Exercises UI/session behavior with mocked WebRTC/provider interactions. | Browser tests; no real Azure model calls. |
| `tests\shop-the-look\` / `tests\browser\shop-the-look\` | Shopping-specific unit, session and synthetic-browser coverage. | Vitest and browser tests; no real Azure model calls. |
| `playwright.live.config.ts` | Extends the browser configuration for a local app on port 4174, longer timeouts and synthetic spoken microphone input. | `npm run test:live`; real Azure usage. |
| `tests\live\azure.spec.ts` | Checks real Azure WebRTC audio/video, backend exchange-rate tool results, assistant currency captions, visual word recognition and bounded close. | Live integration test; incurs Azure charges. |
| `tests\live\shop-the-look\` | Opt-in shopping live tests using a synthetic spoken request and, for visual search, synthetic camera frames. | Live integration tests; incur Azure charges. |
| `tests\live\fixtures\exchange-rate.wav` | Generated speech asking the currency question, with initial silence for connection setup. Not a recording of your microphone. | Default input for the live test. |

The normal browser configuration uses synthetic camera/microphone devices and
disables GPU video acceleration for test reliability. These settings do not
change the normal user's browser. Set `PLAYWRIGHT_CHANNEL` to select another
installed browser channel, or `LIVE_AUDIO_FILE` to an absolute synthetic WAV path.
By default, the live test serves the app locally while calling real Azure models;
it does not automatically test the deployed Container App.

## Dependencies, configuration and deployment

| File | Purpose |
|---|---|
| `package.json` | Dependency declarations, Node version requirement and commands such as dev, build, start, format and test. Separates production dependencies from development/test tools. |
| `package-lock.json` | Records resolved dependency versions for repeatable installation with `npm ci`. Keep it in source control. |
| `config\communication.json` | Portable deployment-name defaults, voice, timeouts and concurrency configuration. No actual Azure resource endpoint or API keys. |
| `.env.example` / `.env` | Committed placeholder runtime template / ignored local runtime settings. `AZURE_OPENAI_ENDPOINT` is required; never commit actual identifiers or credentials. |
| `.env.deploy.example` / `.env.deploy.local` | Committed placeholder deployment template / ignored local Azure target values. Keep deployment targeting separate from runtime settings. |
| `scripts\deploy.ps1` | Validates the local deployment file and runs the image-only Azure CLI route, preserving non-image app settings. `npm run deploy:check` validates without Azure calls; `npm run deploy` deploys when authorized. |
| `.vscode\launch.json` | VS Code F5 configuration for launching/debugging the local Node application. |
| `Dockerfile` | Multi-stage build: installs build tools and compiles the app, then packages compiled output, communication config and production dependencies in a non-root Node runtime. |
| `.dockerignore` | Allowlists required container-build inputs; excludes tests, local environment files and unrelated workspace content from upload. |
| `.gitignore` | Excludes dependencies, generated builds, local environment files and test outputs from Git. |
| `.gitattributes` | Keeps text checkouts LF on Windows and Linux so formatting is repeatable; preserves WAV fixtures as binary. |
| `infra\container-app.bicep` | Parameterized infrastructure template for the Container App, including explicit resource name and runtime endpoint inputs. Not used for routine image-only redeployments; its default empty allowlist can overwrite existing ingress restrictions. |

Deploy using the [Azure CLI runbook](deployment.md): populate ignored
`.env.deploy.local`, run `npm run deploy:check`, then `npm run deploy` when
requested. The script runs `az acr build`, resolves the image digest, then uses
`az containerapp update --image`. No azd or `azure.yaml` is needed.

## Documentation and coding-assistant instructions

| File / folder | Purpose |
|---|---|
| [README](../README.md) | Entry point, local startup, configuration, commands and troubleshooting. |
| [Code walkthrough](code-walkthrough.md) | End-to-end source-linked flow: configuration/authentication, WebRTC, media/captions, delegation/tools, events and cleanup. |
| [Deployment runbook](deployment.md) | Existing Azure targets, safe image-only CLI updates and post-deployment checks. |
| [Engineering and testing guide](engineering-and-testing.md) | Local/deployed test workflows, synthetic media, automation boundaries, Copilot instruction loop and subagent coordination. |
| [Requirements index](../specs/requirements.md) | Core constraints, links to the four specifications and the current implementation boundary. |
| `specs\functional-requirements.md` / `non-functional-requirements.md` | Required behavior and proposed quality/production targets; not proof that every target is implemented. |
| `specs\solution-design.md` / `solution-architecture.md` | Design, component boundaries and diagrams, including Azure deployment and delegation. |
| `specs\engineering-log.md` | Sanitized findings, decisions, deployment evidence and known pitfalls. |
| `specs\development-usage-v1.md` | Historical development-assistance usage record; not application telemetry. |
| `AGENTS.md` | Shared coding-agent instructions, safeguards and the required Azure CLI deployment route. |
| `.github\copilot-instructions.md` | Automatically discovered GitHub Copilot workspace guidance that links to shared instructions. |
| `copilot.md` | Pointer to the automatically discovered Copilot instructions and `AGENTS.md`. |

## Generated folders

| Folder | Purpose |
|---|---|
| `node_modules` | Installed dependencies and tool executables. Recreated using `npm ci`; do not edit manually or commit. |
| `dist` | Built client assets and compiled backend code. Recreated using `npm run build`. |
| `test-results` / `playwright-report` | Test artifacts/reports when generated. Not application data. |
| `coverage` | Coverage output when coverage collection is requested; not generated by every test run. |

These folders are ignored by Git. Test artifacts can contain page content;
use synthetic data and do not commit private transcripts or real media.

## What runs locally and in Azure

| Mode | What happens |
|---|---|
| `npm run dev` | Node runs backend TypeScript directly and uses Vite middleware to serve frontend source. |
| `npm run build` | Typechecks and produces the frontend/backend output in `dist`. |
| `npm start` | Node serves compiled backend code and built frontend assets; no Vite development server. |
| Azure container | Runs the production start command with compiled output, communication configuration and production dependencies. |

Production path: **TypeScript source -> frontend build + backend compilation ->
`dist` -> Node.js container**. The browser receives built JavaScript, not
TypeScript source. Playwright, Vitest, Vite and the TypeScript compiler are
development/build tools; the final Docker runtime stage omits development
dependencies and does not copy their configurations or tests.
