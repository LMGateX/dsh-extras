# 0.12.1 — Preserve an admitted owner during a staged upgrade

Approved 2026-12-20. Scope: Extras only; no DSH changes. A real 0.3.0-rc.4 Web process using Extras 0.11.1 continued to classify empty responses after installing 0.12.0 on disk, but saving an unrelated native setting made Extras recheck the stale resolution and unload Retry. A raw empty `stop` then completed with no reply or retry. A fresh 0.12.0 process did not reproduce it. The previous packed upgrade test started a different process for each version and did not exercise this window.

## Contract

- Installed and running versions are separate. When a newer copy of the same verified Extras distribution is staged in the same profile, report that it requires a restart. Do not apply the candidate schema or start a candidate owner.
- Only an already admitted, continuously mounted feature of this exact running root may keep its accepted runtime policy and effects. Retention is not readiness for a new mount. It ends on explicit disable, rollback, real owner/configuration loss, a competing owner (including combined/split and legacy), or evidence that cannot distinguish those cases from upgrade skew. Never use the exception for a first mount, a disabled/re-enabled feature, or to relax migration/recovery provenance.
- Status must distinguish running effects with a pending upgrade from configured-but-inactive effects, and show the running and installed versions when verified. No package, profile, journal or recovery mutation is authorized by the skew exception. Do not override DSH package resolution, change Retry classification or retry policy, auto-restart, or run a test on the user’s Web profile. Older installed generations cannot acquire the fix from candidate bytes before restart: stop DSH before replacing an affected old release, then start it normally.

The authenticated status read can check the installed version even while the host is idle: native rc.4 does not send a recompose event for a manifest-only replacement with unchanged bundle selection. This read is not a migration or ownership signal. The native managed profile installation is validated; if a custom installation moves the recorded real package directory, the existing saved-journal and recovery identity checks still apply after restart. This patch does not rebind such a journal.

## Acceptance

| ID | Required evidence |
| --- | --- |
| UP-1 | With a packed patched owner in an exact rc.4 process, replace it through native CLI with a newer packed candidate while keeping the selection and process. A native unrelated setting save must leave raw empty `stop` classification and native retries working. Confirm the false-success regression against an unpatched owner. |
| UP-2 | Supported Extras status distinguishes actual active effects plus pending restart and the verified running/installed versions, even before the unrelated config save; a fresh process reports the installed generation active without a pending upgrade. |
| UP-3 | Explicit disable, re-enable during skew, true overlapping ownership, and the existing recovery/disposal gates cannot retain or remount old effects solely from version skew; a pending candidate does not migrate or rewrite ownership. |
| UP-4 | Revalidate applicable migration, Retry, client and packed artifact gates; publish seven synchronized artifacts and verify remote bytes against the checked artifacts. No DSH changes, Actions or npm publication. |
| UP-5 | The user authorizes only the verified release for local installation after isolated and remote checks. Take a restricted profile backup. Use native management; if the old Web process is still running, coordinate a stopped window rather than introducing the known affected state. Report installed and actually loaded separately. |
