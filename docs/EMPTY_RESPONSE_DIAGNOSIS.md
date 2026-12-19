# `EMPTY_RESPONSE` on DSH 0.3.0-rc.4

This is a diagnostic record and offline reproducer, not a release contract change or a production retry policy.

## Evidence

In one anonymized OpenAI Responses session, 138 provider attempts ended with an empty or whitespace-only text block and no visible text delta or tool call. They formed 42 same-step failure chains: 29 later succeeded in the same step, and 13 exhausted the five native retries. There were 125 `EMPTY_RESPONSE` retry events. In the last chain all six attempts reported 165,749 input tokens including cached tokens; each retry reported 165,746 cache-read tokens. None of those retries admitted another stock clock message. These are post-adapter events, not raw SSE; the token accounting does not establish a cache defect, and successful requests also occurred at comparable context sizes.

Extras classifies a normal stream `stop` without visible content; native DSH owns the five-retry budget, delay and backoff cancellation. The native loop prepares each request and refreshes registered runtime context, but the clock plugin contributes its snapshot in `agent/pre-step`, which is outside that retry loop. `refreshIntervalMs: 0` admits a clock at every eligible step, not every attempt. When the budget is exhausted, the loop emits `agent/error`. Both the stock Goal driver and the Extras replacement driver disarm on that event; the durable Goal phase and revision are unchanged.

### Incident follow-up: the text item completed, but it carried no text

- All 138 failed attempts had a `final_answer` text replay signature. In the installed Responses adapter, that signature is assigned in the `response.output_item.done` branch for a message item, which takes its text from that event's `item.content`. The normalized stream had no non-whitespace text delta, nonempty text block, or tool call. This rules out a wholly missing text-item completion event, not an empty item that conflicts with a nonempty terminal snapshot.
- The final six attempts had distinct provider response IDs, native `stop` (not `length`), zero-length text/reasoning blocks, and a reasoning item with opaque state and empty visible summary/content. DSH's recorded request header resolved a 128,000-token output budget at `high` effort; wire-level option overrides are not known. The 16–24 billed output tokens are consistent with reasoning-only work, but the normalized usage does not retain `reasoning_tokens` separately.
- In this session, 31 successful attempts also had exactly 3 uncached input tokens (45–600 output tokens). All 29 recovered chains had the same total input count on their last empty and subsequent successful attempt; 16 had the same cache-read/uncached split as well. Token counts are not a byte-for-byte comparison, but neither a 3-token uncached count nor that cache split determines the result.
- The screenshot's tooltip matches the local Sub2API v0.2.28 UI source. Its usage rows store counts and request correlation fields, not the successful SSE body. In the matching local gateway source, pre-output empty-completion failover is gated by whether output has started: `output_item.done` can mark output as started even without usable text, before the terminal empty check. This is a source-level explanation for how an empty stream can be billed/forwarded rather than failed over; the live gateway build, account path, and raw frames were not verified.

The remaining discriminating data is the difference between upstream and downstream at the gateway, if retained: text and tool-call lengths/counts in each message `response.output_item.done`, and in `response.completed.response.output`, plus terminal status and `usage.output_tokens_details.reasoning_tokens`. If the completed item and terminal snapshot are empty on both sides, try a bounded provider/route fallback for an empty generation. If the terminal snapshot alone is nonempty, the client parser loses that text. If the upstream item has text but the downstream item is empty, investigate gateway forwarding or normalization. A billing row cannot distinguish these three cases.

### Where to spend a bounded retry experiment

Count each `(turn, step)` once. Of 1,681 entered steps, 42 had at least one `EMPTY_RESPONSE`. Grouping by the number of consecutive empty attempts before success gives the following observed baseline; this is not an estimate of what intervention would have recovered.

| Native retry number | Chains still retrying | Recovered then | Of those, next action was a tool |
| --- | ---: | ---: | ---: |
| 1 | 42 | 12 | 5 |
| 2 | 30 | 7 | 4 |
| 3 | 23 | 7 | 2 |
| 4 | 16 | 2 | 2 |
| 5 | 14 | 1 | 0 |

The first three retries already recovered 26 of 29 eventually successful steps. A single refresh before **retry 4** (request 5, after four consecutive empty responses) would have left those 26 untouched and affected only the remaining 16 chains. Of those, three recovered anyway, so compare against the unchanged native policy rather than crediting every success to the refresh. Never turn an empty stop into a successful wait: 13 of 29 recoveries were tool calls.

All 13 exhausted turns began with agent messages (12) or a subagent settlement (1); none had new human input. But 209 of 232 turns began with one of these sources, so this is weak evidence for a cause. There were 24 turns with human input at any step. All 13 exhaustions clustered from turn 167 onward; neither that timing nor these correlates prove the agent intended to wait. See the [DSH-only options and limits](RESEARCH_EMPTY_RESPONSE_DSH.md).

## Offline reproduction

```bash
DSH_RUNTIME_ROOT=/path/to/dsh-install-anchor node --test test/modules/retry/empty-response-{diagnosis,wire}.test.ts
```

Use a DSH 0.3.0-rc.4 package resolution anchor (or omit `DSH_RUNTIME_ROOT` when the project's pinned host is installed). The fixtures contact no provider and use no session content.

1. Feed the native loop a mock whose normal completions stay empty until the request contains a changed clock context. Even with the stock clock interval set to 0, it receives six identical message arrays in one step. The turn fails and the real Goal driver disarms without changing the durable Goal revision.
2. Feed the same mock via the same loop with a test-only dynamic context marker, set only after native retry admission. The second call sees it, completes the same step, and consumes exactly one retry. Disabling marker insertion makes the assertion fail (six calls instead of two). This proves that a bounded request perturbation can reach the adapter; the mock makes no claim about real model behavior.
3. Feed the installed Responses adapter four synthetic SSE variants. A missing item-done event with a nonempty terminal snapshot yields `EMPTY_RESPONSE` without a text signature. An empty item-done yields `EMPTY_RESPONSE` with a `final_answer` signature regardless of terminal snapshot text, matching the incident's retained shape. A nonempty item-done produces a visible answer. The two signed-empty variants remain indistinguishable using the durable event log alone.

4. [HTTP wire probe](../test/modules/retry/empty-response-wire.test.ts): let a synthetic Responses tool call execute once, then return empty text on all six attempts of the next step. Inspect the real serialized request bodies using offline fetch. Adding one test-only runtime context on retry 4 preserves the full previous input prefix, including the tool result. Retry 5 repeats the changed input without a second marker. The native budget still ends in error and the tool executes once. The following human turn retains the marker in history plus a new snapshot clearing it. This **is not** a per-request-only edit. Setting the probe threshold beyond the budget fails its input-length assertion (4 instead of 5).

## Operational handling and next decision

- For a stalled Goal, switch to another known-good route, then use `/goal resume` if the Goal is still `active / disarmed`. This is a new Goal round, not exact replay of the failed model request. The stock **Continue generating** action is only eligible after admitted human input (or a previous manual retry); background-only turns need not expose it. Confirm current work before resuming a Goal that may already have performed tools.
- Do not turn `EMPTY_RESPONSE` into a successful blank completion, set endless retries, or automatically re-arm a Goal from a terminal error without a recovery protocol. These would respectively hide the error, spend unbounded calls, or let the driver proceed past a failed step.
- Capture sanitized Responses metadata at the gateway and client boundary first: request correlation ID, terminal status, event types, output item types, and lengths/counts of terminal text, text deltas, and tool calls. No credentials, prompts, or response payloads are necessary. Non-empty terminal output missing from intermediate events points to gateway compatibility or a parser fix, not a larger retry budget. A parser fix must avoid duplicate text and must not execute unfinalized tool calls.
- If the raw completion is genuinely empty, compare identical replay input versus one request-tail refresh after consecutive `EMPTY_RESPONSE`s on a sandbox route, using bounded traffic and no tools. Measure same-step recovery, attempts, cache-read tokens, and latency; keep the five-retry budget and cancellation. The fixture uses the existing runtime-context seam, not the native clock plugin or a production setting. A production implementation needs an explicit contract for scoping and history/cache effects; no automatic change is enabled by these tests.
