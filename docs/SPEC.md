# DSH Extras first-release specification

For 0.16.3 apply the [exact DSH 0.4.1-alpha.2 amendment](AMENDMENTS.md), including both migration modes from stopped 0.16.2 and all applicable prior gates.

For Extras 0.16.2 apply the [exact DSH 0.4.1-alpha.1 amendment](AMENDMENTS.md) and retain all applicable earlier gates.

For Extras 0.16.1 apply the [exact DSH 0.4.0-rc.1 amendment](AMENDMENTS.md) before the applicable earlier gates.

For Extras 0.16.0 apply the [exact DSH 0.4.0-alpha.2 and settings contract](AMENDMENTS.md) before earlier, still applicable gates.

For Extras 0.15.0 apply the [exact DSH 0.4.0-alpha.1 amendment](AMENDMENTS.md).

For 0.14.0 apply the [plugin-only elastic compute contract](ELASTIC_0140.md) on stock rc.4.

For Extras 0.13.0 apply the [performance and release contract](PERFORMANCE_0130.md) on the exact rc.4 baseline.

For Extras 0.12.1 apply the [running-version upgrade contract](RUNNING_UPGRADE_0121.md) in addition to all applicable feature and safety gates.

For Extras 0.12.0 apply the [approved retry compaction contract](RETRY_COMPACTION_0120.md), retaining applicable earlier gates.

For Extras 0.11.0 apply the [retry context refresh amendment](AMENDMENTS.md#2026-12-19--extras-0110-retry-context-refresh) and [approved feature contract](RETRY_CONTEXT_REFRESH.md). Retain the exact rc.4 and all applicable earlier gates.

For Extras 0.10.3 apply the [exact DSH 0.3.0-rc.4 amendment](AMENDMENTS.md#2026-12-18--extras-0103-exact-dsh-030-rc4) and retain all applicable earlier gates.

For Extras 0.10.2 apply the [exact DSH 0.3.0-rc.2 amendment](AMENDMENTS.md#2026-12-14--extras-0102-exact-dsh-030-rc2) and retain all applicable earlier gates.

For Extras 0.10.1 apply the [exact DSH 0.3.0-rc.1 amendment](AMENDMENTS.md#2026-12-13--extras-0101-exact-dsh-030-rc1) and retain all applicable earlier gates.

Status: implementation contract fixed before development. Date: 2026-11-05. Target: 0.1.0. Repository: LMGateX/dsh-extras, public. Audited host baseline: DSH 0.2.2-alpha.3; Node >=24.9. Later versions require validation before broad compatibility claims.

For 0.2.0, preserve this baseline and apply the approved [amendments](AMENDMENTS.md) and [compaction reasoning contract](COMPACTION_REASONING.md). The canonical module id is now `compact-context` with no old-id compatibility. The only added summary control is the independently enabled, default-off request reasoning policy; native retention, summary routing, transaction and retry authority remain native. The direct user prohibition of GitHub Actions supersedes the original CI reference below.

For 0.3.0, apply the approved [latest legacy parity contract](LEGACY_PARITY_030.md), including the ordinary Goal-wait four-strategy scope and explicit historical activation-overlap limitation. Its additional PAR-* acceptance rows supplement every baseline gate.

For 0.3.1, additionally apply the [standalone migration entry contract](MIGRATION_CLI_031.md). Independent CLI/API startup must not assume hoisted host peers; all previous migration and owner-safety gates remain mandatory.

For 0.5.0 additionally apply the approved [workspace policy contract](WORKSPACE_POLICY_050.md): five modules/six synchronized distributions, standalone shared compaction capability with single execution ownership, workspace model defaults, collapsible settings and native retry management. The explicit production-install authorization applies only after isolated and published-artifact verification.

For 0.6.0 additionally apply the [exact rc.2 compatibility and Goal necessity contract](DSH_RC2_060.md) and subsequent [published npm revalidation contract](<DSH_RC2_NPM_060.md>). The current direct request forbids local production installation; the prior release’s installation exception does not apply. Six synchronized distributions remain required.

For the unreleased rc.3 compatibility check, apply the [exact rc.3 check contract](<DSH_RC3_061.md>). The initial check excluded publication; the subsequent [explicit publication contract](<DSH_RC3_RELEASE_061.md>) authorizes final0.6.1 push/release only. Production operations remain excluded; historical evidence stays historical.

## Approved host time-zone implementation (0.7.0)

The latest user scope correction fixes the [browser-zone privacy contract](TIMEZONE_POLICY.md): replace browser-origin automatic request time-zone reports with the DSH host zone, without fixed-zone selection, raw-zone diagnostics or native injection/refresh/retry/continuation/compaction changes. The user then explicitly authorizes isolated/subagent development/tests, push, release and verified local installation. The [0.7.0 implementation/release contract](HOST_TIMEZONE_070.md) adds only default-off host-timezone, for six modules/seven synchronized distributions on exact rc.3; all applicable earlier feature/ownership/safety gates remain.

For the unreleased rc.4 compatibility check, apply the [exact rc.4 check contract](<DSH_RC4_071.md>). The check prepares seven synchronized 0.7.1 candidate distributions for exact DSH 0.2.2-rc.4 and treats native CONTENT_REFUSED as permanent. The subsequent [publication contract](<DSH_RC4_RELEASE_071.md>) authorizes final 0.7.1 push/release only. Production operations remain excluded; historical 0.7.0/rc.3 evidence stays historical.

For Extras 0.8.0 apply the [exact alpha.2 compatibility and publication contract](DSH_ALPHA2_080.md). The user authorizes local upstream source checkout, push and GitHub release, not production installation. Historical compatibility evidence remains version-specific.

For Extras 0.8.0, apply the [exact alpha.2 contract](DSH_ALPHA2_080.md). For Extras 0.8.1, apply the [exact alpha.3 compatibility and release contract](DSH_ALPHA3_081.md). The latter authorizes push and GitHub Release only, never a local production installation.

For Extras 0.9.0, retain the exact alpha.3 baseline and the seven current distributions. Apply the [root-goal refusal stop and publication amendments](AMENDMENTS.md): the separately enabled, default-off stop is the only exception to the durable goal phase rule below.

For Extras 0.9.1, apply the [exact alpha.4 compatibility and release contract](DSH_ALPHA4_091.md). The stock experimental startup Session Auto Resume has distinct ownership; keep the current six modules and seven artifacts. Production installation remains excluded.

For Extras 0.10.0, apply the [DSH 0.3.0-alpha.1 and settings release gates](AMENDMENTS.md#2026-12-12--extras-0100-qualify-exact-dsh-030-alpha1-and-improve-settings-layout). Exact-host qualification and a settings presentation change do not authorize changes to existing feature defaults, migration or ownership.

## Required deliverables

1. One combined installable distribution, dsh-extras, one plugin card and unified settings grouped into four independently enabled modules.
2. Four real single-module distributions from the identical feature source: dsh-extras-compact-context, dsh-extras-retry, dsh-extras-chime, dsh-extras-goal-wait. Each installs without requiring the combined package. Every release has five .tgz assets, checksums, source and provenance. No npm publication is required.
3. Preserve compact-context tools/policy/retention/PTC options; stream and empty-response classification using official retry; browser-only chimes including completion, blocked, questions, failures, DND/rest mode, sidebar and banners; conventional activation-based goal wait for jobs and descendants. Keep canonical model tool names unchanged.
4. Automatic first-load migration of any subset of the four legacy plugins in the current profile, including preserved disabled state and explicit values. Disable old owners after safe import; retain old packages/configuration. Provide persistent report, dry-run/inspect and selective recovery. Combined/split conflicts must not run duplicate functionality.
5. Lifecycle correctness: a disabled module has no active feature hooks/tools/audio. Missing optional module dependencies are reported locally rather than taking down unrelated modules. Changes accurately distinguish active from saved/restart-required.
6. Native-host integration and packaged client tests in disposable environments, automated unit/regression/fault tests, independent review, CI, installation and migration docs, license notices.
7. Public GitHub repository, pushed history, annotated release tag, published release with five verified artifacts. Do not install into the developer's live DSH profile.

## Behavior

Fresh combined installations enable the four known modules with their preserved source defaults. Fresh split installations enable only their selected module. In legacy migration mode, absent legacy capabilities begin disabled; explicitly disabled legacy capabilities remain disabled. Existing explicit Extras settings win field by field. Later genuinely new modules begin disabled.

No feature policy rewrite: the host owns compaction retention/model routing and request-retry execution; chime remains browser-only; waiting toggles only owned process-local activation and never changes durable goal phase. Experimental pinned startup-driver replacement is not automatically migrated or selected; preserve its detection and report unsupported ownership instead of replacing it silently.

No dual ownership: one running owner per capability/profile. Installing combined with new splits or legacy packages is supported only through safe handover or conflict reporting. New split distributions do not compete with one another when their module ids differ. Never automatically resume a completed, blocked, paused or externally disarmed goal.

## Scope of automation

Migrate current profile only. Do not touch other profiles, arbitrary files, or package-manager stores; no postinstall side effects. First-load orchestration may defer work until the host is settled. Automatically prepare migration and apply safely where native lifecycle permits; report a required restart/page reload rather than restart a working host or claim early success. Ambiguous instances/dynamic config, higher-priority overlays, read-only profiles, unsupported legacy versions and active experimental startup ownership fail closed per module with precise diagnostics.

## Completion

All mandatory acceptance rows in ACCEPTANCE.md have executable evidence or an explicitly stated environmental limitation that does not erase the criterion. A failing safety gate blocks publication, not merely documentation. Amendments need rationale and test implications in docs/AMENDMENTS.md.
