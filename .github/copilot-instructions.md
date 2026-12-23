# Copilot workspace guidance

Follow the repository-wide instructions in [AGENTS.md](../AGENTS.md) and the requirements and design under `specs/`. Treat the specifications as proposed until verified. In particular, keep the primary media path on WebRTC, preserve full-duplex audio and video input, isolate scenario-specific tools and prompts from generic components, use keyless Entra authentication on the trusted backend, and record substantive sanitized findings in `specs/engineering-log.md`.

Deploy this solution using **Azure CLI (`az`), not azd**. For application-only updates, follow [the deployment runbook](../docs/deployment.md): build in the existing ACR with `az acr build`, resolve the image digest, then use `az containerapp update --image` on the existing app. Preserve all non-image configuration, particularly ingress/IP restrictions and managed identity. Do not require `azure.yaml` or an azd deployment plan, initialize azd, or reapply infrastructure merely to redeploy code.

Use the ignored `.env.deploy.local` through `npm run deploy:check` / `npm run deploy`. Commit only `.env.deploy.example` placeholders; runtime-specific settings belong in ignored `.env` or Azure environment settings. Do not copy real subscription/resource identifiers, endpoints, app URLs or image digests into tracked files, documentation, examples or logs.
