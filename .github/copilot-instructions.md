# Copilot workspace guidance

Follow the repository-wide instructions in [AGENTS.md](../AGENTS.md) and the requirements and design under `specs/`. Treat the specifications as proposed until verified. In particular, keep the primary media path on WebRTC, preserve full-duplex audio and video input, isolate scenario-specific tools and prompts from generic components, use keyless Entra authentication on the trusted backend, and record substantive sanitized findings in `specs/engineering-log.md`.
