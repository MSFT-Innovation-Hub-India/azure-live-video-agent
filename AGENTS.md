# Workspace agent instructions

## Source and scope

- Read `specs/requirements.md`, then the four linked specifications before changing architecture or behavior. The specifications are proposed design, not proof of implementation or provider support.
- Preserve the user's core constraints: WebRTC for primary live audio/video; simultaneous listening/speaking/video input; Azure GPT-Live with Entra/managed identity; reusable shared runtime separated from scenario-specific prompts, policies and tools.
- Video is input; generated output is audio/text. Do not describe the local video preview as model-generated video.
- An optional trusted server-side WebSocket sideband is for control/events, never the primary media path. If a change would require all WebSockets to be prohibited, stop and resolve the feasibility gap rather than silently changing the transport.

## Engineering loop

1. Before planning, implementing, or debugging, read the [engineering log](specs/engineering-log.md) for prior decisions, known pitfalls, and failed approaches. Then review the requirement and existing code; identify assumptions, trust boundaries, related tests, and affected documentation.
2. Make the smallest coherent change with explicit error handling, typed/validated boundaries, accessibility and privacy by default. Follow existing project conventions.
3. Add focused tests for new behavior and negative/security paths; run the smallest relevant tests plus type/lint/build checks as applicable. Never claim verification without evidence.
4. Review requirements and isolation, update directly affected specs, and record new reusable learnings, substantive decisions, and failed approaches in the engineering log before handoff. Include sanitized evidence and the resolution or next check. Do not retry a known failed approach unless new evidence or changed conditions justify it; record why.
5. State remaining blockers and unverified assumptions. Never store secrets, audio/video, raw SDP, private transcripts or personal data in instructions, logs or memory.

### Subagent delegation

- For substantial feature work, identify independent workstreams and use subagents where they can make meaningful progress in parallel. For example, delegate scenario-specific implementation while the lead works on shared code, or delegate test or documentation updates once the contract is stable. Keep small or tightly coupled changes with the lead.
- Give each subagent a bounded objective, relevant requirements, file ownership, and expected deliverables. Avoid overlapping edits. The lead coordinates dependencies, integrates the results, and verifies the combined change end to end.
- In the handoff for substantial features, report how many subagents were used and what they owned. If none were used, say why.

## Deployment route

- For this repository, use **Azure CLI (`az`)** to deploy or redeploy the solution. Follow [the deployment runbook](docs/deployment.md) before any deployment.
- Normal application updates must use the existing Azure Container Registry and Container App: `az acr build`, resolve the image digest, then `az containerapp update --image`. Do not provision replacement resources.
- Run `npm run deploy:check` to validate the Git-ignored `.env.deploy.local`, then `npm run deploy` when deployment is requested. Use `.env.deploy.example` as the committed template. Never commit actual Azure subscription/resource identifiers, endpoints, app URLs, image digests or private target settings in source, instructions or documentation; keep runtime environment-specific values in ignored `.env` or Azure environment settings. Public model names and synthetic examples are allowed.
- Do not introduce or require azd, `azure.yaml`, or an azd deployment plan for this CLI route. Missing azd artifacts are not a deployment blocker. Do not select an azd-only workflow merely because the user asks to deploy.
- For image-only updates, preserve ingress/IP rules, managed identity, registry configuration, environment variables, scaling and other non-image settings. Do not reapply `infra/container-app.bicep`; its empty allowlist default can remove existing restrictions.
- Verify the selected subscription and existing target, retain the previous image digest for recovery, run relevant application checks, wait for the new revision to be healthy/ready with intended traffic, and verify deployed behavior before claiming success.
- A request to change infrastructure or deployment tooling requires separate scoping; do not infer it from a routine redeployment request. These instructions select the route, not authorization to deploy without a user request.

## Provider and scenario safeguards

- Verify the Azure GPT-Live-specific documentation, actual deployment name, endpoint, API features, quota and RBAC before implementation; do not substitute the generic Realtime API or an OpenAI example without checking compatibility.
- Use trusted, reviewed scenario registration and enforce tool authorization, validation and confirmation on the server. Never trust model instructions or browser messages as authorization.
- A scenario switch starts an isolated new session. Ignore stale events and prevent cross-scenario state, captions or tool results from leaking.
- Keep camera off until explicit user action; stop media capture on close. Do not enable recording or transcript persistence by default.

## Current implementation

- Node 22.18+ runs erasable TypeScript directly; `npm run build` typechecks and compiles browser/server output. `npm test` covers tools, captions and API/session behavior; `npm run test:browser` uses synthetic media. `npm run test:live` uses Azure and incurs usage charges.
- The app defaults to loopback locally and supports explicitly configured Azure container hosting. It is not an authenticated public service. The browser has an opaque local ownership cookie; Azure credentials remain on the backend.
- Azure currently rejects `session.speech_eagerness` in the tested deployment. Do not copy that field from OpenAI examples without revalidating support.
- If you are in VS Code, read the vscode-microsoft-foundry skill first.
