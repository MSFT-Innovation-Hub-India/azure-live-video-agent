# Requirements and specification index

This is the entrypoint to the agreed constraints and proposed specifications,
not a verbatim copy of the original conversation or a claim of full acceptance.

## Core constraints

- Use WebRTC for primary browser-to-Azure live audio and video input, with
  simultaneous listening and speaking. Output is audio/text, not generated video.
- Keep Azure credentials on the trusted Node.js backend and use keyless
  Microsoft Entra authentication, including managed identity when hosted.
- Separate reusable media, session and caption components from scenario-owned
  prompts, policies, schemas and tool handlers. Execute tools on the backend.
- Keep camera sharing opt-in and stop capture on close. Do not record media or
  persist transcripts by default.
- Any backend WebSocket sideband carries control/events, not primary media.
  A scenario switch must create an isolated new session.

## Specifications

| Document | Responsibility |
|---|---|
| [Functional requirements](functional-requirements.md) | Behavior, scenario boundaries and acceptance criteria. |
| [Non-functional requirements](non-functional-requirements.md) | Proposed quality, privacy, reliability and production targets. |
| [Solution architecture](solution-architecture.md) | Components, trust boundaries, media paths and delegation diagrams. |
| [Detailed design](solution-design.md) | Session lifecycle, captions, tools and declarative contracts. |

## Current implementation boundary

The implemented demo has one live-questions scenario, direct WebRTC media,
native captions and a backend Frankfurter exchange-rate tool. Additional
scenarios, in-session switching, user sign-in, distributed state and production
SLO acceptance are not implemented. Proposed specification targets are not
evidence of provider support or measured guarantees.

Start with the [README](../README.md) to run the solution and the
[code walkthrough](../docs/code-walkthrough.md) to follow its implementation.
Use the [engineering log](engineering-log.md) for dated evidence and unresolved
limitations. For deployment, follow the [Azure CLI runbook](../docs/deployment.md);
deployments require a separate request and private local target configuration.
