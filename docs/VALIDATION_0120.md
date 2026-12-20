# Extras 0.12.0 — retry context strategies

Implementation candidate: `d410400fd3ea150181fa3406f3914dee84723919`. Host: official DSH `0.3.0-rc.4`, Cordis `4.2.1`, Node `24.22.3`, pinned native graph of 389 packages. The product continues to ship outside npm, with seven synchronized GitHub packages.

## Scope and commands

Used a dedicated integration worktree and disposable HOME, DSH_HOME, profile, XDG paths and ephemeral native Web ports. Browser coverage used Linux Chromium; no real model calls or live-profile testing. The post-release local installation is separate from acceptance.

```sh
npm run typecheck
npm run build && npm run pack
DSH_EXTRAS_CHROMIUM="$CHROMIUM" npm test
DSH_EXTRAS_CHROMIUM="$CHROMIUM" DSH_EXTRAS_ARTIFACT_DIR="$FROZEN" npm run test:artifacts
node test/release/upgrade-0120.mjs "$PWD" "$VERIFIED_0111" "$FROZEN/dsh-extras-0.12.0.tgz"
(cd "$FROZEN" && sha256sum -c SHA256SUMS)
```

- ISO/repro: independent Git-archive checkout with the same locked dependency graph rebuilt and reproduced **all seven** tarballs and `SHA256SUMS` byte for byte. Combined SHA-256 `c35f887625d7ba7722f29ecfcd11fe10ccc8b31e8d357635d85535047f464856`; manifest SHA-256 `ad6ffcd5d00c94b03f2cd910ce235801abe22206e7c548e266a0a055cf33fdbc`.
- UPGRADE: verified official old combined archive `f891acd790d7c934df2774b28309a5e3f3042aac750f0f793faccb5239f5b983`. Same-host native upgrade compared all 46 old and 48 new installed payload files. The profile patch was byte-identical (`65966b34bbbf73409ba578bbaf0fa9ed71533054c5a4371c98b3ad442c81a48f`), unrelated manifest/bundle selection unchanged. Native schema defaults to `inherit`; synthetic native LOOP observed effective time on both releases with the legacy explicit bool, and no summary.
- WIRE: actual DSH LOOP, stock retry, Basic, and the Responses adapter sent synthetic offline request bodies. Coverage includes exhaustion, durable retry-pair verification, protected full current turn, tool execution count, preset-specific positive retention, no eligible range, ineligible policy, failed and cancelled summary, cooperative deadline, editing/unloading while awaiting, partially written transaction or pre-existing lock, and persisted session replay.
- SOURCE: full serial sweep ran **1,021** cases; **1,020** passed on the first run. The sole failure was an existing SettingsForms fixture that compared the effective configuration against a value without the newly defaulted field. After correcting the fixture and adding an explicit rejected `both` write, the affected native settings and Retry suites passed **34/34** on unchanged product code.
- PACKED: all **106/106** tests passed against the frozen final assets. Native Web ConfigForm covered both combined and Retry split: inherited legacy time, explicit compact, invalid/stale writes, reload and Reset, and independence of other retry settings. All splits passed public entrypoint/source-map and installed-artifact gates.
- EXTRA PACKED: installed both **combined and Retry split** independently in actual official Web/Standard with synthetic model input. Both made two main requests and one separate summary after a single `EMPTY_RESPONSE`; the synthetic serialized message length changed from 535,146 to 319,591 characters, the older sentinel disappeared, the checkpoint and current task remained, and no Extras clock was appended. This small offline probe verifies the real preset and generated package resolution; it is not an estimate of provider recovery, billing or latency.
