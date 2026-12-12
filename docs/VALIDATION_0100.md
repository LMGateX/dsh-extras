# Extras 0.10.0 release validation

Target: exact stock **DSH 0.3.0-alpha.1**; [source and API audit](UPSTREAM_DSH_030A1.md), [release gates](AMENDMENTS.md#2026-12-12--extras-0100-qualify-exact-dsh-030-alpha1-and-improve-settings-layout).

## Inputs and isolation

- Upstream: `git clone --depth 1 --branch dsh-v0.3.0-alpha.1 https://github.com/deepseek-ai/deepseek-harness.git`; verified `HEAD` at `741a7ae1a55f760398cf93ae3fd9dbd97cb07e90`. Prior qualified host source: `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`. These are source inputs, not the runtime used in browser acceptance.
- Runtime: Node 24.22.3, npm 11.19.1. `npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/` from the new lock in a disposable directory. `npm run host:check` on the worktree and an independent check of the clean install found 390 native packages on the target graph, including Cordis 4.2.0-alpha.4; no production node_modules link. The previous-version, mixed-version, shadow-copy, changed-byte and missing-graph refusal suite passed (25/25).
- Development used a dedicated Git worktree. Host processes used temporary homes, DSH homes/profiles, XDG paths and temporary ports. Headless Chrome for Testing 156.0.8078.4 used disposable browser data and offline/metadata-only providers. No production plugin install, profile write, GUI request, host restart, npm publication or GitHub Actions.

## Verification procedure

Set `DSH_EXTRAS_CHROMIUM` to the isolated test browser executable. Run the following inside the disposable test environment; `FROZEN` is an absolute directory containing the final seven actual archives and their checksum manifest. Keep it separate from build output.

```sh
npm run typecheck
npm test
npm run build
npm run pack
(cd "$FROZEN" && sha256sum -c SHA256SUMS)
DSH_EXTRAS_ARTIFACT_DIR="$FROZEN" npm run test:artifacts
node test/release/upgrade.mjs "$OLD_GRAPH" "$NEW_GRAPH" "$OLD_COMBINED" "$NEW_COMBINED"
```

The packed gate can be partitioned by test file and, for the native profile journey, by named test. Every member must consume the **same** frozen files; `native-reasoning` also honors the artifact-directory override. The previous graph is installed with `npm ci` from the Extras v0.9.1 lock (standalone CLI installation can float transitive Cordis). The upgrade gate checks native composition and persistence, not a hot swap of a busy host.

## Final artifact provenance

Packaging inputs were frozen at `923e859c821b2c5a3b590ee11fbb3b7ee8d78f54`. The final checksum manifest SHA-256 is `81aaf2368cd6757a25d21d37329241101dc728e02866fdba913965e46d36ed6f`; combined archive SHA-256 is `a585bd332a0fd362e38a4c7798241da1fccccebb6e207aa5bcc6907b4d961396`. The last retry lock-path correction changes only the combined and retry package bytes. Five other archives are independently byte-identical to the previous candidate, and the final runs below point to the final archive set.

The prior combined archive from the official Extras v0.9.1 release was checked against its released SHA-256 (`22b177795500ac02d6fce11de70ed332ad06846e176faec6e8d80898f7a83bee`). The upgrade gate preserves explicit selected settings, including false/zero/empty values and Goal rules, and keeps the native driver enabled. Two cross-host archive replacements must be rejected with installed bytes retained, and two launch compositions must explicitly skip the wrong version without an exemption.

## Final packed and native results

All results below used the final checksum-verified archive directory. These partition the full packed suite (10 files); no tests were skipped.

| Gate | Passed | Evidence |
| --- | ---: | --- |
| Clean consumer packages and public types | 15 | All seven actual npm-installed archives, selected manifests/imports/notices, and strict consumer declarations. |
| Standalone migration CLI | 20 | Unhoisted consumers, native anchored CLI, ordered overlays, selective rollback, concurrent and interrupted edits. |
| Native Goal and runtime migration | 49 | Combined/split strategies, restart/co-presence, refusal/ownership, anchored foreign and earlier runtime boundaries. |
| Native compaction reasoning | 3 | Combined and both independent policy providers; native summary uses exact effort with no extra dispatch. |
| Native retry settings | 2 | Combined and retry split: real authenticated native inventory/edit, CAS, effective budget and preserved unrelated data. |
| Native Web settings | 8 | Seven CLI compositions with distinct split co-presence, seven settings journeys; actual manager layout, keyboard draft/save and stock catalog with exact provider/model/effort IDs. |
| Native Chime arrival | 1 | Stock and deliberate Session status fault; optional dependency does not block Extras settings. |
| Native Host Timezone | 8 | Combined and standalone actual prompt/schedule wire, reconnect, cache, host zone rotation, disable and changed-artifact refusals. |
| **Total** | **106** | All backed by the final archive bytes. |

The old-version upgrade gate exited 0: two accepted native CLI compositions, two incompatible archive replacement refusals preserving the compatible bytes, and two incompatible launch compositions excluding the bundle. The same disposable profile patch stayed at SHA-256 `7c3f4f9e34608417197369dbe81a2db6e823f783dd88511df9a117ddd8cbaf7b`; installed host/client/patch bytes matched their archives.

Independent Standards and Spec reviews verified the follow-up fixes: accessible collapsed controls and truthful stored/live summaries; exact-host stopped and injected torn-delivery tests; retry profile admission before native synchronization under its locks and alias refusal before lock takeover. Isolated Chromium captured the real combined overview at 1280 × 900 and the focused narrow form at 390 × 844. Emitted/packed tests cover dark/light and Chinese/English; no claim of live-user or Desktop GUI coverage.

The phase-specific negative retry tests were observed failing before protection and passing after it: the native editor would normalize a retired manifest in the lock gap, and stale lock takeover could delete an aliased input before its callback. The guard preserves read-only inputs against cooperating native writers. The provider UI does not claim a write was refused when a post-write status confirmation is unavailable.

## Final source results

`npm run typecheck`, `npm run build`, `npm run pack` and native graph preflight passed. All 83 source test files from the ordinary test entry were covered, **957/957 passing, no skips**: client 180, migration 244, integration 144, modules 209, rest 178, plus 2 real native TurnTail browser tests. The five independent groups ran in separate disposable environments with `node --expose-internals --test --test-concurrency=1 <test files>`; the TurnTail pair ran under the same isolation separately.

A prior full serial run exposed a test-harness timing race: after a successful recovery POST, its eligible GET could arrive after the test captured its ineligible-state baseline. A delayed-response experiment reproduced the race before any Session state changed. The final fixture waits for the successful POST and that GET before entering four ineligible states; each retains the zero-read and hidden-card assertions. No shipping bytes changed for this test-only correction.

## Coverage boundaries

Browser checks exercise the stock Web settings form, not Desktop; offline provider requests exercise native dispatch without using external model credentials. SSH exec hosts, third-party registries and future DSH versions are not certified. The user-requested no-install boundary is evidenced by isolated execution, not by inspecting a personal profile.

## Publication check

Push `main` and annotated `v0.10.0` together. Publish the frozen seven archives and `SHA256SUMS` directly on GitHub, then redownload into a fresh directory. Verify `sha256sum -c SHA256SUMS`, compare the manifest and all seven archives byte for byte with the tested copies, and verify the remote tag resolves to the release commit.
