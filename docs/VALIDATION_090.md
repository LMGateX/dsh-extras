# Extras 0.9.0 validation — root-goal refusal stop

Scope: [0.9.0 acceptance](AMENDMENTS.md) on the exact official DSH `0.2.3-alpha.3` npm graph. All DSH processes and installs used disposable HOME, DSH_HOME, profile, XDG, cache and temporary paths; browser hosts bound to isolated loopback endpoints. No actual local profile or live Web GUI was tested or changed.

## Tested inputs

- The official [`dsh-v0.2.3-alpha.3` tag](https://github.com/deepseek-ai/deepseek-harness/tree/841f76d3c51966375ebed9b25512ebce4ac02079) resolves to `841f76d3c51966375ebed9b25512ebce4ac02079`. The separately fetched `@deepseek-ai/dsh-goal-round-driver@0.2.3-alpha.3` npm archive matched SHA-256 `c412a09407eac8bc3d4cc855707f9ec878f4b5c56574cd76f70b05da04e606e1`; its `lib/index.js` matched `8c56696eaac68e61a38b1068ea0f0dff976440e72b49ef4814fbea93c8b48b0c`. Native preflight checked 368 packages, Cordis `4.2.0-alpha.2` and the exact driver. Node `24.22.3`, npm `11.19.1`, Chromium `159.0.8154.6`.
- The final code archive input is `22ab2f425b61ac7cf811be38868ddadd152d2c5c`; this validation report is not a package input. `npm run typecheck`, `npm run build`, `npm run pack` and `sha256sum -c SHA256SUMS` succeeded. There are seven synchronized archives; the SHA-256 of the checksum file is `733325f0ca052d42b0f29a5f17a8c9e38039bf2d83c0ef0381ccd1ae44b435ef`.

## Test evidence

- `npm test` executed 915 source cases: 914 passed, with no skips; one existing exact schema-default assertion omitted the new default-off field. After updating that test-only assertion (and positively checking volatility), the focused Goal-wait, refusal and native SettingsForms tests passed 56/56. All 915 source cases therefore have passing evidence across the two runs; the full command did not pass in a single run.
- `npm run test:artifacts` executed 102 cases (nine files) on the final archive bytes: 100 passed, including native Web/Chromium for all seven distributions, consumer installs/declarations, ownership, migration, compaction, and host-timezone wire tests. The two remaining cases failed to remount the test fixture because a disk write equal to the unchanged profile was a no-op after an in-memory Loader opt-out. Restoring the fixture using the same native Loader seam and rerunning `node --expose-internals --test --test-concurrency=1 test/artifacts/native-goal.test.ts` on the **same archive bytes** passed 40/40. All 102 packaged cases have passing evidence across those runs; no cases were skipped and no archive code was rebuilt between the runs.

## Independent evidence

- Standards and Spec review reproduced a replay across remount and flagged queued Jobs wake, canonical opt-out and readiness reporting. The final re-review checked the mount/session sequence floor, accepted root value and read-only migration admission, and found no remaining blocker.
- The official GitHub v0.8.1 combined archive was downloaded and checked against its published SHA256SUMS (`69cfab16c0b4746021b72d81accdebf8dc27ef54773f57e67d29643d62d663dc` for the archive). The exact native CLI installed it and then the final v0.9.0 combined archive (`8584f7eac9d2774c2e42918727abeb2d3c0c89fdd0541eea6bb354b3c0b43c92`) with `plugin add --ignore-scripts --no-optional --config.auto-install-peers=false` in a fresh isolated profile. The installed version and host entry matched the final archive, native `--dump-config` output was byte-identical across upgrade, and the profile patch checksum was unchanged. Replacement strategy, disabled waits, custom hold limit, false retry setting, empty providers and zero compaction retry count all survived. Four isolated native boots confirmed absent opt-in → disabled, explicit opt-in → active across restarts, and restoration → disabled. This is settings readiness/upgrade evidence, not an additional provider refusal test.

## Scope limits

The protection requires accepted opt-in, verified host and a recognized live root. Errors before host verification, unrecognized codes or prefixes, child failures, and providers that remove the identifying details are not covered. Refusal tests use offline synthetic provider failures through the exact native Agent/Session/Goal stack; no external model or previous user session is exercised by release validation. Earlier host versions, Desktop, other platforms and unofficial hosts are not recertified. No GitHub Actions, Extras npm publication or local DSH installation.

## Publication verification

Publish these exact archives and checksum manifest with the annotated `v0.9.0` tag. Download all eight release assets to a fresh directory; compare against the tested bytes, run `sha256sum -c SHA256SUMS`, and inspect each manifest’s package name, Extras version and native DSH engine. The release commit only adds test/validation evidence to the tested archive input.
