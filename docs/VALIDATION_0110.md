# Extras 0.11.0 — retry context refresh

The release uses official DSH 0.3.0-rc.4, Cordis 4.2.1, Node 24.22.3 and the pinned 389-package native dependency graph. The upstream/source audit and native driver provenance from [0.10.3](VALIDATION_0103.md) are unchanged. This release changes neither upstream DSH nor the vendored Goal driver.

## Isolation and evidence

Source, upgrade, and browser verification used disposable HOME, DSH_HOME, profiles, cache and browser state. Native Web bound ephemeral loopback ports. The wire tests use the published Responses adapter with an offline synthetic SSE provider: they make no billable model calls. No production profile or running Web instance is used for tests. Linux and Chromium only.

- The source suite passed **1,000** tests. Two additional offline native cases verify that an auxiliary request sharing the loop signal cannot replace its provenance and that bounded-normal refresh never affects `always`.
- Enabled `EMPTY_RESPONSE` coverage observes all five native retries after a tool result, the unchanged input prefix, five timestamps, preserved history and native clearing. Tool execution remains once. The enabled Goal exhaustion fixture still records an error and disarms the same durable active revision.
- Native tests cover live route admission, mixed failures, equal milliseconds, dual-list overlap, duplicate/missing event pairs, exact upstream mapping, generic codes with or without a proven transient HTTP status, cancellation, suppression, manual Continue, concurrent sessions, and scope unload.
- On both final packed combined and Retry-only archives, real Web ConfigForm tests verify defaults, exact edits, validation, native revision conflicts, empty lists, reset to inherited, persistence across page reload, and preservation of other fields. Across the packed suite all **106** checks passed: 99 passed on the code-identical candidate; only the seven stale README release labels failed. The final archives differ in README only, and all 15 package/type checks and both Retry Web tests passed again on those final archives.
- The native CLI installed published 0.10.3 and upgraded in place to final 0.11.0 on the same isolated rc.4 profile. The old explicit settings and profile patch bytes survived, and the native schema projects the option off with `EMPTY_RESPONSE` / `[]` defaults.

## Reproduction

```sh
npm run host:check && npm run typecheck
npm run build && npm run pack
npm test
DSH_EXTRAS_ARTIFACT_DIR="$FROZEN" npm run test:artifacts
node test/release/upgrade-0110.mjs "$PWD" "$VERIFIED_0103" "$FROZEN/dsh-extras-0.11.0.tgz"
(cd "$FROZEN" && sha256sum -c SHA256SUMS)
```

Two isolated builds reproduced all seven final archives and the checksum manifest byte for byte. Combined SHA-256 `76d6cc2ee0c0e240dc7e5c6215bdc7229d321df6405100e9a85fdabc9a39a586`; manifest SHA-256 `9fa0fb17a8e7e6cc84d16d858b763f5a777fe2b2dd15194f7766cb6fd0c05450`.

These are functional acceptance results, not evidence of improved recovery, lower cost or lower latency with a real model provider.
