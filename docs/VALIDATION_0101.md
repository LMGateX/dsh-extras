# DSH Extras 0.10.1 — exact DSH 0.3.0-rc.1

## Source and runtime audit

Compared [the two upstream tags](https://github.com/deepseek-ai/deepseek-harness/compare/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90...bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) using `git clone --depth 1 --branch dsh-v0.3.0-rc.1 https://github.com/deepseek-ai/deepseek-harness.git` and `git fetch --depth 1 origin tag dsh-v0.3.0-alpha.1`. The previous commit was `741a7ae1a55f760398cf93ae3fd9dbd97cb07e90`; the target is `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`. The tests use the official npm packages, not a build of that checkout.

The [one upgrade guide](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/upgrade-guide/v0.3.0-alpha.1/client-ui-rewind-removed/guide.md) removes experimental Rewind. Extras has no Rewind service, remote, patch entry or import. Leave any profile cleanup to its owner. There were no other guides to skip. The upstream bundle catalog reorders CUA and Auto Review, and session panel, subagent UI and hover card changes do not replace the Session status service used by Chime. No changes in the tagged `src` trees for vendor, core, API, boot, Goal, compaction or LLM require a new behavior adapter.

The CLI keeps Node `^24.22.3 || >=26.13.1`, but the published DSH packages now require stable Cordis: the old alpha pins fail npm peer resolution. Resolved with Cordis 4.2.0, Loader and Include 1.2.0, Timer 1.3.0, Schemastery 3.20.0 and Cosmokit 1.10.0, without overriding peers. The native graph check found 390 packages. The Cordis, Loader, Include, Timer and Cosmokit JS and Schemastery ESM entries were byte-identical to the previous lock’s installed copies. The Loader disposal check at lines 1049–1065 is unchanged.

Compared both installed graphs with `cmp` and `sha256sum`: Goal driver, Tools, PTC registry, ConfigEditor, Session controller client, Schedule client and Connection browser entry still match the [previous published hashes](UPSTREAM_DSH_030A1.md#published-graph-cross-check-read-only). The [driver record](../src/modules/goal-wait/driver/provenance.json) includes the independent registry download, archive SHA-256 and matching tagged source hashes. The compiled disarm and mount/unload call sites remain at 94, 357 and 363. Byte equality does not authorize alpha versions or shadow runtimes.

## Isolated verification

Packaging inputs: `e0a22055cabd49e3720ea5ca797c69cb8e8e194c`. Dedicated worktree, Node 24.22.3, npm 11.19.1 and Chrome for Testing 156.0.8078.4. Temporary HOME, DSH_HOME, profiles, XDG storage, npm cache, test directories, ports and browser data; no production profile, live Web GUI, npm publication or GitHub Actions. Real Web tests used offline or metadata-only providers, not live model credentials. No Desktop, SSH or other DSH release is certified.

```sh
npm ci --ignore-scripts --prefer-offline --registry=https://registry.npmjs.org/
npm run host:check
npm run typecheck
npm run build && npm run pack
mkdir "$FROZEN" && cp artifacts/*.tgz artifacts/SHA256SUMS "$FROZEN/"
(cd "$FROZEN" && sha256sum -c SHA256SUMS)
node --expose-internals --test --test-concurrency=1 <source group>
DSH_EXTRAS_ARTIFACT_DIR="$FROZEN" node --expose-internals --test --test-concurrency=1 <artifact group>
node test/release/upgrade.mjs "$OLD_GRAPH" "$PWD" "$OLD_COMBINED" "$FROZEN/dsh-extras-0.10.1.tgz"
```

Set `DSH_EXTRAS_CHROMIUM` to the test executable. Groups partition the ordinary test entry by file, with distinct temporary environments. All 83 source files passed: **966 tests** (87 development preflight, native driver lease and migration owner; 180 client; 109 other integration; 199 other migration; 391 modules and remaining suites). Two independent reviews prompted an exact Include preflight, matching-lock mixed Cordis/Loader/Include negatives, a previous-Cordis compaction rejection and an import sentinel proving Retry rejects a wrong CLI or LLM before module evaluation. The revised groups, typecheck, build and pack passed again. All seven rebuilt archives and their manifest matched the frozen set byte for byte.

All 10 packed test files used that same frozen set: **106 tests**. Neither suite had failures, skips or cancellations.

| Packed gate | Passed |
| --- | ---: |
| Clean consumers, selected contents, driver provenance and public types | 15 |
| Standalone migration CLI, overlays, interruption and recovery | 20 |
| Native Goal strategies, owner proof and migration runtime | 49 |
| Native compaction reasoning, Retry settings and Chime arrival | 6 |
| Native Web combined and split settings, CLI composition and co-presence | 8 |
| Host Timezone wire, reload, cache, restart and refusal | 8 |

The Web profile file ran in three non-overlapping `--test-name-pattern` groups: `^native CLI|^all seven`, `selected module only: (compact-context|model-policy|retry)$` and `selected module only: (chime|goal-wait|host-timezone)$`.

The [previous release](https://github.com/LMGateX/dsh-extras/releases/tag/v0.10.0) combined archive was verified against its published checksums (`a585bd332a0fd362e38a4c7798241da1fccccebb6e207aa5bcc6907b4d961396`). The old graph came from its lock via `npm ci --ignore-scripts`. The upgrade gate passed two native compositions with matching installed bytes, two incompatible replacement refusals and two incompatible launch skips without exemptions. The explicit profile patch remained byte-identical (`7c3f4f9e34608417197369dbe81a2db6e823f783dd88511df9a117ddd8cbaf7b`). This tests an offline upgrade, not hot replacement of a busy host.

Release verification targets: SHA-256 of `SHA256SUMS` is `27a2de176a26210ed70d1308cf91be093d9702357e89ae52247f877c3a176c0d`; combined archive `48bca3bb6a1278074ee2ad9b51b68bb570715d7321df4f469ed9a5289cb1756a`. After publishing the annotated tag, download all eight assets into an empty directory, check `sha256sum -c SHA256SUMS`, compare each file to the frozen copy and verify the peeled tag and remote main commit.
