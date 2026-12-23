# Post-v1 Copilot engineering evidence

After the [v1 implementation](development-usage-v1.md), the workspace instructions
were updated to encourage useful subagent delegation. Three local session logs
show how that changed the engineering workflow.

## How the agentic engineering loop ran

1. **Ground the work.** Read requirements, `AGENTS.md` and prior findings in the
   engineering log before choosing an approach.
2. **Delegate selectively.** Three background subagents handled hosted-runtime
   changes, exchange-rate documentation, and deployment tooling/tests. Each had
   explicit ownership and constraints; the lead continued independent work.
3. **Review and refine.** The lead inspected returned changes and reused the same
   agents for corrections. Review caught Host/Origin pairing issues and missing
   support for Azure's valid `RunningAtMaxScale` state.
4. **Integrate and verify.** Relevant tests, build/type checks and browser checks
   covered the combined changes. Following a separate deployment request, the
   lead used Azure CLI and verified the deployed synthetic audio/video round trip.
5. **Record the learning.** Sanitized findings and failed approaches went into the
   engineering log; reusable deployment guidance went into instructions and the
   runbook.

## Key takeaways for readers

- **Delegation needs boundaries, not just more agents.** Clear contracts and file
  ownership enabled parallel work; the lead remained accountable for integration.
  Small or tightly coupled tasks stayed with the lead.
- **A handoff is not proof of correctness.** Review and regression tests corrected
  initial results. Mocked success did not cover every real Azure behavior.
- **Instructions guide; executable checks provide evidence.** The engineering log
  carries lessons forward, but instruction files are not a CI service or an
  autonomous engineering daemon. Implementing deployment tooling did not itself
  authorize cloud changes.

## Evidence boundary

This snapshot covers events from **2026-12-22 13:39:22.188 UTC** to immediately
before **2026-12-23 05:11:06.867 UTC**. Assignments, lifecycle events, follow-ups
and handoffs establish the three subagent launches. No aggregate token/cost or
speedup claim is made; raw logs and private identifiers remain local.

See the [engineering log](engineering-log.md) for historical outcomes and the
[engineering and testing guide](../docs/engineering-and-testing.md) for runnable
workflows.
