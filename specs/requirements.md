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
| [Shop the Look requirements](shop-the-look/functional-requirements.md) | Scenario-specific shopping and catalog-search behavior and acceptance. |
| [Shop the Look technical design](shop-the-look/technical-design.md) | Scenario isolation, search, product presentation and integration gates. |

## Current implementation boundary

The implemented demo has Live questions and Shop the Look scenarios, direct
WebRTC media, native captions and trusted backend tools. In-session switching,
user sign-in, distributed state and production SLO acceptance are not
implemented. Proposed specification targets are not evidence of provider
support or measured guarantees.

The local implementation includes a landing page with distinct scenario
layouts, session-only recipient preferences, constrained category retrieval
and progressive shopping cards. Representative relevance, provider behavior
for this revision and production acceptance remain open. See the shopping
requirements and design for the specific limits and outstanding checks.

Start with the [README](../README.md) to run the solution and the
[code walkthrough](../docs/code-walkthrough.md) to follow its implementation.
Use the [engineering log](engineering-log.md) for dated evidence and unresolved
limitations. For deployment, follow the [Azure CLI runbook](../docs/deployment.md);
deployments require a separate request and private local target configuration.
