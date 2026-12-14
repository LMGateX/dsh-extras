# Extras 0.10.2 — DSH 0.3.0-rc.2

## Upstream audit

Compared [the official tags](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.3.0-rc.1...dsh-v0.3.0-rc.2) with `git clone --depth 1 -b dsh-v0.3.0-rc.2 https://github.com/deepseek-ai/deepseek-harness.git` and `git fetch --depth 1 origin tag dsh-v0.3.0-rc.1`. Target `3c8592f5417a5cb74e52832ac656260f3a3b58ee`; used the published npm graph, not a source build. Node 24.22.3, npm 11.19.1, Cordis 4.2.0. Host check: 389 packages.

The [rc.1 upgrade guide](https://github.com/deepseek-ai/deepseek-harness/blob/3c8592f5417a5cb74e52832ac656260f3a3b58ee/docs/upgrade-guide/v0.3.0-rc.1/cua-bundle-retired/guide.md) moves Computer use into built-in settings. Native boot owns that migration. The rc.2 directory’s cleanup note concerns old native build outputs, not this npm consumer. Agent Loop accepts but ignores deprecated startup agents; Extras does not set them. Changes to Tools contracts and Session controller projection store are comments. New plugin-manager controls for built-in items do not replace the row/bundle config slots.

SHA-256 checks of the npm Goal driver, Tools, PTC registry, ConfigEditor, Session controller, Schedule and Connection entries matched the [previous audited pins](UPSTREAM_DSH_030A1.md#published-graph-cross-check-read-only). [Goal provenance](../src/modules/goal-wait/driver/provenance.json) records the independent registry archive, tagged and published source comparison, and unchanged lifecycle coordinates. Previous versions remain incompatible even with identical bytes.

## Reproduction and fix

Before the fix, Linux Web reported `cannot verify package identity for profile row: cua-macos` and all modules entered conflict. Web declares both OS providers as optional, but its bundle still binds their names when absent. [Discovery](../src/migration/discovery.ts) now checks installation scope, canonical Web and binding directories, exact version and optional dependency, native resolution agreement, row and parent IDs, exact static platform guard and live activity. It does not evaluate arbitrary patch expressions or modify CUA. Independent review led to explicit installation proof and negative cases for a profile lookalike, wrong pin, modified guard, active entry, runtime disagreement and resolution failure.

## Isolated acceptance

Packaging commit `01cd70aae4517e4e327761a516501640afb557b2`. Disposable HOME, DSH_HOME, profiles, caches, temporary ports and browser state. Linux Chromium via `DSH_EXTRAS_CHROMIUM`, offline fixtures only. No live GUI, real profile, Desktop or native macOS/Windows claim.

```sh
npm ci --ignore-scripts --prefer-offline
npm run host:check && npm run typecheck
npm run build && npm run pack
cp -r artifacts "$FROZEN" && (cd "$FROZEN" && sha256sum -c SHA256SUMS)
node --expose-internals --test --test-concurrency=1 <source group>
DSH_EXTRAS_ARTIFACT_DIR="$FROZEN" node --expose-internals --test --test-concurrency=1 <artifact group>
node test/release/upgrade.mjs "$OLD_GRAPH" "$PWD" "$OLD_COMBINED" "$FROZEN/dsh-extras-0.10.2.tgz"
```

The [published 0.10.1](https://github.com/LMGateX/dsh-extras/releases/tag/v0.10.1) archive matched its release SHA256SUMS and the previous graph came from its own lock. Both native compositions passed, with two incompatible install refusals and two incompatible launch skips. Explicit patch unchanged (`7c3f4f9e34608417197369dbe81a2db6e823f783dd88511df9a117ddd8cbaf7b`). This is an offline upgrade, not hot replacement.

Verification targets: combined SHA-256 `7cbafb82a280474816521e690f5082b161e16da896ce8ae3a56e4cc5fffcdeb2`, checksum manifest `7ef5597d93eca751cb30660f3c45be3bb7000dbeb75162b75c35f6f6db0ae9ca`. Verify all eight downloaded files against the frozen set, plus remote main and the peeled annotated tag.

Final run: 83 source files, **972 passed** (client 180, development/integration 228, migration 224, remaining 340). Ten packed files, **106 passed** (types and packages 15, standalone CLI 20, migration runtime and Goal 49, Chime/Retry/reasoning 6, native profile 8, timezone 8). Zero failures, skips or cancellations. CLI groups used `^standalone packed`, `^standalone public` and `^native pnpm|^packed `. The frozen set passed `sha256sum -c SHA256SUMS`; a separate build and pack matched via `diff -qr`.
