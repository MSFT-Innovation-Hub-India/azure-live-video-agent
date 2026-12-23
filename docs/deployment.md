# Deployment runbook: Azure CLI

Use **Azure CLI (`az`)**, not Azure Developer CLI (`azd`), for this solution.
Routine redeployment builds and replaces the application image in existing Azure
resources. It does not need `azure.yaml`, azd initialization, an azd deployment
plan or infrastructure provisioning. Deployment still requires a user request.

## Existing target

These are the verified targets as of 2026-12-23. Recheck them before deployment;
do not create replacements or silently change subscription.

| Setting | Existing value |
|---|---|
| Subscription ID | `bc2e2415-164d-45a5-9a4a-29d9264a343e` |
| Resource group | `pcdotai-agent` |
| Container App / container | `videoagent-live` |
| Container Apps environment | `pcdotai-agent` in South India |
| Container registry | `pcdotaiagentd10b5a` |
| Image repository | `videoagent-live` |
| User-assigned managed identity | `id-videoagent-live` |
| Application | https://videoagent-live.whitemoss-1ee70859.southindia.azurecontainerapps.io |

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

Run from the repository root in PowerShell. These commands create a uniquely
tagged image and update only the named container's image, pinned by digest.

```powershell
$subscription = 'bc2e2415-164d-45a5-9a4a-29d9264a343e'
$registry = 'pcdotaiagentd10b5a'
$tag = 'release-' + (Get-Date -Format 'yyyyMMddHHmmss')

az acr build --subscription $subscription --registry $registry --image "videoagent-live:$tag" --file Dockerfile --no-logs .
if ($LASTEXITCODE -ne 0) { throw 'ACR build failed; do not update the app.' }

$digest = az acr repository show --subscription $subscription --name $registry --image "videoagent-live:$tag" --query digest -o tsv
if ($LASTEXITCODE -ne 0 -or !$digest) { throw 'Cannot resolve the built image digest.' }

$image = "$registry.azurecr.io/videoagent-live@$digest"
az containerapp update --subscription $subscription --resource-group pcdotai-agent --name videoagent-live --container-name videoagent-live --image $image --query '{state:properties.provisioningState,latest:properties.latestRevisionName,ready:properties.latestReadyRevisionName}' -o json
if ($LASTEXITCODE -ne 0) { throw 'Container App update failed; inspect revision state.' }
```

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
   and report the fully qualified HTTPS URL. Never record allowlist addresses,
   credentials, raw SDP, private transcripts or real media.
