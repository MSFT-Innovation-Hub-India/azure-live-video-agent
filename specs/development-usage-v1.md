# Version 1 development usage

This is a point-in-time record of the Copilot-assisted work on the first local Live Studio demo: live video input and duplex speech, with the previous demo tool. It covers the specification request, implementation and testing, and the automatic conversation summarization immediately afterward. Later chat replies are excluded. This historical record does not describe or validate the later Frankfurter exchange-rate integration.

## Copilot orchestration

Copilot Fusion (`hydrafusion`) was used for both the specifications and implementation. The session recorded a **single-model pattern** for each request; it does not establish that multiple models collaborated within either request. Copilot Auto selected the models below. No coding subagents were started.

| Work                            | Development model | Model calls |   Input tokens | Output tokens |
| ------------------------------- | ----------------- | ----------: | -------------: | ------------: |
| Specifications and architecture | `gpt-6.1-terra`   |           9 |        780,238 |        13,727 |
| App implementation and testing  | `gpt-6.1-sol`     |          72 |     13,213,625 |        54,812 |
| Automatic chat summarization    | `gpt-6.1-sol`     |           1 |        219,029 |         3,750 |
| **Total**                       |                   |      **82** | **14,212,892** |    **72,289** |

The implementation request alone used **13,268,437 input and output tokens** and made 98 recorded tool calls. The specifications request made 30 tool calls. These tool calls are distinct from model calls and do not imply subagent use.

Of the total input tokens, **13,917,293 were cache reads** and are already included in the input column, not additional tokens. Input totals sum repeated context across model calls; they are not the size of one prompt or the amount of unique source text.

### Delegation approach

The original request asked for an iterative “Agentic Loop,” but did not explicitly ask Copilot to delegate work to multiple agents. The v1 work was therefore completed in a single-agent context; its task handling and tool calls were not divided among coding subagents. Since then, `AGENTS.md` has been updated to encourage subagent use for substantial work with independent, parallelizable workstreams, and to require clear ownership, integration and verification by the lead agent. Delegation will depend on the scope of future scenario work; it is not assumed to be useful for every task.

## Evidence and access

For observed work after the subagent instructions were added, see
[post-v1 Copilot engineering evidence](development-usage-post-v1.md). That
follow-on record has its own time window and accounting limitations; its
subagent activity does not change the no-subagent finding for this v1 snapshot.

The record was derived from the local Copilot session log for the **Video agent specifications** session on 2026-12-22. Its completed Fusion records report the model and call/token totals for each development request; the summarization event reports its usage separately. Tool-call starts and subagent events were counted for the two requests. These figures are a historical snapshot, not an automatically updated usage dashboard.