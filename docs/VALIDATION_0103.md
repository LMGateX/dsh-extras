# Extras 0.10.3 — DSH 0.3.0-rc.4

## Source and npm audit

Checked out [the exact upstream tag](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4) in a disposable clone (`22a53e17f6b4c38096bfa655da76c46f2f9887b3`), and compared it with rc.2 (`3c8592f5417a5cb74e52832ac656260f3a3b58ee`) and rc.3 (`181d6850adc0aee018af2e4d66def7f42f23e3be`). The execution baseline is the official npm graph, not a build of the source checkout. Node 24.22.3, npm 11.19.1, Cordis 4.2.1, Loader and Include 1.2.1. Preflight verified 389 native packages in one graph.

- The [Chat preset](https://github.com/deepseek-ai/deepseek-harness/blob/22a53e17f6b4c38096bfa655da76c46f2f9887b3/docs/upgrade-guide/v0.3.0-rc.2/chat-tools/guide.md) now limits declarations to native Web search/fetch and omits routine working-directory context. Extras respects native tool selection and does not mount a substitute registry in Chat.
- The [Computer Use](https://github.com/deepseek-ai/deepseek-harness/blob/22a53e17f6b4c38096bfa655da76c46f2f9887b3/docs/upgrade-guide/v0.3.0-rc.2/cua-default-enabled/guide.md) and [its skill](https://github.com/deepseek-ai/deepseek-harness/blob/22a53e17f6b4c38096bfa655da76c46f2f9887b3/docs/upgrade-guide/v0.3.0-rc.2/computer-use-skill/guide.md) have new native macOS/Windows defaults. Extras does not manage those settings; the unchanged Web patch still binds optional OS providers. On Linux, recognition remains conditional on canonical installation scope, exact optional dependency/guard, absence and runtime agreement.
- rc.3→rc.4 also makes Bash tool descriptions optional at dispatch and adjusts the tool card. Extras owns neither seam.

Independently downloaded archives retain audited hashes for Goal, Tools/PTC, ConfigEditor, and the session, schedule and connection client entries. Cordis, Loader and Include entry files are unchanged from the previous stable versions; the official npm dependency declarations now require the newer patch line. [Goal provenance](../src/modules/goal-wait/driver/provenance.json) records the independent registry SRI/archive and the shipped source matches. Shared compaction and retry continue to use native dispatch; this source/entry comparison does not authenticate an npm build commit or prove that the full npm graph is reproducible from the public tag.

## Isolated acceptance

The tests run in a dedicated Extras worktree with disposable HOME, DSH_HOME, profiles, XDG/cache/TMPDIR, browser state and loopback ephemeral ports. They use offline synthetic providers, not production credentials. Linux/Chromium only; no Desktop or native macOS/Windows run is claimed. No test uses the live GUI or installs into the machine’s DSH profile.

Packaging commit `4237f2f46aef7af12adbbcffc85adfbeb032d77b`. The specification amendment was recorded in the worktree before changing the runtime guards; the unpublished candidate was split to record the contract separately before the adaptation in the release history.

```sh
npm ci --ignore-scripts --prefer-offline
npm run host:check && npm run typecheck
npm run build && npm run pack
(cd "$FROZEN" && sha256sum -c SHA256SUMS)
node --expose-internals --test --test-concurrency=1 <source group>
DSH_EXTRAS_ARTIFACT_DIR="$FROZEN" npm run test:artifacts
node test/release/upgrade.mjs "$OLD_GRAPH" "$PWD" "$OLD_COMBINED" "$FROZEN/dsh-extras-0.10.3.tgz"
```

The independently verified [published 0.10.2](https://github.com/LMGateX/dsh-extras/releases/tag/v0.10.2) combined archive was installed in an isolated profile with its own exact rc.2 dependency lock. The stopped-host switch to rc.4 passed two native compositions, two incompatible install refusals, and two incompatible launch skips. The explicit profile patch remained byte-identical (SHA-256 `7c3f4f9e34608417197369dbe81a2db6e823f783dd88511df9a117ddd8cbaf7b`). This is an offline host switch, not a hot replacement.

Source verification: 84 files, **978 passed** (client/feature 323, other integration/migration/module 654, stock Chat/Standard 1); zero failures, cancellations or skips. The Chat regression used real native Agent steps with a synthetic model. Chat did not declare, advertise or execute Extras compaction (`UNKNOWN_TOOL`); Standard declared and executed it. Existing tests cover the native and PTC declaration paths.

Frozen package verification: 10 files, **106 passed**, zero failures, cancellations or skips. Real Linux Web and Chromium 159.0.8154.6 covered combined/split settings persistence, native Chime arrival and host-timezone wire behavior, reload and stale-page rejection. The suite also covered clean consumers, standalone migration, native Goal ownership, retry, compaction reasoning, and peer coexistence. Adjacent rc.3/mixed graph refusal was tested with fixtures; the two-host end-to-end upgrade used rc.2 and rc.4. Independent Standards and Spec review found no production defect; the initial single candidate commit was split as noted above without changing the reviewed code.

The frozen seven tarballs passed `sha256sum -c SHA256SUMS`, and a separate build and pack matched all eight frozen files byte for byte. Combined SHA-256 `7a2f3743d7c5e892cb38012c2e94b26dc122118f64c0a34acfacf68d1631f465`; manifest SHA-256 `8e0fcb398fc940d605c0d9a3a64d8c6da0d97325f3c56bf432015ae62e5e099b`.
