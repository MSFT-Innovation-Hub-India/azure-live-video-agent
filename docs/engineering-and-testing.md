# Engineering workflow and testing automation

This guide describes what is implemented in this workspace, how to run it, and
how Copilot assisted the engineering process. It distinguishes repeatable test
and deployment tooling from instruction-driven development practices.

The **engineering assistant** is Copilot working on this repository. The
**application agent** is the deployed GPT-Live voice/video experience. They are
different systems: Copilot's development loop and subagents do not run inside
the application or handle end-user conversations.

## Contents

- [Automation map](#automation-map)
- [Synthetic WAV microphone input](#synthetic-wav-microphone-input)
- [Synthetic camera input and media evidence](#synthetic-camera-input-and-media-evidence)
- [Testing locally](#testing-locally)
- [Testing the deployed Azure application](#testing-the-deployed-azure-application)
- [Engineering safeguards and their enforcement](#engineering-safeguards-and-their-enforcement)
- [Copilot instructions and the engineering loop](#copilot-instructions-and-the-engineering-loop)
- [Subagent delegation and integration](#subagent-delegation-and-integration)
- [Evidence, limitations and extending the tests](#evidence-limitations-and-extending-the-tests)

## Automation map

Commands run from the repository root.

| Layer | Command / implementation | What it checks | Real external usage |
|---|---|---|---|
| Static checks and build | `npm run build` | Strict TypeScript checks, Vite frontend build and backend compilation. | None. |
| Formatting | `npm run format:check` | Prettier checks source, tests and the configured tooling files. This is not a separate ESLint/security scan. | None. |
| Unit/server tests | `npm test` | API boundaries, configuration validation, captions, tool contracts, session ownership/finalization and deployment behavior. | Provider calls are mocked. |
| Documentation links | `npm test -- tests/documentation.test.ts` | Local inline Markdown file links and heading anchors; also included in `npm test`. | No external URL requests. |
| Browser tests | `npm run test:browser` | Real browser UI with synthetic devices and mocked WebRTC/provider interactions. | No real Azure model calls. |
| Local app with real Azure | `npm run test:live` | Real WebRTC and delegated tool round trip, using WAV speech and synthetic camera frames. | Azure model charges and a real Frankfurter lookup. |
| Deployment config validation | `npm run deploy:check` | Required local target values, permitted names/keys and unresolved placeholders. | No Azure calls, build or deployment. |
| Deployment | `npm run deploy` | Local checks, existing-target discovery, ACR build, digest-pinned image update, configuration preservation, revision readiness and bootstrap. | ACR build and Azure resources incur charges. |
| Deployed app with real Azure | Existing live test with a temporary deployed-target config, described below. | Browser to hosted backend, managed-identity model access, WebRTC and tool execution. | Azure model charges and a real Frankfurter lookup. |

The [CI workflow](../.github/workflows/ci.yml) runs build, formatting, unit tests
(including documentation and mocked deployment checks) and mocked browser tests
on Windows and Linux with Node 22.18. It runs on pull requests, pushes to `main`
and manual invocation. PowerShell 7 is used on both runners; Linux installs
Playwright Chromium, while Windows uses installed Edge. Actions are pinned to
commit hashes and the workflow has read-only repository permissions.

CI needs no Azure credentials or private environment files and never runs live
tests or deployment. It does use GitHub Actions runner time. No scheduled runner
or automatic deployment-on-commit is configured; live verification remains an
explicit operator action. The deployment script does not automatically run
Playwright browser/live tests; its bootstrap probe is not a live media test.
Repository owners must separately configure branch protection if CI is to be a
required merge check.

Documentation checks cover checked-in and unignored new Markdown files,
excluding fenced examples. They do not validate external URLs, reference-style
links, inline-code paths or all GitHub Markdown extensions.

Source: [npm commands](../package.json), [Vitest configuration](../vitest.config.ts),
[browser configuration](../playwright.config.ts),
[live configuration](../playwright.live.config.ts) and
[deployment script](../scripts/deploy.ps1).

## Synthetic WAV microphone input

The checked-in [exchange-rate WAV](../tests/live/fixtures/exchange-rate.wav)
contains generated speech asking a USD-to-INR exchange-rate question. It is not
a recording of a user's microphone. The file is reused on each test run; there
is no checked-in speech-generation pipeline that regenerates it automatically.

The fixture is mono, 16-bit PCM at 16 kHz, approximately 38 seconds long, including
about 30 seconds of initial silence. This gives the browser/backend time to
connect before the question is spoken. That padding is part of the test input,
not an application latency requirement.

The live configuration launches the browser with:

```text
--use-fake-ui-for-media-stream
--use-fake-device-for-media-stream
--use-file-for-fake-audio-capture=<absolute-WAV-path>%noloop
```

The first two flags supply test media permissions/devices. The last makes the
WAV act as the browser's microphone input and prevents it from looping. The
application still calls `getUserMedia` and sends audio over real WebRTC tracks.
It does not upload the WAV to a special test API or bypass speech recognition by
directly calling the exchange-rate tool.

The resulting path is:

```text
Synthetic WAV -> browser microphone track -> WebRTC -> Azure GPT-Live
             -> Responses delegation -> trusted Node.js tool -> Frankfurter
             -> delegated result -> generated audio and captions
```

To supply another synthetic WAV:

```powershell
$env:LIVE_AUDIO_FILE = (Resolve-Path "C:\test-fixtures\exchange-rate.wav").Path
npm run test:live
Remove-Item Env:\LIVE_AUDIO_FILE
```

Use the existing PCM format as a known-working baseline and retain enough initial
silence for connection setup. The current assertions expect **USD to INR**:
changing the spoken question to another task also requires updating the
corresponding test assertions. A slow connection can miss a non-looping question;
investigate setup timing or adjust the fixture rather than weakening assertions.

The initial instruction-injection attempt did not reliably trigger the new tool.
The spoken fixture subsequently passed and became the default. This is why the
currency question is actual synthetic microphone speech, not just text injected
into the session. See the [engineering log](../specs/engineering-log.md).

## Synthetic camera input and media evidence

The [live test](../tests/live/azure.spec.ts) replaces video capture with a
960-by-540 canvas stream at 10 frames per second. It renders a large **ORCHID**
label and a changing timestamp. No physical camera or real scene is required.

After connecting, the test clicks **Share camera** and verifies preview/sharing
state. It then:

1. Waits for the server-originated USD-to-INR Frankfurter reference-rate result.
2. Uses `RTCPeerConnection.getStats()` to check nonzero outgoing audio/video
   bytes and incoming audio bytes. A visible preview alone is insufficient.
3. Checks assistant captions mention the currency.
4. Sends a test-only request over the existing data channel asking the model to
   read the visible word, without including that word in the request, and checks
   the captions contain it. This vision question is a control instruction, not
   a second spoken WAV question.
5. Requests End and waits for either confirmed session end or the explicitly
   reported **Finalization unconfirmed** state within a bounded interval.

Selected media counters are printed for diagnosis, not raw SDP, tokens or media.
Incoming audio bytes and captions do not prove physical speaker playback or
perceptual audio quality. The close assertion permits incomplete finalization;
it does not certify confirmed final billing usage on every run.

The headless browser disables GPU video acceleration because an earlier test
ended capture before video packets were sent. This workaround is confined to
test browser launch flags; normal users' browser settings are unchanged.

## Testing locally

Prerequisites: the supported Node/npm versions from [README](../README.md),
installed dependencies, and a compatible browser. Windows defaults to installed
Edge. `PLAYWRIGHT_CHANNEL=chrome` selects installed Chrome; other platforms can
install Playwright Chromium with `npx playwright install chromium` if missing.
Deployment tests require PowerShell 7 and explicitly skip with a diagnostic if
it is unavailable.

### Fast checks without Azure usage

```powershell
npm run build
npm run format:check
npm test
npm run test:browser
```

Unit tests mock Azure and HTTP dependencies. Examples include rejecting unknown
tools and invalid currency inputs, malformed/provider-error responses, duplicate
tool execution, cross-owner access, late close events and incomplete finalization.
Deployment tests run the PowerShell script with mocked Azure CLI/npm operations;
they do not build cloud images or update an actual app.

The browser suite starts its own local app on port **4173**, using a synthetic
endpoint. It mocks the peer connection, provider events and session HTTP calls.
It checks camera opt-in, mute state, overlapping captions, displayed tool activity,
track cleanup and denied microphone behavior. It proves UI behavior, not real
Azure speech understanding or network connectivity.

For a focused check, select the relevant file rather than always running every
layer:

```powershell
npm test -- tests\tools.test.ts tests\sessions.test.ts
npm run test:browser -- --grep "denied microphone"
```

### Local backend with real Azure models

Configure ignored `.env` from `.env.example` with the actual resource endpoint
and deployment names. Authenticate the developer identity and run:

```powershell
az login
npm run test:live
```

This starts a separate local app on port **4174**, with a 120-second test timeout
and bounded waits for individual checks. Both Playwright configurations use
`reuseExistingServer: false`; they do not silently reuse your interactive dev
server. Keep their ports available. Playwright owns the test server lifecycle.

The browser and backend are local, but model calls go to real Azure deployments
and the backend calls real Frankfurter. This exercises the developer's Azure
credentials, not the hosted Container App's managed identity.

## Testing the deployed Azure application

The same browser test body is reused after deployment; the browser still runs on
the test machine. Only the application's base URL changes to the hosted HTTPS
origin, and Playwright's local `webServer` is disabled.

During the verified deployments, Copilot created a temporary `.mts` configuration
outside the repository, supplied the discovered origin in the test process
environment, ran the live test and removed temporary files afterward. There is
currently **no committed `test:deployed` command or deployed-target config**.

To repeat that approach, save this configuration in a temporary location,
replacing the example workspace/output paths with absolute paths:

```typescript
import base from "C:\\path\\to\\workspace\\playwright.live.config.ts";

const origin = process.env.DEPLOYED_TEST_ORIGIN;
if (!origin) throw new Error("DEPLOYED_TEST_ORIGIN is required.");

export default {
  ...base,
  testDir: "C:\\path\\to\\workspace\\tests\\live",
  outputDir: "C:\\path\\to\\temporary-test-results",
  webServer: undefined,
  use: { ...base.use, baseURL: origin },
};
```

Use `.mts` because the imported configuration uses ESM and `import.meta.url`.
Run from the repository root, against a verified target accessible under its
existing ingress restrictions:

```powershell
$env:DEPLOYED_TEST_ORIGIN = "https://<app-hostname>"
npx playwright test --config "C:\path\to\deployed-live.config.mts" --reporter=line
Remove-Item Env:\DEPLOYED_TEST_ORIGIN
```

Do not commit the real origin or temporary configuration. Remove the temporary
config/output after inspection. Never broaden IP restrictions merely to make
the test pass; use an allowed network or report the access limitation.

This run exercises the deployed frontend/backend and its managed identity,
unlike the local-backend live run. Model calls and Frankfurter requests remain
real. Successful deployed runs and their conditions are recorded in the
[engineering log](../specs/engineering-log.md); they are point-in-time evidence,
not a continuous availability monitor.

## Engineering safeguards and their enforcement

| Practice | Implemented enforcement | Boundary / limitation |
|---|---|---|
| Repeatable dependencies | Lockfile and `npm ci`; Docker builds from the lockfile. | No automatic dependency-update or vulnerability-scanning workflow is configured. |
| Type safety and portable builds | Strict TypeScript, erasable syntax, separate compiled backend and Vite frontend build. | Compilation is not behavioral verification. |
| Small regression tests | Vitest and Playwright cases for behavior and failure paths. | Not a comprehensive production acceptance/security assessment. |
| Trusted tool execution | Server registry and input/output schemas; bounded Frankfurter fetch, response size and explicit errors. | Model instructions alone do not authorize actions; this scenario is read-only. |
| Media/privacy defaults | Camera opt-in, local track cleanup, transient captions and synthetic fixtures. | Does not establish zero Azure service-side retention. |
| Configuration hygiene | Ignored populated environment files, committed placeholder templates and Docker context allowlist. | Identifier scans/history cleanup are not an automatic CI gate; Git history is not rewritten. |
| Safe deployment parsing | Required/allowlisted dotenv keys, validation and no execution of configuration text. | Target validation does not grant authorization to deploy. |
| Guarded image updates | Digest-pinned image, pre-update drift comparison, post-update non-image checks and bounded healthy/ready/traffic checks. | Checks are not atomic against concurrent operators; failure is reported, not silently rolled back. |
| Deployment compatibility regression | Mocked tests accept healthy `RunningAtMaxScale`, reject failed builds, CLI failures and configuration drift. | Live Azure verification remains necessary. |
| Layered deployment checks | Script runs build, unit/deployment tests, formatting and HTTPS bootstrap. | RBAC review and browser/live verification are separate runbook steps. |
| Sanitized handoff | Engineering-log entries describe conditions, outcomes, failed attempts and unresolved risks. | Selected structured logs are not a general redaction engine, metrics exporter or distributed tracing system. |

See the [deployment runbook](deployment.md) for private target configuration,
identity/RBAC checks, endpoint migration and the Azure CLI route. A Bicep compile
was also run during the configuration change; it is not an automatic step in
the normal image-only deployment script.

## Copilot instructions and the engineering loop

| File | Role in development |
|---|---|
| [`.github\copilot-instructions.md`](../.github/copilot-instructions.md) | Automatically discovered Copilot workspace guidance; points to shared requirements/instructions and reinforces deployment/privacy constraints. |
| [`AGENTS.md`](../AGENTS.md) | Shared engineering rules: read prior findings, preserve architecture boundaries, make small changes, add relevant tests, verify and record evidence. Also defines bounded subagent ownership. |
| [`copilot.md`](../copilot.md) | Pointer to the authoritative instruction files, not a second independent policy implementation. |
| [`specs\engineering-log.md`](../specs/engineering-log.md) | Repository-visible engineering memory: prior decisions, incompatible provider fields, failed approaches and verified resolutions. It must not contain secrets, media or private environment identifiers. |
| [`specs\development-usage-v1.md`](../specs/development-usage-v1.md) | Historical evidence about Copilot Fusion usage for the initial specification/implementation work, not runtime model telemetry. |
| [`specs\development-usage-post-v1.md`](../specs/development-usage-post-v1.md) | Log-derived follow-on evidence: three actual subagent assignments, corrective review, integrated verification and limits of later Fusion accounting. |

The instructed engineering loop is:

```text
Read instructions, requirements and prior findings
 -> inspect current code and identify assumptions/boundaries
 -> implement a small coherent change and focused regression tests
 -> run relevant checks and inspect actual results
 -> diagnose and revise when evidence contradicts the assumption
 -> update design/runbooks and sanitized engineering evidence
 -> hand off with remaining limitations
```

Examples from this workspace include removing an Azure-unsupported
`speech_eagerness` field, replacing unreliable question injection with synthetic
speech, verifying outbound video counters rather than trusting preview, and
covering Container Apps' valid maximum-scale running state.

This is an **instruction-driven Copilot engineering workflow**, not a checked-in
autonomous daemon, CI service or custom agent-orchestration framework. Instructions
guide tool use; they do not execute tests themselves or enforce every rule as
code. Permissions, deployment requests and cloud-cost approval still matter.

The historical record identifies Copilot Fusion as development tooling and
records a single-model pattern for each original v1 request, with **no coding
subagents in those original requests**. That is not evidence that multiple models
collaborated within each request. Later work did use scoped subagent delegation;
do not apply the v1 counts or no-subagent statement to all subsequent work.
Copilot Fusion is not a production dependency of the GPT-Live application.

## Subagent delegation and integration

The [post-v1 engineering evidence](../specs/development-usage-post-v1.md)
reviews the actual session logs for three later assignments: hosted runtime,
exchange-rate documentation and deployment tooling. It summarizes the observed
engineering loop and reader takeaways, rather than inferring orchestration from
the instruction files alone.

Copilot's host tools, rather than application code, start and communicate with
coding subagents. The lead supplies a bounded objective, relevant requirements,
file ownership, constraints, expected deliverables and a stopping condition.
Independent work can run concurrently; small or tightly coupled work stays with
the lead. More subagents are not automatically better.

In the Copilot host used for this work, `task` starts a scoped subagent,
`read_agent` collects its result after completion, and `write_agent` sends a
same-task clarification or refinement. A background task lets the lead continue
independent work rather than wait or duplicate the assignment. These are
development-host tools, not npm commands or APIs implemented by this application.

One later example was deployment-tooling implementation:

1. A subagent owned `scripts\deploy.ps1` and `tests\deployment.test.ts`, with
   explicit instructions not to deploy or edit unrelated files.
2. The lead worked independently on runtime configuration, environment templates,
   anonymized documentation and integration.
3. The lead reviewed the result against actual Azure behavior and sent a same-task
   follow-up: accept healthy `RunningAtMaxScale`, verify reported ACR build
   success, and preserve useful error categories without exposing private output.
4. The subagent refined its owned files and regression tests; the lead ran the
   combined checks and later verified the requested Azure deployment end to end.

Subagent prose is not proof of correctness. The lead owns integration, requirements,
diff review and combined verification. Assignments avoid overlapping edits;
follow-ups reuse the agent's task context where useful. No inference credentials
or authority over application tools are granted merely by creating a coding
subagent. The repository does not contain a persistent subagent scheduler.

## Evidence, limitations and extending the tests

The engineering log records dated results, including local checks and deployed
synthetic-media runs. This guide adds no new deployment or billable live run.
Model responses and public service availability remain nondeterministic; test
success is scoped to the exercised conditions.

Not currently certified by these tests: physical kiosk microphones/cameras or
speakers, real acoustic interruption quality, complete transcript accuracy,
production latency/concurrency/SLA targets, every browser/network combination,
scenario switching, identity migration or full production authorization.
The historical longer-session probe was a separate investigation, not a standing
long-duration test in this suite.

When extending a scenario, add focused tool/contract failure tests first, then
mocked UI coverage where needed, then a synthetic spoken/visual live case with
matching assertions. Check the currency pair, numeric rate, provider date and
source rather than pinning a real-provider test to a fixed market value.
Fixed synthetic rates are
appropriate in mocked tests, not as production fallback results.
Keep media paths on WebRTC and scenario-specific expectations out of generic
production media code.

Generated test reports can contain page text or failure details. The checked-in
Playwright configs do not enable trace/video recording by default. Keep any
separately enabled artifacts local, use synthetic data, and never commit real
media, private transcripts, raw SDP, credentials or environment-specific targets.
