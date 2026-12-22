# DSH Extras 0.12.1 性能调查：先减少重复工作，再考虑降频

> 这是 0.12.1 的基线调查，正文行号对应[当时的源码快照](https://github.com/LMGateX/dsh-extras/tree/17d118ff7b926e509c9535cc83649d6c7a9e8229)，不是当前版本的性能结论。请参阅 [0.13.0 改动、同机对照与 Chromium 实包复测](VALIDATION_0130.md)。

**建议先做两项改动：减少状态查询的重复读取，清掉 Goal 等待索引的空集合。** 前者在不开设置页时也持续发生，后者随不同父会话的累计数量增长。若问题是大量会话下的交互卡顿，则优先测 Chime 的目录通知频率。不能从这些数据推断模型生成慢、实际掉帧或整机内存泄漏。

范围：2026-12-22 核对远端 `main` = [`17d118f`](https://github.com/LMGateX/dsh-extras/commit/17d118ff7b926e509c9535cc83649d6c7a9e8229)（`v0.12.1`），[六模块、七个分发包](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/scripts/distributions.mjs#L1-L10)，[DSH 0.3.0-rc.4 / Cordis 4.2.1](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/package.json#L8-L33)。以下是当前基线与改进建议，不是已实施的优化或发布验收。默认指[全新安装](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/types.ts#L2-L6)且通过准入；迁移、显式配置、依赖缺失可能改变实际状态。

| 顺序 | 场景 | 证据或风险 | 优化验收目标 |
| --- | --- | --- | --- |
| 1 | 页面常驻，所有分发包 | 合包 60 次同内容响应，360 次 Loader 枚举、60 次客户端发布 | 去掉准入读取中的冗余枚举；同值只发布首份，失败和恢复立即通知 |
| 1 | Goal 默认 `activation`，长期运行的宿主 | 1 万对父子退出后仍有 1 万个空桶；索引预热后仍逐个检查 1,000 个直属子代理 | 空桶归零；存在性判断首个有效子即返回 |
| 2 | Chime 默认开，大目录高频更新 | 1,000 / 10,000 行，单次扫描中位数约 0.24 / 1.97 ms | 分开统计目录与作业通知；不丢任何状态边沿 |
| 2 | Retry 默认开、上下文刷新默认关 | 正常策略重试 5 次，多 10 次精确事件读取，没有多发主请求 | 无需刷新时不回读；需要刷新仍核实完整证据 |
| 3 | 打开完整设置，或显式开启额外能力 | 大策略反复校验；服务查找随注册量增长；时区证明在提交前串行等待 | 按实际使用率决定，不能用过期快照换速度 |

## 证据和测量口径

[可执行实验](https://github.com/LMGateX/dsh-extras/blob/2e88841a6dbeb8d898b6a6a2e507175918fa6b42/docs/research/performance.mjs)使用 Linux x64、AMD EPYC 7D12、Node 24.22.3。串行启动 3 个独立进程；每个计时场景各预热 20 次、记录 101 次，下表每列取三个进程对应分位数的中位数，单位 **µs/次**。仅服务读取按每批 20 次折算，其 p95 是批均值的 p95。计数实验单列，不把调用数当耗时。没有锁定 CPU、隔离 GC 或测真实流量；适合观察数量级和增长趋势，不设固定时间门槛。

| 测量边界 | 规模 | p50 | p95 |
| --- | ---: | ---: | ---: |
| [合包状态处理](https://github.com/LMGateX/dsh-extras/blob/2e88841a6dbeb8d898b6a6a2e507175918fa6b42/docs/research/performance.mjs#L31-L77)，模型策略关闭，保留工作区覆盖 | 0 | 631 | 726 |
| 同上 | 100 | 1,619 | 1,853 |
| [Chime 一批目录更新](https://github.com/LMGateX/dsh-extras/blob/2e88841a6dbeb8d898b6a6a2e507175918fa6b42/docs/research/performance.mjs#L79-L91)，仅一个顶层会话运行 | 100 | 22 | 76 |
| 同上 | 1,000 | 243 | 368 |
| 同上 | 10,000 | 1,966 | 2,270 |
| [共享策略客户端刷新](https://github.com/LMGateX/dsh-extras/blob/2e88841a6dbeb8d898b6a6a2e507175918fa6b42/docs/research/performance.mjs#L146-L162)，每个工作区一条规则 | 0 | 52 | 99 |
| 同上 | 100 | 536 | 636 |
| 同上 | 1,000 | 5,354 | 6,870 |
| [已注入的 `scope.llm` 属性读取](https://github.com/LMGateX/dsh-extras/blob/2e88841a6dbeb8d898b6a6a2e507175918fa6b42/docs/research/performance.mjs#L180-L203)，适配器关 → 开 | 1 个服务槽 | 2.50 → 7.58 | 3.64 → 11.74 |
| 同上 | 101 个槽 | 2.48 → 85.45 | 3.49 → 102.11 |
| 同上 | 501 个槽 | 2.49 → 401.46 | 2.94 → 431.02 |

状态与 Retry 使用真实宿主组件的隔离夹具；浏览器逻辑在 Node 中执行，数据为合成数据，未测 DOM、React 提交、音频设备、网络往返、真实用户会话或外部模型。各行不是同一请求的连续阶段，不能相加。以下明确标出未计时的源码推断。

## 1. 常驻状态查询：每份状态为什么要枚举六遍？

[客户端挂载](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/composition.ts#L27-L32)按页面、按发行包启动一个 [状态循环](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/status.ts#L58-L112)，不依赖设置页是否打开。立即请求，此后上次结束再等 1 秒，2.5 秒超时，不并发堆积。若页面数为 P、每页已挂载的发行包数为 B，低延迟且浏览器未限频时稳态约 `P × B` 次/秒。一个合包不是六个循环；同时使用六个独立包才是六个。关闭某个模块不等于卸载其发行包。

**已测。** [原生 Loader/Connection 夹具](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/test/integration/loader-harness.ts#L27-L55)挂载当前合包源码，走进程内 owner GET，含认证、状态构造和序列化，不含真实 HTTP 和发行包的版本探测。夹具没有补齐所有功能服务，不据此估算完整 Web 延迟。计时后另用模拟定时器推进 60 次成功请求，不是实等一分钟。两种配置下分别只有一种响应内容，但各触发 360 次 `loader.entries()` 和 60 次订阅通知。**通知不等于 React 提交**；[完整设置编辑器](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/settings-core.ts#L406-L439)订阅整份状态，渲染时还会序列化折叠的迁移报告，摘要卡则不挂编辑器。

**原因。** [状态路由](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/runtime.ts#L253-L285)调用 `controller.state()`，其[同步启停检查](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/migration/index.ts#L48-L71)逐模块调用 [runningModuleConfig](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/migration/engine.ts#L163-L178)。即使根已提供 `host.moduleConfig(id)`，也先展开 Loader 条目、查目标、递归展开整份 `effectiveConfig`。随后[根模块视图](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/runtime.ts#L33-L48)再展开该模块数据。状态输出为取 `enabled` 也可能再读两次。若有 M 个模块，一次状态读取仅此链就枚举 M 次；[完整协调](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/runtime.ts#L119-L138)每个模块再取最新状态，走完一轮可达 M² 次（合包 36）。**不是每次 GET 都跑完整协调或磁盘迁移。**

发行包另有[运行身份检查](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/runtime.ts#L72-L88)，需再枚举 Loader；有已核验 owner 时，[版本探测](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/runtime.ts#L239-L252)正常路径还显式执行两次 `realpath` 和一次清单读取，只合并重叠的在途探测。启动、配置变化与迁移的[有限追查](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/migration/index.ts#L102-L136)是另一条路径：自动迁移启动后有非 Chime 模块需重启时，最多再观察 25 次，每轮完成后等 200 ms；不是永久的 5 Hz 轮询。

**建议。** 先在可信根适配器中提供直接的启用标量读取，只有缺失时才走原有 Loader 回退；保留未知值拒绝、同步撤权和每次 `await` 后重新确认。状态输出每模块只求一次值。客户端在旧页判定和错误处理后比较可见状态，同内容保留原快照；不要靠跨请求缓存 `ready` 或全局放慢轮询来省事。若还需降频，先区分纯设置消费者与常驻 Chime、恢复卡，验证[在线升级可见性](RUNNING_UPGRADE_0121.md)及失败立即停铃。

## 2. Goal：存在性判断和索引残留是两个问题

- **查得太多。** [检查点](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/goal-wait/index.ts#L140-L198)包括停止、空闲、目标变化及作业/后代事件。[门控](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/goal-wait/gate.ts#L38-L43)即使没有目标也先查工作；活作业可[提前返回](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/goal-wait/gate.ts#L93-L99)。已建立的[后代索引](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/goal-wait/live-work.ts#L140-L162)避免反复扫全部代理，但为得到一个布尔值仍遍历整棵可达活子树。关闭作业等待以隔离变量，1,000 个同父 idle 子在预热后一次 `turn-stopping` 仍读子会话 ID 1,000 次。[实验](https://github.com/LMGateX/dsh-extras/blob/2e88841a6dbeb8d898b6a6a2e507175918fa6b42/docs/research/performance.mjs#L113-L144)不是在实际创建 1,000 个模型任务。
- **退得不干净。** [删除逻辑](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/goal-wait/descendants.ts#L53-L73)从父集合删去子对象，又删子自身的桶，却不删刚变空的父桶；普通根不符合后代条件，退出时也直接返回。对导出桶函数模拟 10,000 个不同根各建一个子，先退子再退根，期间未重建索引，结果 `live.size=0`、空桶 10,000。保留的是父 ID 和空 Set，不是 10,000 个 Agent；[索引按上下文保存](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/goal-wait/live-work.ts#L23-L47)，重建或上下文回收可终止积累。

**建议。** 精确删除成功且父集合为空才删父键；保留未知删除触发重建。只要遇到首个仍在 live 集合的直子即可返回真，因为现有遍历不会穿过已失效的节点。不能把常驻 idle 子当成已结束，也不能把普通 fork 当子。用[原有生命周期测试](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/test/modules/goal-wait/live.test.ts#L18-L59)加上同父兄弟、深链、未知删除、人为重启与静默释放；目标是上述顺序退出后空桶为零，宽树命中不遍历所有兄弟。此结论不要求改用语义不同的 `replacement`。

## 3. Chime：大目录才值得优先改扫描

[目录订阅](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/chime.ts#L1855-L1860)或[作业行变更](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/chime.ts#L360-L386)会调用 [update](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/chime.ts#L580-L669)。每批建 `seen`，遍历目录及顶层会话对应的作业，再扫 `tracked` 找已删除会话。代价随目录和作业行数增长，**不是每个流式 token 必然扫一遍**。作业纯输出、行引用不变时已有跳过逻辑；[子索引](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/chime.ts#L271-L320)按快照延迟构建。

实验复用行和 ID 列表，仅换快照外壳，不挂作业、不触发结算。若真的达到 10,000 行、每秒 20 批，按本机中位数推算仅该函数约占 `1.966 × 20 ≈ 39 ms/s`；这是容量示例，不是观测到的通知频率。另用[虚拟时钟](https://github.com/LMGateX/dsh-extras/blob/2e88841a6dbeb8d898b6a6a2e507175918fa6b42/docs/research/performance.mjs#L93-L111)让会话从运行转空闲：超过 [10 分钟尾期](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/chime.ts#L48-L49)但没有新通知时仍持 1 个作业订阅，下一批更新后归零。尾期是检查条件，不是定时回收保证；不能直接换算为网络连接数。

**建议。** 先在隔离浏览器记录目录大小、每秒通知数、单批耗时和订阅峰值。若热点是作业通知，只重算变更 owner；首次、移除、重连和身份不明时全量校正。若热点是[结算检查](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/chime.ts#L418-L440)，先排除仍运行、有活作业、非失败且目标仍 active 的情形，再建子索引。若长期无事件却持有大量订阅，可用一个最近到期计时器复查。不可直接合并丢弃中间快照：短暂 busy、blocked、失败以及问题去重均依赖边沿。

## 4. Retry：区分本地取证和模型成本

[默认值与流处理](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/retry/index.ts#L77-L120)保留一个可见性标记，不拼接整段响应。但关闭上下文刷新不等于卸载观察器。[事件处理](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/retry/refresh.ts#L83-L125)会先查 Agent 和会话再筛事件；[普通重试](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/retry/refresh.ts#L131-L165)取得原生 `retry` 决定且证据成对后，先[并行回读两个精确日志位置并深比较](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/retry/refresh.ts#L38-L47)，再判断刷新模式和错误是否匹配。

[原生重试对照](https://github.com/LMGateX/dsh-extras/blob/2e88841a6dbeb8d898b6a6a2e507175918fa6b42/docs/research/performance.mjs#L205)使用内存会话和离线 `TIMEOUT`，原生 `normal`、上限 5、固定退避 1 ms，失败若干次后成功。只改是否挂载 Extras Retry，未启用时间或摘要策略。

| 已开始的原生重试 | 两组主请求数（各） | 仅原生 `readEvents` | 加默认 Retry `readEvents` |
| ---: | ---: | ---: | ---: |
| 0 | 1 | 0 | 0 |
| 1 | 2 | 0 | 2 |
| 5 | 6 | 0 | 10 |

记录到的每个读取区间只覆盖一个事件，不是十次全历史扫描，也不是十次物理读盘。可先按 `step/start`、`step/end`、`turn/end`、`llm/retry`、`llm/retry-started` 过滤，再查 Agent。考虑在**退避结束后**对关闭或明确不匹配的策略提前否决；需要刷新时仍验已提交事件对，异步后再确认准入。不能在开始请求时固定策略，须保留[退避期间切换配置](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/test/modules/retry/refresh-integration.test.ts#L222-L240)、重复事件拒绝、取消与原生预算。

只有明确选择[重试压缩](RETRY_COMPACTION_0120.md)时才有[复制和复验整个表面、保留尾部与工具配对检查](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/shared-compaction/retry-region.ts#L64-L121)及可能的摘要请求。每步至多尝试一次压缩事务，不代表恰好多一次模型调用。应按完整请求链统计主请求、摘要、缓存读写、总费用、恢复/耗尽率和首错至终态耗时，不能从本地计数推断实际节费。

## 5. 完整设置和可选能力

### 共享压缩设置：同版本仍全量处理

[完整推理编辑器](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/reasoning-settings.ts#L139-L148)挂载时获取租约，折叠保留草稿与组件。[同页面共享源](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/shared-compaction.ts#L32-L55)在首个租约开始时读取，完成后等 1.5 秒再读，末个租约退出会取消。不是每个编辑器各开一个循环。每次接收都[遍历校验并克隆](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/shared-compaction.ts#L7-L16)，相同 revision 也通知。1,000 个覆盖的样本仅 67,999 B，刷新 121 次、通知 121 次；计时包含 JSON 解析和一个表单订阅读取，不含 HTTP 或渲染。服务端另有[权限和存储读取](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/shared-compaction/routes.ts#L59-L90)，写入上限 256 KiB。

先比较同源、同内容与同诊断状态，保留原快照，减少重复发布；只去重通知不会消除前面的解析与校验。若需进一步节省，评估经过准入的条件读取。不能只比 revision 而吞掉不可用→可用、导入冲突或 409 更新。保留[提交时的版本检查](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/shared-compaction.ts#L57-L68)和隐藏草稿。

### Compact-context：不是默认每步做全文测量

[压力提示](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/compact-context/index.ts#L539-L552)默认关闭，打开时也明确禁止兜底 `measure`，[读取投影](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/compact-context/pressure.ts#L23-L55)失败就不报数。应把它与显式工具调用、真实摘要分开。

- **显式启用共享推理后**，[适配器](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/shared-compaction/runtime.ts#L171-L208)在成功的 `internal/get(llm)` 里枚举整个服务表，重建集合、核对实例归属并发布状态。实验使用一个真实 LLM runtime 与 0/100/500 个无关服务槽，每组开启后 2,420 次注入属性读取、2,420 次状态回调。计时只测属性，不调用模型，不代表每 token 开销。Cordis 4.2.1 `src/reflect.ts:196–213,280–289` 区分注入属性与直接 `get`；DSH rc.4 `@deepseek-ai/dsh-agent-loop/src/agent.ts:431–433,624–627` 在尝试准备时读取 `loopCtx.llm`。
- **可选 PTC 超时**存在[类似枚举](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/compact-context/ptc-timeout.ts#L104-L121)，但[没有配置就返回](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/compact-context/ptc-timeout.ts#L54-L56)，未对其单独计时。[摘要请求](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/shared-compaction/index.ts#L94-L105)还会[校验并复制整份规则](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/shared-compaction/store.ts#L315-L316)。
- 先尝试在一次同步检查中只取一次服务表引用、同状态不重复通知。只有证明变更事件覆盖所有替换路径后，才让已知实例走局部校验，未知或失权退回全量检查。须保留隔离实例、HMR、外部包装不覆盖、[单执行者与在途策略快照](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/test/shared-compaction/canonical-runtime.test.ts#L47-L77)。

### Model-policy 与 Host-timezone：默认关闭，不归因于日常流式输出

- **模型策略。** [创建、首次启用、相关策略更新](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/model-policy/index.ts#L30-L84)可并发重算多个 Agent，已知且目标未变有短路。每次[解析归属](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/shared-compaction/workspace.ts#L18-L50)沿不可变父链回根，再遍历工作区成员排除歧义。[合成实验](https://github.com/LMGateX/dsh-extras/blob/2e88841a6dbeb8d898b6a6a2e507175918fa6b42/docs/research/performance.mjs#L164-L178)让 20 个同根子解析 100 个工作区，即使首项命中，仍读 `sessionIds` 2,000 次；实际 rc.4 `@deepseek-ai/dsh-workspace/src/entity.ts:110–112` 的 getter 还会过滤成员。可先测同批共享带歧义标记的反向索引；异步等待后仍要核对来源、手选修订及当前请求，不能按当前 cwd 猜测。
- **宿主时区（源码推导，未计时）。** 受保护页初始化及[敏感提交](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/host-timezone.ts#L48-L54)前要[获取新证明](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/host-timezone.ts#L230-L248)，[RPC 等证明后才发出](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/host-timezone.ts#L289-L297)。[成功验证](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/host-timezone/index.ts#L212-L233)显式 `readFile` 为 [5 + 2T 次](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/host-timezone/index.ts#L96-L118)：四份清单、连接产物、每个目标的脚本和清单；一或两个目标即 7 或 9 次，不等于实际磁盘访问。目标源码在[补丁准备](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/src/modules/host-timezone/artifacts.ts#L41-L53)和记录指纹时重复求摘要。可在同次验证复用已验证摘要，分离验证与补丁生成；不能跨提交复用许可、忽略重连或放宽字节校验。先分测 proof 服务端 p95 与额外网络往返。

## 6. 包体积与使用取舍

从本次七个 `.tgz` 中提取 `package/lib/client.js` 与 `package/lib/index.js`，不计 source map。下表是文件字节数；gzip 为 Node `gzipSync` 默认参数逐文件压缩后的大小，不是实际浏览器传输量。

| 选择 | 客户端 JS | 客户端 gzip | 宿主 JS |
| --- | ---: | ---: | ---: |
| 合包 | 391,265 | 147,854 | 417,275 |
| 只用 Retry | 120,065 | 30,514 | 204,694 |
| 只用 Chime | 261,878 | 116,467 | 157,609 |
| 六个分包相加 | 835,247 | 258,035 | 1,181,600 |

用齐六项时，合包避免重复装载公共代码，也只有一个状态循环；只需要 Retry 时，独立包更小。不要让合包与同功能分包并存。合包客户端中六段音频 data URI 共 110,416 B（约 28%），关掉开关不会把它们从脚本移除。但[音频上下文和解码缓存](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/client/chime.ts#L782-L795)已经按需使用。若首屏测量证明确有问题，再比较按需加载与首次响铃延迟、离线可用性和资源归属的取舍。

## 复现与验证

在该基线的全新工作树中，用 Bash 运行；工作目录须为仓库根。依赖已按锁文件准备且通过检查时跳过 `npm ci`，特别是借用依赖图时不可覆盖它。安装依赖与洁净消费者可能访问 npm，实验本身不请求外部模型，不启动 Web 服务。

```bash
set -eu
p=$(mktemp -d)
export HOME="$p/home" DSH_HOME="$p/dsh" DSH_PROFILE=web DSH_PROFILE_DIR="$p/dsh/profiles/web"
export TMPDIR="$p/tmp" XDG_CONFIG_HOME="$p/config" XDG_CACHE_HOME="$p/cache"
export XDG_DATA_HOME="$p/data" XDG_STATE_HOME="$p/state" npm_config_cache="$p/npm"
unset DSH_RUNTIME_ROOT DSH_TEST_INSTALL_ANCHOR DSH_INSTALL_DIR NODE_PATH
mkdir -p "$HOME" "$DSH_PROFILE_DIR" "$TMPDIR" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME"
if [ ! -e node_modules ]; then npm ci --ignore-scripts --engine-strict; fi
npm run host:check
for i in 1 2 3; do node --expose-internals --test docs/research/performance.mjs; done

node --expose-internals --test --test-concurrency=1 \
  test/client/{chime-regression,lifecycle,shared-compaction-form}.test.ts \
  test/integration/{status,admission-race}.test.ts \
  test/modules/goal-wait/live.test.ts \
  test/modules/retry/refresh-integration.test.ts \
  test/modules/compact-context/reasoning-runtime.test.ts \
  test/model-policy/native.test.ts \
  test/shared-compaction/{canonical-runtime,retry-region}.test.ts \
  test/host-timezone/{client,host}.test.ts
npm run build && npm run pack
(cd artifacts && sha256sum -c SHA256SUMS)
DSH_EXTRAS_ARTIFACT_DIR="$PWD/artifacts" node --expose-internals --test --test-concurrency=1 test/artifacts/packages.test.mjs
```

本轮借用锁定依赖图，原生预检（389 个包）和 `npm run typecheck` 通过；三轮实验各 8/8，定向回归 179/179，七包校验通过，[实际归档消费者测试](https://github.com/LMGateX/dsh-extras/blob/v0.12.1/test/artifacts/packages.test.mjs#L20-L47) 8/8。合包与 Retry 的 SHA-256 与[发布验证记录](VALIDATION_0121.md#packaging-and-independent-reproduction)一致。未运行全量发布矩阵、真实浏览器性能追踪或生产负载测试。

后续优化前后用同一环境先对比计数，再比耗时。用打包后的隔离 Web 另外测单页/多页、合包/分包、设置关闭/展开/折叠、断线重连和连续启停，记录请求与响应字节、React 提交、长任务和回收后堆对象数。只有准入撤销、去重、取消、迁移及[既有验收要求](ACCEPTANCE.md)都保持不变，才接受加速。
