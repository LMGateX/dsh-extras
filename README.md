# DSH Extras

One install, independent enhancements. **一体安装，功能独立开关。**

Workspace-aware model defaults, shared compaction reasoning, native retry management, browser session chimes, goal waiting and host-aligned automatic time-zone reports behind one plugin card. Six genuinely independent single-feature packages are built from the same source, not maintained as forks.

**Native npm baseline (Extras 0.16.3):** Node `^24.22.3 || >=26.13.1`; exact official DSH `0.4.1-alpha.2`, Cordis `4.3.1-alpha.3`. This release uses actual published npm DSH packages. The [official tag](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.1-alpha.2) resolves to `361c7c02f1cdfd9afb63042cbbdf7f909d127754`. The published Goal driver entry has SHA256 `c082abf80611dada42063dc9424f6b0c8a68133a1072cd87a6e00f57ccf10884`. Unknown or changed driver bytes still fail closed. `CONTENT_REFUSED` remains permanent in Extras classification. Extras itself is not published to npm.

Upgrading from DSH 0.3.0-alpha.1? If you enabled the experimental Rewind bundle, follow the [upstream removal guide](https://github.com/deepseek-ai/deepseek-harness/blob/3c8592f5417a5cb74e52832ac656260f3a3b58ee/docs/upgrade-guide/v0.3.0-alpha.1/client-ui-rewind-removed/guide.md). Extras does not remove or rewrite Rewind selections. Upgrading from DSH 0.3.0-rc.2? The [upstream Chat guide](https://github.com/deepseek-ai/deepseek-harness/blob/22a53e17f6b4c38096bfa655da76c46f2f9887b3/docs/upgrade-guide/v0.3.0-rc.2/chat-tools/guide.md) explains the built-in Web-only tool allowlist. In [Agent Mode](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/docs/upgrade-guide/v0.4.1-alpha.1/session-modes/guide.md) (the new Web default), use Extras tools through `run_code`, or select the legacy `standard` preset for direct calls; Extras does not widen the Chat preset or change native Computer Use settings.

## Distributions

**0.16.3:** Only for DSH `0.4.1-alpha.2`. On 0.4.1-alpha.1 keep [Extras 0.16.2](https://github.com/LMGateX/dsh-extras/releases/tag/v0.16.2); on 0.4.0-rc.1 keep [Extras 0.16.1](https://github.com/LMGateX/dsh-extras/releases/tag/v0.16.1); on 0.4.0-alpha.2 keep [Extras 0.16.0](https://github.com/LMGateX/dsh-extras/releases/tag/v0.16.0); on alpha.1 keep [0.15.0](https://github.com/LMGateX/dsh-extras/releases/tag/v0.15.0); on 0.3.0-rc.4 keep [0.14.0](https://github.com/LMGateX/dsh-extras/releases/tag/v0.14.0). Review [summary room for custom routes](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/docs/upgrade-guide/v0.4.0-alpha.1/compaction-pressure-trigger/guide.md) and [Node PTC configuration](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/docs/upgrade-guide/v0.4.0-alpha.2/ptc-remove-execution-mode/guide.md) before upgrading. When coming from 0.3.0-rc.4 also remove native `compactionRetries`. Extras does not rewrite native settings.

**0.16.3 仅适配 DSH 0.4.1-alpha.2。** 仍使用 0.4.1-alpha.1 请保留 [Extras 0.16.2](https://github.com/LMGateX/dsh-extras/releases/tag/v0.16.2)；使用 0.4.0-rc.1 请保留 [Extras 0.16.1](https://github.com/LMGateX/dsh-extras/releases/tag/v0.16.1)；使用 0.4.0-alpha.2 请保留 [Extras 0.16.0](https://github.com/LMGateX/dsh-extras/releases/tag/v0.16.0)。Web 默认改为[智能体模式](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/docs/upgrade-guide/v0.4.1-alpha.1/session-modes/guide.zh.md)，通过 `run_code` 调用插件工具。原生 Basic 压缩在摘要与最近请求的提供方、模型都一致且支持该档位时沿用推理强度。关闭 Extras 推理策略或没有匹配规则时，保留此原生行为。自定义小窗口或小余量的路由请[检查摘要空间](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/docs/upgrade-guide/v0.4.0-alpha.1/compaction-pressure-trigger/guide.zh.md)；使用过非默认 PTC 模式的配置请按[上游说明](https://github.com/deepseek-ai/deepseek-harness/blob/361c7c02f1cdfd9afb63042cbbdf7f909d127754/docs/upgrade-guide/v0.4.0-alpha.2/ptc-remove-execution-mode/guide.zh.md)迁移。

**0.14.0:** Extras can run large plugin-owned computations in a shared, demand-driven Worker pool. CPU availability, competing load and memory headroom limit concurrency. Idle workers retire automatically. No configuration, host patch or separate DSH process is required. This does not move DSH agents, model calls, permissions or scheduling to another thread.

**0.14.0 弹性计算：** 大型手动压缩范围的配对计算、共享策略编码与宿主时区脚本核验按需使用共享 Worker。线程数随任务量、可用 CPU 与内存变化，空闲自动回收。小任务及不满足条件的任务沿用本地路径。不接管 DSH 会话、工具、授权、重试或压缩调度。

| Package | Capabilities |
| --- | --- |
| dsh-extras | All six, independently selectable; model-policy and host-timezone default off |
| dsh-extras-host-timezone | Automatic prompt/schedule-default zones follow the DSH host, without changing native time injection; enable/disable requires full page reload |
| dsh-extras-model-policy | Workspace defaults for root/all descendant model routes and reasoning, plus standalone shared compaction reasoning |
| dsh-extras-compact-context | Native-policy compaction tools, independent request reasoning policy, optional status/guidance/pressure and PTC timeouts |
| dsh-extras-retry | Stream/empty-response classification, native provider retry settings, and optional retry context strategies; official DSH retry owns execution |
| dsh-extras-chime | Completion/blocked/question/error sounds, quiet hours, rest mode, sidebar and banners |
| dsh-extras-goal-wait | Four goal-continuation strategies: activation gate, pinned background-aware replacement, native, or off |

Choose the combined package **or** any subset of distinct splits. Two distributions claiming the same module produce a fail-closed ownership conflict, not duplicate hooks/audio. The intentional shared compaction capability in compact-context and model-policy is different: either split works alone, both may participate, but one deterministic executor runs (compact-context first) and both editors use one persisted policy. Splits do not require the combined package and omit unrelated feature implementation and audio.

## Install

**Upgrading an existing Extras installation from 0.16.2 or earlier?** Finish ongoing work and stop the DSH process using the target profile **before** running the upgrade command. Start DSH normally afterward and refresh the Web page. Refreshing the page alone does not load the installed version. Installing 0.16.3 cannot fix an older process that is still running.

**从 0.16.2 或更早版本升级？** 请等正在执行的任务结束，先停止使用目标配置的 DSH 进程，再安装新版。安装后正常启动 DSH 并刷新网页；仅刷新网页不会加载新版。

The exact official npm DSH `0.4.1-alpha.2` host must already be installed. Do not install an unofficial 0.2.2-rc.1 recovery companion. Choose the intended profile explicitly. The example below is an intentional installation action, never a development/test default; use it only after release verification and a restricted backup of the chosen target:

```sh
dsh plugin --profile web add https://github.com/LMGateX/dsh-extras/releases/download/v0.16.3/dsh-extras-0.16.3.tgz
```

For one capability replace the asset name, e.g. `dsh-extras-retry-0.16.3.tgz`. Verify downloads against release SHA256SUMS. The matching DSH runtime must already exist; packages do not install a second host runtime.

DSH `0.3.0-rc.2` users should retain [Extras 0.10.2](https://github.com/LMGateX/dsh-extras/releases/tag/v0.10.2). DSH `0.3.0-rc.1` users should retain [Extras 0.10.1](https://github.com/LMGateX/dsh-extras/releases/tag/v0.10.1). DSH `0.3.0-alpha.1` users should retain [Extras 0.10.0](https://github.com/LMGateX/dsh-extras/releases/tag/v0.10.0). DSH `0.2.3-alpha.4` users should retain [Extras 0.9.1](https://github.com/LMGateX/dsh-extras/releases/tag/v0.9.1). DSH `0.2.3-alpha.3` users should retain [Extras 0.9.0](https://github.com/LMGateX/dsh-extras/releases/tag/v0.9.0). DSH `0.2.3-alpha.2` users should retain [Extras 0.8.0](https://github.com/LMGateX/dsh-extras/releases/tag/v0.8.0). DSH `0.2.2-rc.4` users should retain [Extras 0.7.1](https://github.com/LMGateX/dsh-extras/releases/tag/v0.7.1). For DSH `0.2.2-rc.3` use [Extras 0.7.0](https://github.com/LMGateX/dsh-extras/releases/tag/v0.7.0).

Open **Plugins → DSH Extras → Configure**. All module settings, including the compaction reasoning editor, follow the native Chinese/English language preference and theme. With no locale service, settings use Chinese, matching the preserved Chime editor. Switching language keeps unsaved drafts; technical configuration keys, native route/model/effort IDs, and raw migration diagnostics are not translated. The combined form opens as a six-module overview: expand a module to edit it or choose **Expand all**. Each split opens its single module directly. Cards use two columns when the settings panel is wide enough, one on narrow panels; expanded editors use the full panel width. Folding hides mounted editors rather than discarding drafts; headers retain enable/runtime/dirty/error summaries. Each module and every original option is independently editable. Status distinguishes active, disabled, missing dependency, migration-pending, conflict and failed. Enable/disable joins feature disposal before reactivation. Policy-only changes use validated live snapshots without remounting in-flight retry classifiers or releasing goal holds.

Fresh installs preserve the original four module defaults; model-policy, host-timezone and new automatic policy effects start off. When any legacy plugin is discovered, absent capabilities begin disabled and can be explicitly enabled later. Explicit Extras values win over imports. Missing optional services affect only the corresponding module. In native web presets, compact-context operations follow the selected agent’s isolated native compaction backend and policy; Extras does not enable a second global engine or rewrite presets. A preset without a backend returns an explicit unavailable result for that agent.

**Installed is not running.** Extras settings distinguish a staged, verified newer version that needs a restart from the version actually providing the active features. An already admitted feature may continue using its accepted runtime policy while the upgrade is pending; a pending upgrade does not start a new owner or keep a disabled feature running. See the [running-version upgrade contract](docs/RUNNING_UPGRADE_0121.md).

## Automatic legacy migration / 自动迁移

First active load inspects **only the owning profile**, validates effective configuration, records protected backups/journal and persistently disables old bundle/row owners after preparation. Old packages and configuration are retained. No postinstall effects, profile sweep, forced restart or uninstall.

Known predecessors: dsh-tool-compact-context, dsh-stream-retry, dsh-session-chime and the ordinary dsh-goal-wait-gate row at audited versions **0.3.0 and 0.4.23**. Version 0.3.0 imports the activation strategy; 0.4.23 preserves its selected strategy. Unknown versions, dynamic expressions, ambiguous instances, conflicting or unverifiable overlays, read-only profiles and experimental **startup** lifetime owners fail closed: old ownership remains, the affected new module is gated, and the report explains the problem. The ordinary 0.4.23 replacement strategy is not the unsupported experimental startup entrypoint.

**Saved is not active.** If native reconciliation cannot safely finish, restart DSH yourself after finishing ongoing work. Migrating legacy chime requires a fresh host process and **full page reload** because old timers and in-flight decode cannot be reliably cancelled. Extras checks fresh host-index evidence, not browser wall-clock time; it stays silent when proof/status is unavailable.

Read the migration report in Extras settings. Profile `.dsh-extras/` holds permission-restricted journal/backups; these can contain original feature text, so do not publish them. Repeated starts do not reimport over later Extras edits.

### Inspection and selective recovery

Every distribution exports `./migration` and the `dsh-extras-migrate` CLI. In 0.3.1, independent CLI help and offline API startup no longer require profile-hoisted Cordis or native loader hooks. Do not install another Cordis copy to make the CLI start. Actual migration still uses matching native helpers from the explicit host installation anchor: an absolute file inside the DSH application, normally its package manifest, not the profile manifest or a directory. Explicit profile/home/install anchor are mandatory for migration operations; nothing scans all profiles:

```sh
dsh-extras-migrate inspect --profile-dir /absolute/profile --dsh-home /absolute/dsh-home --install-anchor /absolute/dsh-install/package.json
dsh-extras-migrate dry-run --profile-dir /absolute/profile --dsh-home /absolute/dsh-home --install-anchor /absolute/dsh-install/package.json
dsh-extras-migrate retry --profile-dir /absolute/profile --dsh-home /absolute/dsh-home --install-anchor /absolute/dsh-install/package.json
dsh-extras-migrate rollback --operation OPERATION_UUID --modules retry,chime --profile-dir /absolute/profile --dsh-home /absolute/dsh-home --install-anchor /absolute/dsh-install/package.json
```

For splits add `--distribution dsh-extras-retry` (or the selected split). For launcher overlays passed to DSH as `--patch PATH`, repeat `--overlay PATH` with the same list, order, and relative-path base on every standalone command, including rollback. The CLI does not inspect launcher arguments of a live process; omit the flag only for an invocation without overlays. If launcher inputs cannot be established, use runtime migration. See the [overlay safety rules](<docs/MIGRATION.md#alpha2-launcher-overlays>). Rollback restores only migration-owned values that still match its writes and refuses conflicting later edits. Handover back is staged: first gate Extras, stop the currently recorded owning host processes when instructed, then repeat explicit rollback to restore old selection. Every enabled target host registers before activation; restoration waits for its actual process to stop, not merely the process that originally migrated. An offline CLI-created migration with no later runtime owner can also complete recovery after that CLI exits. New overlapping owners or ambiguous edits refuse restoration. Simply disabling Extras never silently re-enables legacy plugins. The CLI binary lives in the selected profile’s `node_modules/.bin`; invoke its absolute path if it is not on your PATH.

## Configuration shape

The canonical module id is `compact-context`. The development-only `context` id is removed without aliases, journal translation or automatic configuration rewrites; use the new key explicitly. Native `compact_context` / `context_status` tools and the predecessor `dsh-tool-compact-context` identity are unchanged.

```yaml
modules:
  host-timezone:
    enabled: false
  model-policy:
    enabled: false
    root: null
    descendants: null
    workspaceOverrides: []
    compactionReasoning:
      enabled: false # local participation; shared rules are edited in the canonical editor
  compact-context:
    enabled: true
    compactTool: true
    statusTool: false
    compactionReasoning:
      enabled: false
      rules:
        - scope: all
          mode: inherit
  retry:
    enabled: true
    errorCodes: [upstream_stream_read_error, stream_timeout, stream error]
    providers: []
    retryEmptyResponse: true
  chime:
    enabled: true
    restMode: false
  goalWait:
    enabled: true
    strategy: activation
    waitForJobs: true
    waitForSubagents: true
    stopOnCyberPolicy: false
    maxHoldMs: 0
migration:
  auto: true
```

Splits use this same envelope but expose only their module. `maxHoldMs: 0` means no forced expiry. Compact-context status/guidance/pressure extras remain opt-in. Native retention, provider routing and retry budgets stay native. Goal waiting changes process-local activation only; the separately enabled cyber-policy safety stop can block a durable goal.

## Grouped editing / 分组编辑

Open **Plugins → dsh-extras → Configure**. The overview shows the saved preference separately from live status. Open a module for its primary controls, or use **Expand all** to expose secondary sections and diagnostics. Standalone packages open fully expanded. Collapsing a section never saves or discards a draft.

进入 **插件 → dsh-extras → 配置**。总览并列显示保存的开关和实际运行状态。展开模块先看常用设置；进阶项和驱动诊断可单独展开，也可点「全部展开」。独立分包默认全部展开。折叠不会提交或丢弃草稿。

Retry codes, provider routes and empty-response classification share one staged draft. Compact-context retry count/delay and PTC default/per-model timeouts share another; Goal-wait strategy and waiting policy are saved together. **Save** submits each group in one native revision-fenced mutation; **Discard** drops local edits. **Reset to inherited** stages removal of explicit fields and takes effect only after Save, including boolean fields. A concurrent configuration change retains your draft but blocks overwriting the newer revision. Language changes do not discard drafts. Native module form edits follow DSH layer ownership: if an existing shared home override owns the configuration, an edit can affect other profiles using it. Extras-managed provider retry edits refuse shared owners; migration remains profile-scoped.

重试、压缩超时和 Goal-wait 策略采用分组草稿：保存时整组原子提交；放弃只清除本地修改；“恢复继承值”先暂存字段移除，再点保存，不会把当前默认值写成永久覆盖。界面的超时单位为秒，存储仍为毫秒，显式 0 与空列表/映射保留原有含义。水位阈值 notifyAtRatio / pressureStep 也可直接编辑，下一次相应提示/状态读取使用新值。请求推理策略仍有独立编辑器，不会因启用工具而自动启用。

## Workspace model defaults / 工作区模型默认策略

Enable Model policy explicitly, then switch between profile defaults and any workspace discovered from the native workspace registry. Each workspace without an override inherits the profile default, and the editor shows both the source and the effective value for each role. Root and all descendant provider/model/effort choices are configured separately; a saved or orphaned opaque workspace ID remains reachable when discovery is unavailable. Workspace overrides omit a role to inherit the profile default; explicit null retains native selection. Provider/model/effort IDs are exact, not display labels or a universal low/medium/high scale. Working-directory or worktree changes do not change delegation workspace policy. Explicit root membership wins. Before native attachment only a unique main-directory match on the creation header can supply a workspace; a shared directory alone cannot select an override.

This is **default selection, not forced every-step routing**. New spawn/fork agents receive the role default, replacing inherited fork seed selection where needed; explicit accepted policy changes can update already-live agents for future safe steps. Subsequent native human/tool choices remain possible. Cold resume conservatively preserves an existing durable session choice. Disabling stops future policy selection and does not silently restore a previous choice or erase the durable choice already selected. Unknown workspace/backend is reported, never guessed from a mutable cwd.

## Native retry management / 原生重试设置

The retry module keeps its stream-error classifier and adds a separate provider-owned policy editor. Choose the actual provider target: these settings affect that registered provider, not just the current chat or workspace. Native normal mode defaults to **five additional retries** (up to six total requests), not five total attempts. Always mode is unbounded and can retry permanent authentication/configuration failures; the UI requires explicit risk acknowledgement. It does not mean transient-only recovery.

Backoff uses native initial/max delays and jitter with multiplier 2. Fixed delay maps initial=max and jitter=0. Native cancellation, Retry-After handling and durable retry events remain authoritative. The DeepSeek Messages adapter sends `INVALID_TOOL_ARGUMENTS` through native request retry; Extras preserves that code and does not overwrite an explicit provider list. Leaf settings mutations retain secrets, unknown fields, sibling providers and existing retryable-code lists; revisions prevent overwriting concurrent edits. The compact tool extra retry setting is independent and is not silently made unlimited.

### Retry context strategy / 重试上下文策略

In **Retry**, choose **Off**, **Append current time**, or **Compact older history**. Without an explicit strategy, `refreshMode` inherits `refreshTimeOnRetry`: an existing `true` still appends a Harness-reported UTC timestamp; otherwise it stays off. Updates do not rewrite existing settings or enable compaction. Reset removes the strategy and trigger-list overrides and restores inheritance. Both strategies use exact DSH codes (default `EMPTY_RESPONSE`) or upstream identifiers that the existing classifier has actually mapped, only on eligible native normal retries. The timestamp can enter session history.

Compaction asks the current agent’s native Basic engine to summarize older history at most once per step, protecting the entire current user/tool turn and any tail requested with native `retainTail: true`. If it cannot prove a safe range, it skips without falling back to the clock. The native primary retry budget stays unchanged. A summary can add model cost and reduce prefix-cache reuse; no improvement in recovery rates is claimed.

**重试上下文策略**可选“关闭”“追加当前时间”或“压缩较早历史”。未显式选择时沿用 `refreshTimeOnRetry`：原先开启则继续追加时间，否则关闭；升级不会自动开启压缩。压缩每步至多尝试一次，完整保留当前轮及原生保留的尾部，没有安全范围就跳过。两种策略只作用于符合条件的原生有限重试，不改变主请求重试预算；摘要可能产生额外开销并降低前缀缓存复用。见[功能契约](docs/RETRY_COMPACTION_0120.md)。

### Exact-request recovery boundary / 精确请求恢复边界

The recovery card appears only when the complete native turn outline proves the latest turn ended in a model-request failure; ordinary, running, cancelled, historical, tool-preparation and unknown-origin turns stay silent. It has its own heading, textual state, explanation and separated actions in light/dark and narrow layouts. Stock DSH 0.4.1-alpha.2 provides its own **Continue generating** action for native eligible transient failures. That action admits a normal follow-up with empty content and a durable retry user-message; it is not an immutable failed-request checkpoint. Extras neither intercepts it nor maps it to the optional exact-recovery protocol, and does not add an unavailable recovery card when that optional protocol is absent. Explicit incompatible-protocol diagnostics remain visible. 0.2.2-rc.1-only unofficial companion assets must not be installed or relabeled for 0.4.1-alpha.2. The independently approved [native recovery extension](docs/NATIVE_RECOVERY_050.md) must prove a genuinely terminated budget-exhausted checkpoint, native admission and exactly-once recovery before an adapted host can expose the button. It must not send hidden continue/empty messages or replay completed tools. An unofficial companion patch is not an official DSH release; availability and production activation require separate verified evidence.

## Goal continuation strategies / Goal 续跑策略

Durable goal phase (active/paused/complete/blocked), process-local armed/disarmed activation, gate-owned holds and native progressing-tree joins are different concepts. **On DSH 0.4.1-alpha.2:** native already joins progressing managed work for a tree root (not arbitrary child descendants) and excludes idle/parked resident inboxes. It does not wait for generic owned Jobs. Choose `native` if native coordination is all you need; keep Extras waiting for configured generic Jobs or the deliberately stronger legacy activation hold. No existing strategy is changed automatically. Waiting must not masquerade as changing durable goal phase.

The optional, experimental [DSH Session Auto Resume](https://github.com/deepseek-ai/deepseek-harness/blob/22a53e17f6b4c38096bfa655da76c46f2f9887b3/packages/experimental/session-auto-resume/README.md) starts a new logged follow-up for interrupted ordinary sessions after Host restart; it does not replace live Goal wait, retry a failed turn, or take the Goal driver slot. Use it if you need restart recovery, and choose Goal Wait separately. Extras does not enable or manage that bundle.

The separately opt-in `stopOnCyberPolicy` blocks the active root goal after a terminal model failure with code `PI_AI_ERROR` or `CONTENT_REFUSED` and a `cyber_policy:` message prefix. It requires verified host and root identity; errors before host verification completes, other errors, child agents and unidentified provider errors are not covered. The blocked reason contains no provider message. Review the refusal and address its cause before explicitly resuming; the switch does not retry or change the request. It is off by default and only active while Goal-wait is enabled.

可单独开启 `stopOnCyberPolicy`：根代理的模型请求最终以特定 `cyber_policy:` 错误结束时，持久阻塞当前目标，防止自动续跑。此功能默认关闭，仅在 Goal-wait 启用且能验证宿主和根代理身份时生效；宿主验证完成前的错误、子代理错误或无法识别的错误不在保障范围内。请先处理拒绝原因，再由用户主动恢复目标。

| Strategy | Actual behavior |
| --- | --- |
| activation (default) | Keep the official stock driver; the conventional gate disarms while configured jobs or registered descendants remain and releases its owned hold afterward. This deliberately retains the older all-live-descendant policy. |
| replacement | Temporarily suspend the verified stock driver and run the exact-artifact-pinned native-derived driver. Job eligibility waits without disarming; the audited native `waitForTreeWork` join handles progressing work for managed tree roots without imposing a second hold on idle/parked resident children; ordinary tree members keep native non-joining semantics. |
| native | Keep/restore the official driver with no Extras wait gate. |
| off | Suppress automatic goal continuation while the module is enabled. This is **not** equivalent to disabling the module. |

Disabling the module or Extras removes its gate/port effects and releases temporary stock-driver suppression. It does not rewrite the official row to permanently disabled and does not re-enable legacy plugins. A native row explicitly disabled or removed by the user is not forcibly restored. Ownership switches join the previous driver teardown before starting another; busy/failed/unknown transitions are reported rather than silently mounting a second continuation driver. Saved **Requested** strategy and live **Mounted** behavior/fallback are displayed separately; a mounted feature shell alone is not proof its continuation driver is active.

**Known activation limitation:** the native boolean seam cannot identify an overlapping, repeated external disarm during an already-owned gate hold. Such a same-value call can be indistinguishable from the gate hold, so activation cannot offer an unconditional external-overlap ownership guarantee. Replacement waiting avoids this gate disarm/resume pattern. Ordinary external disarm before acquisition and paused/completed/blocked goals remain protected. Driver switching uses a temporary descriptor-owned, exact-artifact lifecycle observer; unknown/changed call-frame shapes never grant permission to resume. This is a narrow compatibility adapter, not an official native authority token.

**激活门控的已知限制：** 门控已持有 disarmed 状态时，外部再次写入同一个 disarm 可能没有事件或修订变化，因此无法给出绝对的重叠撤权归属保证。replacement 等待不靠临时 disarm/resume，且在当前宿主上沿用原生“正在推进的子任务”汇合语义，不会因仅常驻、闲置或已停放的子 agent 再额外卡住父级。off 会关闭自动续跑；关闭模块则释放 Extras 的临时驱动接管，二者不可混同。

## Public imports / 公共导入

The supported package entries are the Cordis root (name/inject/Config/apply), the native browser-loading side-effect entry **./client**, and the public **./migration** API. The client script is loaded by DSH’s module loader; it is not a standalone React application or an exported server apply function. Declarations describe these actual entries and only the selected distribution’s configuration. Predecessor resolveConfig/client-types/locale subpaths are **not** drop-in compatibility aliases under the new package identities.

## Compaction request reasoning / 压缩请求推理强度

In **Compact-context** settings, agent-facing tools and the request reasoning policy have separate controls. The policy is **off by default**, including legacy imports. Enabling it does not require `compactTool`; keeping `compactTool: false` still allows the policy to cover native pressure, `/compact`, overflow and model-switch summaries. Agent tool/range summaries use the same request boundary. Pruner-only/no-op operations have no LLM request to modify. Disabling compact-context withdraws its tools and its compaction-policy participation; model-policy can continue providing the shared capability if enabled. Both local participants off removes the shared modifier. The shared policy master switch can disable effects without uninstalling either module.

In DSH `0.4.1-alpha.2`, Basic reuses the latest routed effort for the same provider and model if the model supports it. Disabling Extras reasoning or matching no rule leaves that native behavior intact. An explicit Extras `inherit` rule also applies across routes.

Rules match the **actual outgoing summary provider/model**, not the conversation model. The fixed priority is `provider-model > provider > all`; duplicate targets are invalid. `inherit` reads the exact request session latest durable reasoning effort; a missing value leaves the original request/default untouched and does not try a broader rule. `fixed` supplies an exact adapter-owned effort id and may replace an existing effort. An explicit `rules: []` matches nothing. Identifiers are case-sensitive; no wildcard, alias, effort remapping or silent fallback. `off` is not a universal disable-thinking switch. Native exact-model validation rejects unsupported efforts without an extra retry.

Both Compact-context and Model policy editors switch between global defaults and every discovered native workspace, show inherited versus customized state and display the effective inherited value. A workspace without an override inherits the latest accepted global policy; `false` and empty rules remain explicit Shared compaction values. Both editors use one profile-scoped native-storage policy/revision authority with optional exact-workspace overrides; they do not synchronize two independent rule lists. The original module compactionReasoning rules are retained as a recoverable legacy seed, not a second live settings authority after canonical initialization. Local participation and the shared policy master switch are separate. Existing accepted canonical rules win over later local seed values; conflicting initial seeds report a diagnostic. Switching executor does not change policy. The editor uses advertised effort choices for an exact model when available, with explicit native-id entry when discovery is unavailable. Save/discard/reset and revision conflicts follow native configuration forms. Runtime policy availability is reported independently from tool availability: saved or enabled does not mean active.

**Experimental compatibility boundary:** clone-first wrapping of the native public LLM stream, audited for this release against exact DSH LLM `0.4.1-alpha.2` / Cordis `4.3.1-alpha.3`; not an official request-transform hook. Unsupported versions/runtime shapes withdraw this policy and preserve original compaction. Audited native provision, isolation, replacement and HMR are included; arbitrary third-party engines or silent service replacement/cached-method paths bypassing native stream access are not a compatibility guarantee. Ordinary conversation/title calls, native retention/routing and cancellation are unchanged. Matching effort can remove one upstream cache-namespace mismatch; it does not guarantee cache hits or lower latency/cost.

See the [fixed contract and synthetic rule examples](<docs/COMPACTION_REASONING.md>) for exact defaults, matching, lifecycle and coverage gates.

## Host-aligned request zones / 请求时区跟随 DSH 本机

Enable **Host time zone** explicitly, then perform a **full page reload**. New automatic prompt reports (ordinary, queue/steer and manual subagent prompts) and new schedule draft defaults use the DSH host process IANA zone, including its existing TZ setting—not the browser zone. Existing task rules and explicitly selected zones retain their native meaning. This is not a fixed-zone selector.

The module uses exact 0.4.1-alpha.2 SHA256-pinned client artifacts served in memory through a distinct resource namespace. Native package files, global Intl/Date/TZ, native time-context injection/refresh/reader, goal/retry/compaction and tool environments are not changed. Unsupported bytes, a script-isolated protection participant, or host-zone acquisition failure report unavailable; owned protected resources never silently fall back to unprotected bytes. Host serving readiness is not proof that an already-open old page has reloaded. A current-page guard verifies the native connection generation, transformed source identity and a fresh owned source proof before sensitive submission. Reconnection, cached raw module re-entry or source loss revokes that page; it refuses sensitive sends until a full reload without rewriting payloads or clearing drafts. A previously protected page retains only this refusal after addon disposal, while fresh disabled pages have no guard. Disabling also requires a full reload to restore native browser defaults; a host-process timezone change similarly requires reloading the page. Raw target-bundle HMR loads are refused until a protected full reload rather than silently reintroducing browser defaults. The addon never restarts the host automatically.

The scope is **new automatic fields**, not whole-request anonymity or history scrubbing. Old session history, user-entered text, explicitly selected task rules and browser-only date/DND displays can still contain local zones. Native injection may reuse its old time context under its existing refresh rules; this module does not force a new clock. See the [privacy scope](<docs/TIMEZONE_POLICY.md>), [implementation/release contract](<docs/HOST_TIMEZONE_070.md>) and [source-path research](<docs/research/TIMEZONE_REQUEST_PATHS_2026-11-16.md>).

## Development

```sh
npm ci --ignore-scripts --engine-strict # exact published native development dependencies; disposable environment only
npm run host:check
npx playwright install chromium
npm run check
npm run pack
npm run test:artifacts
```

Run development commands only in explicit disposable HOME/DSH_HOME/profile/XDG/cache/TMPDIR state. The public lock pins the real native npm development graph; no source checkout, mutating host linker or production installation is needed. Read-only preflight verifies the graph and lock before build/test/typecheck, refusing absent native packages and ancestor/live fallback. A fixture may borrow the whole verified node_modules graph. Both `DSH_RUNTIME_ROOT` and `DSH_TEST_INSTALL_ANCHOR`, when set, must resolve to that same physical native graph; bad or foreign selectors fail closed. See the [0.4.1-alpha.2 validation](docs/VALIDATION_0163.md), [0.4.0-rc.1 validation](docs/VALIDATION_0161.md), [alpha.2 validation](docs/VALIDATION_0160.md), [alpha.1 validation](docs/VALIDATION_0150.md), [previous alpha.4 release contract](<docs/DSH_ALPHA4_091.md>), [rc.4 check contract](<docs/DSH_RC4_071.md>), [0.7.1 publication contract](<docs/DSH_RC4_RELEASE_071.md>), [rc.3 publication addendum](<docs/DSH_RC3_RELEASE_061.md>) (historical), [release specification](<docs/SPEC.md>) and [acceptance matrix](<docs/ACCEPTANCE.md>). The [earlier source-built validation](<docs/VALIDATION_060.md>) remains historical, not npm execution evidence. `DSH_EXTRAS_CHROMIUM` may select an existing Chromium executable for isolated tests. No development command installs or restarts production DSH.

## Safety boundaries

- No automatic restart, hidden legacy reactivation or experimental startup-driver migration.
- Do not delete running journals or copy them into another profile.
- Audio obeys normal browser gesture/autoplay rules; unlock it in settings. Chime is browser-only.
- Native management concurrency is not advertised as universally atomic: conflicts fail boundedly and require inspection/retry.
- Development/tests never target an active local profile. Local installation requires explicit user authorization and follows isolated acceptance, published-artifact verification, restricted backups and native plugin management; saved/installed is not proof of running activation.

MIT. Selected source notices are included in each distribution; chime includes unchanged CC0 sounds and third-party attribution.
