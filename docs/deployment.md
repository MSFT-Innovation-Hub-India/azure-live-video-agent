# Deployment runbook: Azure CLI

Use **Azure CLI (`az`)**, not Azure Developer CLI (`azd`), for this solution.
Routine redeployment builds and replaces the application image in existing Azure
resources. It does not need `azure.yaml`, azd initialization, an azd deployment
plan or infrastructure provisioning. Deployment still requires a user request.

## Environment-specific configuration

Commit templates, not real Azure resource identifiers. Subscription/resource
names and endpoints are not credentials, but can reveal environment topology.
Keep them out of public examples, diagrams, engineering logs and source defaults.
Public model names such as `gpt-live-1.2` are not environment identifiers.

```powershell
if (-not (Test-Path .env.deploy.local)) { Copy-Item .env.deploy.example .env.deploy.local }
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Do not overwrite existing local files. Fill in the placeholders for your own
environment. `.env.deploy.local` and `.env` are Git-ignored and excluded from the
Docker build context. These files are local configuration, not encrypted storage;
protect their filesystem access and do not attach them to issues or logs.

| File / setting | Purpose |
|---|---|
| `.env.deploy.example` | Committed deployment template containing placeholders only. |
| `.env.deploy.local` | Local deployment target, read by `scripts\deploy.ps1`. |
| `AZURE_SUBSCRIPTION_ID` | Explicit subscription GUID for every Azure CLI call. |
| `AZURE_RESOURCE_GROUP` | Existing Container App's resource group. |
| `AZURE_CONTAINER_APP` / `AZURE_CONTAINER_NAME` | Existing app and container to update. |
| `AZURE_CONTAINER_REGISTRY` | Existing ACR name; its login server is discovered from Azure, not constructed. |
| `AZURE_IMAGE_REPOSITORY` | Repository within that registry. |
| `.env.example` / `.env` | Committed runtime template / ignored local runtime configuration. |
| `AZURE_OPENAI_ENDPOINT` | Required runtime resource endpoint, discovered from your Azure resource. |

The deployment file accepts simple `KEY=value` lines, blank lines and comments,
with optional matching single/double quotes around values. It is parsed as data,
never executed as PowerShell. No variable expansion, shell commands, unknown or
duplicate keys are permitted; unresolved placeholders are rejected.

The app's hosted URL, identity and current image/settings are discovered from the
configured existing app. Azure CLI still authenticates using `az login`; no API
keys, passwords or tokens belong in either local file. In CI, supply these
non-secret target values from environment-scoped pipeline variables and generate
the ignored deployment file for the job. Use workload identity/OIDC for Azure
authentication rather than storing credentials in a dotenv file.

### Runtime endpoint migration

`config\communication.json` contains portable settings only. The runtime now
requires `AZURE_OPENAI_ENDPOINT` from local `.env` or the Container App environment;
it has no checked-in resource endpoint fallback. Model deployment names can also
be overridden using `AZURE_LIVE_DEPLOYMENT` and `AZURE_RESPONSES_DEPLOYMENT`.

An existing app built before this change may rely on the old baked-in endpoint.
Before deploying the new image, configure its `AZURE_OPENAI_ENDPOINT` container
environment setting through a separately authorized configuration update. The
deployment script checks for that setting and stops if absent; it does not
silently change environment variables. The Bicep template likewise requires an
explicit `openaiEndpoint` for separately scoped infrastructure deployment.

## Preflight

1. Read `specs/engineering-log.md` for deployment pitfalls and recent findings.
   Check `az account show` and inspect the existing app using `az containerapp show`.
   Use an explicit subscription on mutation commands.
2. Record the current image digest for recovery. Compare the app's ingress/IP
   restrictions, identity, registry, environment variables, scaling and other
   non-image settings before and after deployment. Keep sensitive values in
   process memory, not committed files, tool output or logs. Stop if concurrent
   changes invalidate the baseline.
3. Confirm the app identity still has `AcrPull` on the registry and
   `Cognitive Services OpenAI User` on the configured Azure OpenAI resource.
   Do not change RBAC unless separately authorized.
4. Inspect `Dockerfile` and `.dockerignore` so credentials and unrelated files
   are not uploaded. Run `npm run build`, `npm test` and `npm run format:check`;
   include the relevant browser checks when behavior changed.

## Build and update

Run from the repository root with PowerShell 7 and Azure CLI installed:

```powershell
npm run deploy:check
# Only when deployment is requested:
az login
npm run deploy
```

`deploy:check` validates local configuration without calling Azure or building or
deploying anything. `deploy` validates the target, runs application checks,
builds a uniquely tagged image with `az acr build`, resolves its digest and
updates only the configured container image with `az containerapp update --image`.
It checks for concurrent configuration changes, waits for readiness and verifies
the unchanged non-image settings and the deployed bootstrap response.

For another ignored environment file, use
`npm run deploy -- -EnvironmentFile .env.deploy.staging.local` (or
`npm run deploy:check -- -EnvironmentFile .env.deploy.staging.local`).
Never remove restrictions to make a deployment verification pass.

Do **not** reapply `infra/container-app.bicep` for an application-only update.
Its default empty `allowedIpRanges` can overwrite existing portal-managed
restrictions and expose this unauthenticated demo publicly. Do not alter ingress,
identity, environment variables, scaling or registry settings as part of this flow.

## Verify and record

1. Use `az containerapp show` and `az containerapp revision list` to wait for the
   new revision to be ready and healthy, and confirm the intended traffic reaches
   it. Provisioning success alone is insufficient: activation can lag and the
   endpoint can temporarily serve the old revision.
2. Compare all non-image settings against the preflight baseline. Check the
   deployed `/api/bootstrap` response and UI for the updated scenario, not just
   HTTP 200.
3. Where access permits, run the existing synthetic-media live test against the
   deployed HTTPS origin, with its local `webServer` disabled. This incurs Azure
   usage. Verify trusted backend tool execution and WebRTC audio/video; a local
   test is not evidence that the container uses managed identity successfully.
   If a temporary Playwright config outside the repository imports the ESM
   config, use `.mts`. Remove temporary configurations and outputs afterward.
4. Preserve IP restrictions if the endpoint is inaccessible; report the
   verification limitation rather than broadening access. If deployment fails,
   inspect the new revision and report its state; use the recorded previous image
   digest for an authorized recovery, not an infrastructure redeployment.
5. Record sanitized deployment evidence and remaining limitations in
   `specs/engineering-log.md`. Update affected deployment-status documentation
   without including actual subscription/resource names, IDs, hostnames, revision
   names or image digests. Report the fully qualified HTTPS URL to the operator,
   not in checked-in documentation. Never record allowlist addresses, credentials,
   raw SDP, private transcripts or real media.

## Previously committed identifiers

Cleaning the current files does not remove values from Git history, existing
clones or previously built images. This change does not rewrite shared history or
rename Azure resources. These identifiers alone are not credentials and do not
require credential rotation, but any actual leaked credentials must be revoked
and rotated. If organizational policy requires history removal, coordinate a
separately approved history rewrite with repository owners and clone users.
