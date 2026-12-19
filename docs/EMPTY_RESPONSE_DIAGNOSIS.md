# `EMPTY_RESPONSE` on DSH 0.3.0-rc.4

This is a diagnostic record and offline reproducer, not a release contract change or a production retry policy.

## Evidence

In one anonymized OpenAI Responses session, 138 provider attempts ended with an empty or whitespace-only text block and no visible text delta or tool call. They formed 42 same-step failure chains: 29 later succeeded in the same step, and 13 exhausted the five native retries. There were 125 `EMPTY_RESPONSE` retry events. In the last chain all six attempts reported 165,749 input tokens including cached tokens; each retry reported 165,746 cache-read tokens. None of those retries admitted another stock clock message. These are post-adapter events, not raw SSE; the token accounting does not establish a cache defect, and successful requests also occurred at comparable context sizes.

Extras classifies a normal stream `stop` without visible content; native DSH owns the five-retry budget, delay and backoff cancellation. The native loop prepares each request and refreshes registered runtime context, but the clock plugin contributes its snapshot in `agent/pre-step`, which is outside that retry loop. `refreshIntervalMs: 0` admits a clock at every eligible step, not every attempt. When the budget is exhausted, the loop emits `agent/error`. Both the stock Goal driver and the Extras replacement driver disarm on that event; the durable Goal phase and revision are unchanged.

## Offline reproduction

```sh
DSH_RUNTIME_ROOT=/path/to/dsh-install-anchor node --test test/modules/retry/empty-response-diagnosis.test.ts
```

Use a DSH 0.3.0-rc.4 package resolution anchor (or omit `DSH_RUNTIME_ROOT` when the project's pinned host is installed). The fixtures contact no provider and use no session content.

1. Feed the native loop a mock whose normal completions stay empty until the request contains a changed clock context. Even with the stock clock interval set to 0, it receives six identical message arrays in one step. The turn fails and the real Goal driver disarms without changing the durable Goal revision.
2. Feed the same mock via the same loop with a test-only dynamic context marker, set only after native retry admission. The second call sees it, completes the same step, and consumes exactly one retry. Disabling marker insertion makes the assertion fail (six calls instead of two). This proves that a bounded request perturbation can reach the adapter; the mock makes no claim about real model behavior.
3. Feed the installed Responses adapter two synthetic SSE streams with identical non-empty `response.completed.response.output`. If the only text is in that terminal snapshot, the fixture yields `EMPTY_RESPONSE`; adding `response.output_item.done` with that same text makes it succeed. This is a second independently reproduced mechanism. We do not have the incident's raw SSE to determine whether it occurred there.

## Operational handling and next decision

- For a stalled Goal, switch to another known-good route, then use `/goal resume` if the Goal is still `active / disarmed`. This is a new Goal round, not exact replay of the failed model request. The stock **Continue generating** action is only eligible after admitted human input (or a previous manual retry); background-only turns need not expose it. Confirm current work before resuming a Goal that may already have performed tools.
- Do not turn `EMPTY_RESPONSE` into a successful blank completion, set endless retries, or automatically re-arm a Goal from a terminal error without a recovery protocol. These would respectively hide the error, spend unbounded calls, or let the driver proceed past a failed step.
- Capture sanitized Responses metadata at the gateway and client boundary first: request correlation ID, terminal status, event types, output item types, and lengths/counts of terminal text, text deltas, and tool calls. No credentials, prompts, or response payloads are necessary. Non-empty terminal output missing from intermediate events points to gateway compatibility or a parser fix, not a larger retry budget. A parser fix must avoid duplicate text and must not execute unfinalized tool calls.
- If the raw completion is genuinely empty, compare identical replay input versus one request-tail refresh after consecutive `EMPTY_RESPONSE`s on a sandbox route, using bounded traffic and no tools. Measure same-step recovery, attempts, cache-read tokens, and latency; keep the five-retry budget and cancellation. The fixture uses the existing runtime-context seam, not the native clock plugin or a production setting. A production implementation needs an explicit contract for scoping and history/cache effects; no automatic change is enabled by these tests.
