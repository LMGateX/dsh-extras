# Release acceptance matrix

For 0.16.3 apply the [exact DSH 0.4.1-alpha.2 amendment](AMENDMENTS.md), including both migration modes from stopped 0.16.2 and all applicable prior gates.

For 0.16.2 apply the [exact DSH 0.4.1-alpha.1 amendment](AMENDMENTS.md). Check Cordis lifecycle, Goal ownership, native retry cancellation, exact npm artifacts and prior-host refusal. Retain E1–E4, native and browser gates, both migration modes from stopped 0.16.1 and same-host retirement, reproducibility and remote verification.

For 0.16.1 apply the [exact DSH 0.4.0-rc.1 amendment](AMENDMENTS.md). Verify native same-route summary effort and explicit Extras rules, prior-version refusal, all seven packages on the published RC, E1–E4, native/browser suites, both migration modes across a stopped 0.16.0 transition and same-host retirement, clean rebuild and remote checksums.

For 0.16.0 use [exact DSH 0.4.0-alpha.2](AMENDMENTS.md): verify pressure and summary-room parity, UI-2/3 on the revised forms, E1–E4, packed native and browser suites, both migration modes across the stopped 0.15.0 host transition and same-host generation handling, reproducibility and remote checksums.

For 0.15.0 apply the [exact 0.4.0-alpha.1 amendment](AMENDMENTS.md), retain E1–E4 and verify the previous published combined archive across a stopped-host transition as well as same-host generation handling.

For 0.14.0 execute [E1–E4](ELASTIC_0140.md) on the exact rc.4 host. Require real packed compute replies on a multicore test host and test the local path under a constrained budget. No DSH or Agent scheduler changes.

For Extras 0.13.0 execute [PERF-1 through PERF-5](PERFORMANCE_0130.md) with the existing applicable rc.4 gates.

For Extras 0.12.1 apply [UP-1 through UP-5](RUNNING_UPGRADE_0121.md#acceptance) using the exact DSH 0.3.0-rc.4 and shipped artifacts. Check both the surviving process and fresh boot.

For Extras 0.12.0 run [retry context strategy acceptance](RETRY_COMPACTION_0120.md#acceptance), including actual packed combined and Retry forms, same-host upgrade from 0.11.1 and remote verification before authorized installation.

For Extras 0.11.0 also apply the [approved retry-context acceptance cases](RETRY_CONTEXT_REFRESH.md#验收与证据界限), packed combined and Retry settings, and native same-host upgrade from the verified published 0.10.3 archive. Live installation is only after remote byte verification; never use the live profile for tests.

For Extras 0.10.3 apply the [exact DSH 0.3.0-rc.4 amendment](AMENDMENTS.md#2026-12-18--extras-0103-exact-dsh-030-rc4) and retain all applicable earlier gates.

For Extras 0.10.2 apply the [exact DSH 0.3.0-rc.2 amendment](AMENDMENTS.md#2026-12-14--extras-0102-exact-dsh-030-rc2) and retain all applicable earlier gates.

For Extras 0.10.1 apply the [exact DSH 0.3.0-rc.1 amendment](AMENDMENTS.md#2026-12-13--extras-0101-exact-dsh-030-rc1) and retain all applicable earlier gates.

For Extras 0.10.0 run the [0.3.0-alpha.1 release gates](AMENDMENTS.md#2026-12-12--extras-0100-qualify-exact-dsh-030-alpha1-and-improve-settings-layout), including UI-2 on the revised combined and split forms, and an isolated native upgrade from published 0.9.1. No production installation.

For Extras 0.9.1, apply A4-S/D/P/R/SAFE from the [exact alpha.4 contract](DSH_ALPHA4_091.md) in addition to applicable earlier feature, migration and safety gates. Do not reuse historical host/browser observations as alpha.4 passes.

For Extras 0.9.0, execute the [root-goal refusal and publication gates](AMENDMENTS.md) in addition to applicable alpha.3 gates below. Verify both combined and standalone Goal-wait archives and an isolated upgrade from v0.8.1. No production installation.

For Extras 0.8.1, apply A3-S/D/P/R/SAFE in the [exact alpha.3 contract](DSH_ALPHA3_081.md), retaining all applicable performance, ownership, migration, and safety gates. Historical evidence is not alpha.3 evidence.

For Extras 0.8.0 execute A2-S/D/P/R/SAFE from the [exact alpha.2 contract](DSH_ALPHA2_080.md), retaining all applicable prior native, browser, migration and ownership gates. No production installation is authorized.

For 0.7.0 execute HTZ-01 through HTZ-06 in the [privacy scope](TIMEZONE_POLICY.md#5-收窄后的验收) plus the [implementation/release contract](HOST_TIMEZONE_070.md), retaining every applicable native/packed/browser/ownership gate. Seven synchronized archives and independently verified actual wire fields are required. The latest explicit local-install exception applies only after isolated and remote verification; documentation/characterization alone is not completion.

For the unreleased 0.7.1 / rc.4 check, apply RC4-S/D/P/R/SAFE from the [rc.4 check contract](<DSH_RC4_071.md>) in addition to all applicable earlier safety gates. The check did not authorize publication. The subsequent [publication contract](<DSH_RC4_RELEASE_071.md>) authorizes final 0.7.1 push/release and requires final-artifact/remote gates; production operations remain excluded. Native CONTENT_REFUSED must remain permanent in both retry and compaction classification, and exact rc.4 guards must retain rc.3/unknown/foreign refusal.

For 0.5.0 additionally execute the [workspace policy contract](WORKSPACE_POLICY_050.md) and the rows below; the independent [native terminal recovery extension](NATIVE_RECOVERY_050.md) has its own adapted-host gate. Stock rc.1 must report recovery unavailable, not a working button. Earlier gates remain unless the explicit 0.5.0 amendments change the configuration authority or distribution count.

For 0.6.0, additionally execute RC2-1/2/G/M/R/W/P from the [fixed rc.2 contract](DSH_RC2_060.md). Earlier applicable gates remain; no local production installation is authorized for this release. Historical rc.1-only companion gates do not certify rc.2.

For the unreleased 0.6.1 / rc.3 check, apply RC3-S/D/P/R/SAFE from the [rc.3 check contract](<DSH_RC3_061.md>) in addition to all applicable earlier safety gates. The initial check did not authorize publication. The subsequent [publication addendum](<DSH_RC3_RELEASE_061.md>) authorizes final0.6.1 push/release and requires final-artifact/remote gates; production operations remain excluded. Historical live-profile observations are not recertified or used as a mutable-profile hash gate for this follow-up.

For 0.5.1, apply every 0.5.0 row and additionally the [follow-up UI contract](UI_REFINEMENTS_050.md) acceptance items: latest-model-failure-only recovery visibility with positive model-failure origin proof, an independently presented recovery card, and global/multi-workspace model and shared-compaction scope switching with explicit inheritance, draft locks and exact opaque IDs. Six synchronized archives remain the distribution set.

| ID | Additional 0.5.0 criterion |
| --- | --- |
| WP-1 | New model-policy is off by default in source/native/packed schemas, migration and runtime; explicit enable survives. Existing four modules retain behavior. Existing 0.4 journal upgrades preserve source/backup/operation provenance while adding the fresh disabled module. |
| WP-2 | Real native Agent/LLM calls verify two workspaces, root/all depths, spawn/fork seed, resident wake, accepted live updates, cold resume and durable manual choice. Never route a captured step via deprecated hooks. |
| SC-1 | Both standalone distributions execute full native compaction reasoning without the other package; separately bundled copies share one persistent canonical revision, exact workspace overrides and deterministic single executor with safe disable/HMR/foreign-owner handling. |
| SC-2 | Legacy policy import/recovery is recorded and CAS-safe; both settings routes use native owner/Host/Origin admission, bounded semantic validation and read-only refusal. In-flight requests retain captured canonical policy/effort; native automatic/manual/tool/overflow/model-switch gates stay mandatory. |
| UI-2 | Emitted and actual packed settings support module/responsibility collapse, expand-all, keyboard/focus, Chinese/English and light/dark/narrow layout without remount/write/draft loss; hidden drafts receive conflicts and accurate dirty/error summaries. |
| UI-3 | Two shared-policy entry surfaces edit the same accepted authority and handle revision conflicts without rebase, preserve explicit empty rules and workspace reset/inheritance, retain drafts on collapse and reject scope changes with unsaved changes. |
| RET-1 | True native deepseek/pi provider registrations receive revision-fenced path mutations only; normal5 dispatches at most six attempts, always includes permanent failures with explicit risk notice, fixed/exponential settings and native cancellation hold, secrets/other fields survive. |
| DIST-3 | Six synchronized packed consumers, strict public declarations/selected code and peers; actual disposable native host/browser install, upgrade and settings persistence. Published download checksums match tested archives. No Actions/npm publish. |
| REC-1 | Stock-host recovery is truthfully unavailable. Adapted-host action requires host-proven terminal budget exhaustion, exact failed request resume, no synthetic messages/completed-tool replay, native current admission, stale/busy/duplicate fencing, finite re-exhaustion and restart behavior evidence. |
| INSTALL-1 | Only after isolated and remote gates, explicit user-authorized local install uses discovered current profile, restricted backup, native manager and rollback instructions; report installed vs pending restart vs observed active separately. |

For 0.4.0 additionally execute RC-1 through RC-6 from the [exact rc.1 compatibility contract](DSH_RC1_040.md), retaining every earlier baseline/REASON/PAR/CLI gate.

For 0.3.1 additionally execute CLI-1 through CLI-7 from the [standalone migration entry contract](MIGRATION_CLI_031.md). Test the packed absent-peer/plain-Node seam before provisioning host links, and retain all existing gates.

For 0.3.0 additionally execute PAR-G1/G2, PAR-M1, PAR-U1, PAR-P1 and PAR-R1 from the [fixed legacy parity contract](LEGACY_PARITY_030.md). Evidence must distinguish inherited activation-overlap limitations from replacement/owner safety failures; the latter block publication.

Preserve every baseline row for 0.2.0 and additionally satisfy REASON-1 through REASON-7 from the [fixed request reasoning contract](COMPACTION_REASONING.md). Exceptional fail-closed scenarios must remain explicit, not partial success. Record exact commands/results and limitations in the release validation report before publication.

| ID | Criterion |
| --- | --- |
| DOC-1 | Specification committed before implementation; source provenance and notices recorded. |
| MOD-1 | Compact-context tools/policy/retention/PTC regression tests preserved; canonical tools unchanged. |
| MOD-2 | Stream and empty-response classification preserved, cancellation/unload safe, no extra retry loop. |
| MOD-3 | Browser chime completion/blocked/question/error, rest/DND, debounce, no child/ordinary fork misclassification and unload/audio cleanup verified. |
| MOD-4 | Gate jobs/live descendants, owned hold/release, external disarm/goal phase/unload invariants verified. |
| LIFE-1 | Module toggles register/dispose effects; unavailable dependencies isolate affected module; explicit status. |
| MIG-1 | Fresh install, partial legacy install, all four, disabled old modules, overrides/defaults, false/0/empty arrays, custom ids. |
| MIG-2 | Exact target precedence; idempotency after restart; absent capabilities off in migration mode; no secret/transient import. |
| MIG-3 | Backups+journal+profile lock; injected failure before/after each mutating stage; interrupted recovery and concurrent edit protection. |
| MIG-4 | Native persistent legacy bundle/manual-row disable, actual host and browser handover, restart-required accurately reported. |
| MIG-5 | Read-only/malformed/dynamic/multi-instance/unknown version/experimental startup cases fail closed without breaking old owner. |
| MIG-6 | Inspect/dry-run/retry/selective rollback exposed and tested, no unrelated later edits overwritten. |
| DIST-1 | Five real installable tarballs, selected feature-only payloads, one source, same version, correct exports/bundle/client metadata. |
| DIST-2 | Split peers coexist; combined/split duplicate modules never activate twice; safe diagnostic/handover on conflict. |
| UI-1 | Combined single card/sectioned settings, every setting editable with correct units, module status and migration report accessible. |
| HOST-1 | Baseline native host composition and lifecycle run in disposable HOME/profile/process; packed artifacts consumed rather than live sources alone. |
| CLIENT-1 | Actual emitted client loads in isolated browser/harness; settings persistence/toggles and no duplicate chime handover are exercised. |
| SAFE-1 | Original source repos remain unchanged; active profile hashes unchanged; no local production installation or live GUI mutation. |
| REASON-1 | Breaking canonical module rename has no alias/import translation; host/client/ownership/CLI/build/packed exports agree. |
| REASON-2 | Default-off/explicit empty arrays, shared strict target validation, exact outgoing-route priority, fixed/inherit and latest full durable header semantics; no legacy-default feature enablement. |
| REASON-3 | Actual native pressure, original manual compact, agent tool/public range, overflow and model-switch summaries reach the policy; non-tool paths work with compactTool=false. Real events and surface replacement corroborate request controls and call counts. |
| REASON-4 | Ordinary/LOOP calls untouched; detached summary envelope preserves nested/cancellation identities and call-site receiver; unsupported efforts rejected natively with zero provider dispatch/no broader fallback or extra retry. |
| REASON-5 | Existing/new/isolated/replaced native runtimes and exact sessions; toggles, in-flight capture, HMR/unload/descriptor ownership; unsupported version/shape reports unavailable and preserves native compaction, never tool-only active. |
| REASON-6 | Independent structured policy editor, native effort choices/opaque ids, validation, add/remove/empty/save/discard/reset, revision conflicts and independently reported live capability status. |
| REASON-7 | Combined and compact-context split packed exports execute the request policy against native offline adapters; emitted and actual packed web settings persist; all five clean-consumer artifacts are revalidated. |
| PUB-1 | Public GitHub repository, clean committed main, complete local isolated acceptance (no GitHub Actions, per direct user override in AMENDMENTS), matching annotated tag, release assets and SHA256SUMS verified remotely. |
