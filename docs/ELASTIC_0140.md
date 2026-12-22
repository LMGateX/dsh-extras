# 0.14.0 — Adaptive plugin compute

Approved scope: Extras only, no DSH changes. One release on exact 0.3.0-rc.4. Preserve existing [acceptance](ACCEPTANCE.md), [performance](PERFORMANCE_0130.md) and [upgrade](RUNNING_UPGRADE_0121.md) protections with 0.13.0 as previous release. No fixed Worker count.

- E1: One process budget across selected packages. Lazy demand-driven growth and shrink to zero when idle. Observe effective CPU availability, pressure, memory headroom and queued demand; reserve Host capacity. Bound task count and bytes. Serve owners fairly. No live context, raw credentials or ambient host startup arguments in workers.
- E2: Migrate real separable plugin work; small work stays local. Never patch core, move mutable authority, cache authorization or change request contents, retry decisions, compression transaction ownership or goal ordering. After async work revalidate or discard; reject stale effects. Browser work is separate.
- E3: Kill/exit/timeout/disable/reload/overload must settle once, release resources and preserve correctness. Exercise real workers and controlled resource samples. Ship only selected kernels with the same source as local computation, test packed consumers and exact activation.
- E4: Isolated typecheck, source and artifact suites including native Web/Chromium and upgrade, explicit evidence and limits. Publish seven verified GitHub archives and checksums after passing, download and verify then back up and install locally through native management. No host replacement.
