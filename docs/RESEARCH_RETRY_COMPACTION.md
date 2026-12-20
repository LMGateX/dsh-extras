# EMPTY_RESPONSE 重试时能否压缩上下文？

**可以在同一个活动步骤内压缩，但不能调用手动命令。** 建议在原生退避结束、确认本次重试后调用 `compactRegion`，等它结束再让宿主构造下一次主请求。只摘要本轮之前的安全旧前缀；没有就照常重试，不再追加时间。压缩会持久改变后续模型输入，并可能多花一次或多次模型调用，不能保证解决空响应。

范围：[Extras 0.11.1](../package.json#L1-L4) 与本机 `@deepseek-ai/dsh/package.json:2–4`（0.3.0-rc.4）。下文 `X/…` 指由该 CLI 解析的 `@deepseek-ai/dsh-X` 包，`Cordis` 指 `@deepseek-ai/cordis` 4.2.1。以下是源码研究与建议，不是已实现功能。

## 1. 哪个入口适用

| 入口 | 契约与判断 |
| --- | --- |
| `/compact` → `compactNow` | `runMaintenance` 要求 idle，重试等待仍在运行中的 turn。`busy` 文案也可能指已有压缩事务，不证明发生了并发压缩。不要绕过状态检查，也不要在错误回调里等自己变 idle。`command-compact/src/index.ts:24–31,67–77`；`agent-loop/src/agent.ts:201–210,423–432`；`compaction-basic/src/index.ts:437–488`。 |
| `compactIfNeeded` | `pressure` 低于阈值会跳过；达标可能先裁工具结果后返回 `null`，也可能多轮摘要后仍报错。`context-overflow` 专供已确认溢出，不能用 `EMPTY_RESPONSE` 冒充。首版不主动走这两条，也不禁用原生自动机制。`compaction/src/index.ts:31–32,124–140`；`compaction-basic/src/index.ts:240–283,322–343,372–400`。 |
| `compactRegion` | 公开的显式区间接口。Basic 要求打开的 turn，按同会话持久锁互斥，检查工具配对、初始系统节点、摘要缩小和可见历史整体是否稳定；成功用摘要检查点替换区间，旧事件仍在日志。`compaction/README.md:12,73–80`；`compaction/src/index.ts:168–193`；`compaction-basic/src/index.ts:412–425`、`compaction-basic/src/region.ts:184–250,342–361,416–445,497–515`。 |

## 2. 何时压缩

1. **先让原生决定。** LOOP 记录 `assistant/attempt` 后等待 `agent/request-error`。复用 [Extras 前置监听器](../src/modules/retry/refresh.ts#L68-L132)，只调用一次 `await next()`。`prepend` 是插队而非绝对优先级，后注册的前置监听器仍能短路；YAML 行序不是激活顺序。原生 `normal` 命中并获准时直接退避，不再调用下游；`always` 先问下游，不纳入本方案。`agent/src/runtime-types.ts:375–390`；`agent-loop/src/agent.ts:525–545`；`Cordis/src/events.ts:290–323`；`base/cordis.patch.yml:12–13`；`llm-retry/src/index.ts:191–246`。
2. **退避后、返回前。** `llm/retry` 只是计划，`llm/retry-started` 在等待结束后、返回 `retry` 之前写入，并非请求已发出。仅在原生事件对、策略、失败、活动 Agent/会话、turn/step、序号和返回值都匹配且未取消时，重读设置并等待压缩，再原样返回 action。不在 `session/event` 异步开工，不在 `next()` 前为未获准的请求付费。仅凭 `retry` 不够：图片卸载等恢复也能直接返回它。`llm-retry/src/index.ts:185–188`；`compaction-image-offload/src/index.ts:27–32`；[现有配对契约](RETRY_CONTEXT_REFRESH.md#L69-L76)。
3. **仍是原 step。** 不重跑 `agent/pre-step`，不重新追加已接纳的用户批次。LOOP 刷新运行时上下文，检测到历史替换就标记新请求序列，从会话派生并冻结消息。压缩不会重置原生重试预算。`agent-loop/src/agent.ts:295–306,429–461,541–545,645–673,708–725`；`llm-retry/src/index.ts:123–135`。

## 3. 建议的安全边界

- **互斥设置。** 保留关闭态；启用后选“刷新时间”或“压缩旧历史”。升级时原来关闭的仍关闭，已开启的仍刷新时间。沿用[路由、错误码](RETRY_CONTEXT_REFRESH.md#L26-L35)、[永久错误保护](../src/modules/retry/matcher.ts#L38-L54)及[主请求身份](../src/modules/retry/refresh.ts#L148-L157)，从首次符合条件的 `normal` 重试介入。建议每个活动 step 最多尝试一次压缩，失败也不补时间、不叠加[工具的二次尝试与退避](../src/modules/compact-context/index.ts#L295-L339)。
- **找准引擎。** Web 将计量器留在 Host，压缩后端由预设隔离。按[现有解析](../src/modules/compact-context/scope.ts#L10-L30)从 `agent.ctx` 获取注册表；已绑定预设用 `serviceFor(agent, 'compaction')`，找不到就跳过，不能借用 Host 或别的 Agent；无预设才查当前上下文。建议对 `auto:false`、未知后端或策略不明也跳过。`web-app/cordis.patch.yml:664–678`、`web-app/presets/standard.patch.yml:69–85`；`agent-preset-registry/README.md:58`、`agent-preset-registry/src/index.ts:356–379`；`compaction-basic/README.md:78`。
- **保护整个当前 turn。** 参考 [Basic 策略读取](../src/modules/compact-context/policy.ts#L61-L153)和[保尾算法](../src/modules/compact-context/manual.ts#L55-L88)，不要把 token 保尾误当成保留整轮。用 `agents.turnBoundaryOf(session)` 核对本会话打开的 `turn/start` 和当前 step；排除初始系统节点，按可见顺序在首个本轮或之后写入的节点前截断，与保尾切点取更早者，再向前退到工具配对平衡处。不能按 seq 排序；边界不明、无旧前缀、计量与可见历史不符就跳过。新增读取用投影或 `readEvents`，不用已弃用的 `eventAt`。`agent/src/index.ts:339–346`、`agent/src/types.ts:66–76`；`session/src/session.ts:71–99,109–117`；`compaction/src/index.ts:18,168–179`；`compaction-basic/src/region.ts:118–155`。
- **取消与失败。** 调用前复核身份、设置和信号，传递 turn 与模块生存期合并的取消信号，等待事务结束；不要用超时竞速放任后台写入。普通跳过或摘要失败不吞掉原生决策；取消优先，提交或释放锁异常不得假设已回滚，更不能补写事件、再次压缩或自行重试。`agent-loop/src/agent.ts:530–545`；`compaction/README.md:73–84`；`compaction-basic/src/region.ts:222–252,402–415`。
- **分清费用与所有权。** Basic 走独立 `purpose: compaction` 请求，摘要路由可能不同；原生图片修复可在一次事务内再请求。Retry 独立版应共享选区逻辑，不依赖工具开关，也不成为[共享推理策略](../src/shared-compaction/index.ts#L70-L99)的新执行者。[已有包装](../src/shared-compaction/runtime.ts#L122-L156)只调摘要推理强度，不能代替压缩。评估须分别计主请求、摘要、缓存变化、耗时与耗尽率。`compaction-basic/README.md:72–73`、`compaction-basic/src/summarizer.ts:111–147`；`compaction-image-offload/src/index.ts:33–40`；[现有成本口径](RETRY_CONTEXT_REFRESH.md#L84)。

## 4. 隔离验证（2026-12-20）

在锁定的 DSH 0.3.0-rc.4 / Cordis 4.2.1 / Node 24.22.3 上，用临时 HOME、会话目录与合成 SSE 数据进行探索。复用 [Retry 离线宿主](../test/modules/retry/runtime.ts#L237-L265)和 [Responses 请求体截获方法](../test/modules/retry/empty-response-wire.test.ts#L20-L57)，加载真实原生重试器、token meter、Basic 和 pi-ai，另加临时 `agent/request-error` 监听器。它只验证候选窗口和压缩结果，**不是**最终的设置、完整配对或生命周期实现。关闭 Extras 报时；没有请求线上模型。

13 个临时实验场景通过（含反例）。另跑 `node --test test/integration/scoped-compact-context.test.ts test/integration/native-compaction-reasoning.test.ts`，现有 22 项通过。

| 验证 | 观察 |
| --- | --- |
| 同一失败步骤 | 原生 `compactNow` 返回 `busy`；压力不足时 `pressure` 返回 `null`；显式选区 `compactRegion` 成功。`llm/retry-started` 后完成 `compaction/start → compaction/summary → user/message (replace) → compaction/end`，再构建主请求。 |
| HTTP `input` | 合成旧段消失，原生摘要出现，当前任务及工具结果保留；本步骤未增加报时，计数工具只执行一次。这证明输入变化，不证明真实模型会恢复。 |
| 持续空响应 | `maxRetries: 5` 时失败步骤仍为 1 + 5 次主请求，重试编号 1…5；另有 1 次摘要请求，最终仍为 `EMPTY_RESPONSE`。预算为零时无压缩、无重试。 |
| 摘要空、历史过短、取消 | 空摘要未写检查点，原生继续；历史过短无摘要调用；在摘要请求中用户取消，事务关闭，未发下一次主请求。 |
| `retainTokens: 0` 反例 | 只按原生保尾选区时，重试虽保留工具配对，却已没有本轮用户指令原文。对同样样本加本轮保护后，任务和工具结果均在；只有本轮、没有更早历史时跳过。 |
| 原生隔离预设 | 嵌套隔离引擎、无 Host 引擎，直接走 `compactRegion`，无需启用 Extras 压缩工具。模拟窗口 650,000、输出预留 128,000、Basic 默认策略时，保尾 83,520，压力阈值 456,464。合成输入估算 147,482 时可以提前压缩；只有本轮的样本跳过。这些不是线上会话的实测值。 |

## 5. 实施前建议确定的产品规则

- **一个策略控件**：关闭 / 追加时间 / 压缩旧历史。旧布尔值在没有新策略时继续决定关闭或追加时间；不能升级后静默启用付费压缩。沿用已保存的路由及两份精确名单，默认 `EMPTY_RESPONSE`。组合与 Retry 独立版同源。界面明确展示额外模型请求、历史替换和保留限制。
- **一次的定义**：同一活动 Agent / 会话 / turn / step 在第一次符合条件的有限原生重试时尝试一次，先占用名额再等待；无范围或失败也不循环。时间模式维持每次命中刷新。已介入的步骤不再切换到另一策略叠加，关闭和取消优先；已提交的历史不能靠关闭撤销。
- **不接管原生恢复**：原生自动压力与真正的溢出处理不变。没有合法范围、后端缺失或忙、摘要正常失败时不改原生决策；原生已取消不发后续请求。操作超时应传取消信号并等待原生收尾。持久化、提交、关锁异常与一般摘要失败须分开处理，保留可见故障，禁止自行重入。
- **实现门槛**：共享最小的 Agent 服务解析和只读保尾算法，不让独立 Retry 包装入整个 Compact 工具，参见[分包检查](../test/artifacts/public-types.test.mjs#L47-L51)及[安装检查](../test/artifacts/packages.test.mjs#L65-L68)。正式测试仍需覆盖配置继承、并发修改、重复事件、取消与卸载竞态、归档重放、子代理、部分提交故障和两个实包；此次未执行产品发布验收。
