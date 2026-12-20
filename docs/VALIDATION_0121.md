# Extras 0.12.1 — running-owner continuity

Product candidate `91d6fcbd15c76fa842bfd8ae1c4b5d3f7413a1f1`; native test fixture clarification `76fe25c`. Official DSH `0.3.0-rc.4`, Cordis `4.2.1`, Node `24.22.3`; pinned graph contains 389 packages. All test processes used disposable homes/profiles/storage, ephemeral loopback ports and synthetic provider streams. No live Web or real profile is used as a test target.

## Native release regression

```sh
node test/release/upgrade-running-extras.mjs "$RC4_GRAPH" "$FROZEN/dsh-extras-0.12.1.tgz" "$FROZEN/dsh-extras-retry-0.12.1.tgz" --cold-from "$PUBLISHED_0120"
node test/release/upgrade-running-extras.mjs "$RC4_GRAPH" "$FROZEN/dsh-extras-0.12.1.tgz" "$FROZEN/dsh-extras-retry-0.12.1.tgz" --manual-migration
```

- Both commands passed. The published 0.12.0 archive remains intentionally red in the same surviving-process regression (`--allow-late-status`): after the unrelated native save it records one provider call, `completed`, no reply and no `llm/retry`.
- The exact candidate archives saw two attempts, one durable `EMPTY_RESPONSE` retry, and a visible reply after the same native save. Before the save, the authenticated HTTP status already showed both generations while the migration report had not changed. A new host no longer shows a pending upgrade. The actual published 0.12.0 → packed 0.12.1 stopped upgrade retained the profile patch bytes and the visible reply.
- Explicit disable, re-enable while staged, first enable of an originally disabled feature, and a genuine overlapping split all leave no old Retry hook. Saved-journal coverage verifies an existing verified owner, refusal on stale policy and live overlap, no journal or profile mutations while staged, and unchanged replay/recovery provenance when a custom real path differs.

## Full regression

- `npm run typecheck` passed its exact native-graph qualification and TypeScript check.
- `npm test`: **1,026/1,026** passed, including real Chromium coverage of all seven packed settings forms and the localized pending-upgrade notice. Used a short disposable `TMPDIR` so Chromium’s UNIX socket path fits the host limit. The legacy-adoption fixture explicitly invokes native reconciliation when the filesystem watcher coalesces its notification; the real journal, Loader and post-disposal acknowledgement are still required.

- `DSH_EXTRAS_ARTIFACT_DIR="$FROZEN" npm run test:artifacts`: **106/106** passed on the exact frozen archives, including standalone/combined profiles, native browser settings, and public package consumers.

## Packaging and independent reproduction

The root build was repeated from a clean Git archive using the same verified dependency graph. All seven archives and the checksum manifest reproduced byte for byte. Combined SHA-256: `06d0bce21bbc25415e5532fa545e4bf06d0440f918c3d60fc3d84ac79fa94008`. Retry split SHA-256: `503eb04d84c940d6cb367654f725a3bc5ec34e0f67780981007d1cd4b797a625`.

Ordinary native CLI installs used a stable canonical package directory. The staged-upgrade exception does not rebind a saved migration journal to an alternate canonical package directory. Older processes cannot adopt the patch from disk alone: stop the old host before replacing its archive, then start it normally.
