# DSH Extras 0.13.0：性能优化与隔离验收

基线 [v0.12.1](https://github.com/LMGateX/dsh-extras/tree/v0.12.1)（`17d118f`），产品提交 [`17c8da3`](https://github.com/LMGateX/dsh-extras/commit/17c8da3847b6940f5d66609a2823ee38ea8037ef)。[交付约束](PERFORMANCE_0130.md) · [优化前调查](RESEARCH_PERFORMANCE.md) · [Node 对照脚本](research/performance.mjs) · [Chromium 归档对照](research/packed-chime.mjs)。六个模块、七个发行包统一为 0.13.0；仍要求官方 DSH **0.3.0-rc.4**。默认策略、工具名和设置格式不变，无需用户重新配置。

最直接的收益是**静止页面少做工作，大目录更新更快**。没有通过降低状态轮询频率、放宽升级准入或减少原生重试次数来取得这些结果。数据不代表真实模型响应加快、费用降低或整个页面的帧率提升。

## 1. Chromium 实包对照

对上版发布的 Chime 分包和本版冻结分包，分别从 `.tgz` 直接取 `lib/client.js`，不改写脚本。Chromium 156.0.8078.4 在临时回环端口运行项目已有的 Cordis + React 19 浏览器夹具；宿主响应和目录为合成数据。共运行三轮，每轮各开独立页面。

| 观测 | 0.12.1 | 0.13.0 |
| --- | ---: | ---: |
| 完整设置页收到 4 次相同状态响应后，React Profiler 记录的增量提交 | 每轮 6 | 每轮 0 |
| 1,000 行目录，p50 / p95（ms/批） | 0.20 / 0.32 | 0.14 / 0.18 |
| 10,000 行目录，p50 / p95（ms/批） | 1.18 / 1.36 | 0.46 / 0.50 |
| 首次播放前 / 断网首次响铃时的累计解码次数 | 0 / 1 | 0 / 1 |

计时在目录数据准备好之后，包含同步监听器执行，不含网络、布局和绘制。单个运行会话、其余空闲；预热 10 组，每组 5 次通知，取 51 组均值的 p50、p95，再分别取三轮中位数。React 的提交数是整个测试页的数，不是每次响应的固定倍数。使用开发版 React 和允许自动播放的测试参数；只断言 Web Audio `start()`，未测扬声器或真实用户手势。每次禁用后订阅归零，页面和插槽均无异常。

**音频取舍。** 六段原始 WAV 保持内联，避免新的首响网络依赖；只在首次播放对应音效时解码，支持原生 Base64 解码和兼容路径。同一上下文并发请求同一音效共享未完成的解码，失败可重试，旧播放不能抢回控制权。[字节及并发测试](../test/client/audio-cache.test.ts)逐个核对原始资产。合包 `client.js` 从 391,265 增至 395,775 B，默认 gzip 从 147,854 增至 148,844 B；本版以约 1 KiB 的 gzip 增量换取少做重复工作，并非包体瘦身。

## 2. 同机 Node 对照

Node 24.22.3、Cordis 4.2.1、Linux x64 / AMD EPYC 7D12。将同一份新版复测脚本放进基线 Git 快照，两侧共用已验证的只读依赖图，按旧→新交替三轮，每轮各启动新进程。每项预热 20 次，采集 101 次，取进程内分位数后分别取三轮中位数。时间为 **µs/次**；服务读取按每批 20 次折算。未绑定 CPU，也未隔离系统负载、GC、JIT，结果只用于判断量级。

| 工作负载 | p50 旧 → 新 | p95 旧 → 新 | p50 降幅 |
| --- | ---: | ---: | ---: |
| 合包状态，未配置工作区覆盖 | 635.89 → 365.59 | 766.57 → 461.12 | 42.5% |
| 合包状态，保留 100 条覆盖 | 1644.41 → 319.18 | 2192.06 → 396.75 | 80.6% |
| 提示音，1,000 行目录 | 232.12 → 152.68 | 343.46 → 214.93 | 34.2% |
| 提示音，10,000 行目录 | 2090.39 → 692.89 | 2377.38 → 718.02 | 66.9% |
| 共享策略，1,000 个工作区、相同响应体 | 5431.29 → 172.52 | 7074.89 → 279.07 | 96.8% |
| 共享策略，1,000 个工作区、只提供 JSON 的夹具 | 5333.28 → 4330.67 | 6592.87 → 5519.31 | 18.8% |
| 启用共享推理，501 个服务槽下的注入属性读取 | 401.10 → 56.07 | 433.39 → 65.25 | 86.0% |

状态请求为进程内原生 Loader/Connection 夹具，模型策略未启用；未发 HTTP、不含发行包版本探测。两条状态样本应按相同配置跨版本比较，不能据此推断新版本增加配置反而更快。共享策略的同内容场景每次用 67,999 B 新建标准 `Response`，包括读取、UTF-8 解码和比较；只有 `.json()` 的夹具仍须每次解析校验。注入属性测试用一个真实 LLM runtime 加无关服务，不调用模型。

## 3. 为什么减少工作，哪些检查没省

| 路径 | 计数和行为 | 保留的边界 |
| --- | --- | --- |
| [状态](../src/runtime.ts) / [迁移](../src/migration/engine.ts) | 源码夹具 60 次同内容 GET：启停检查枚举 Loader 360 → 0，客户端发布 60 → 1。可信适配器直接查标量，缺接口才回退。 | 发行包仍核验运行身份和清单，迁移比较完整配置。停用立即撤权，旧页、断线、恢复与待重启版本仍可见。 |
| [Chime](../client/chime.ts) | 作业变化只处理相关 owner；目录仍逐行确认状态，避免为每批重建 Set。10 分钟无新事件后，虚拟时钟下闲置订阅 1 → 0。 | 活跃作业不提前退订，出错、阻塞、子会话和普通 fork 仍分别判断；后台定时器可能被浏览器推迟。 |
| [Goal](../src/modules/goal-wait/live-work.ts) | 1,000 个同父 idle 子，预热后一次检查读取子会话 ID 1,000 → 0，首个有效子即命中。10,000 对不同父子退出后空集合 10,000 → 0。 | 计数不是堆字节。保留兄弟、未知删除重建、人工接管、作业交接和按 owner 退役；未改原生派生驱动。 |
| [Retry](../src/modules/retry/refresh.ts) | `TIMEOUT` 的 0/1/5 次原生重试中，默认刷新关闭时 `readEvents` 0/2/10 → 0/0/0，主请求仍为 1/2/6。 | 只在退避结束后否决无关工作；需要刷新时仍检查两个已提交事件、信号和最新策略。不是物理 I/O 计数。 |
| [设置](../client/shared-compaction.ts) / [快照](../src/shared-compaction/store.ts) | 同源已验响应不变时不重复克隆；首次载入后 121 次等值刷新，通知 121 → 0。内部摘要只复用自身验证并冻结的快照。 | 不按 revision 单独判等。保留新鲜请求、错误和诊断、409、卸载后迟到写结果隔离、公开读取分离、原生存储关闭和隔离检查。 |
| [共享推理](../src/shared-compaction/runtime.ts) / [PTC](../src/modules/compact-context/ptc-timeout.ts) | 每轮只取得一次服务表。共享推理初始化后 2,420 次相同实例读取，冗余状态回调 2,420 → 0。 | 仍需扫描服务表，因为隔离服务可能被直接替换且无变更事件；不可缓存授权或覆盖外部描述符。 |
| [模型策略](../src/modules/model-policy/index.ts) | 20 个同根子、100 个工作区，单轮批量成员读取 2,000 → 100；直调不批处理仍为 2,000。 | 不跨批复用，元数据等待后重新解析，分散返回可能多轮。歧义、服务替换、手选和更新票据均需复核。 |
| [宿主时区](../src/modules/host-timezone/index.ts) | [双目标 proof](../test/host-timezone/host.test.ts) 仍读 9 个文件，首批 8 个，目标脚本每份哈希 2 → 1，不为 proof 构造替换补丁。 | 每次敏感提交仍要新证明；不缓存授权。没有测网络 RTT，不承诺端到端降幅。 |

独立复核后补测了两类竞态：一是工作区在元数据等待期间变化、路径查询期间替换 registry，失败只撤销对应请求的身份提示；二是最后一个编辑器卸载后旧 PUT 才完成，不能污染新租约或恢复旧可写状态。

## 4. 原生安装和运行版本

- 在隔离的 rc.4 Web 进程中，先用已发布 0.12.1 的合包跑通合成请求，停机后装入冻结包再启动。另以冻结包作为当前代，分别在自动/手动迁移下演练未来同名包替换、无操作时的升级提示、无关设置保存、显式停用、冲突、首次启用及重启。
- 对不具备运行代保护的 0.12.0，**不允许覆盖正在工作的旧包**。隔离对照中，仅停用插件行、换包、再启用即使管理器三次均返回 `applied`，进程仍解析到 0.12.0。不要据此宣称升级成功。
- 另用已验证的 0.12.0 归档和本版冻结合包，按[完整退役条件](AMENDMENTS.md#2026-12-22--extras-0130-verified-owner-retirement-for-local-installation)测试 rc.4 原生管理器。先移除旧 bundle，确认原 Fiber UID 失效、旧状态路由消失，再安装。验证新回调、新版本解析、配置补丁字节不变和实际活动状态。无关保存后、再次冷启动后均观察到两次主请求、一个原生 `EMPTY_RESPONSE` 重试和可见回复。原生管理器会把重新选择的包追加至末尾；涉及顺序覆盖、其他同配置宿主或不能证明旧实例已退出时，仍需停机升级。
- 本报告的测试均不使用生产 Web 或个人会话。发布后另行校验线上归档，并在本机安装前备份配置、锁、迁移记录和旧包；安装使用原生管理接口。若需回退，先停使用该配置的宿主，再通过原生 `dsh plugin --profile web add` 安装备份的旧归档，核对配置及选择顺序后启动。不可把旧迁移记录覆盖到仍在运行的配置。

## 5. 复现

Bash，在该发布源码根目录执行，使用 `mktemp` 的独立短路径。将 `CHROME` 指向已有的测试 Chromium，`OLD_0120`、`OLD_0121` 指向分别经发布清单校验的两个历史合包，`OLD_CHIME` 指向已校验的 0.12.1 Chime 分包。只对受信任归档运行。

```bash
set -euo pipefail
p=$(mktemp -d)
export HOME="$p/home" DSH_HOME="$p/dsh" DSH_PROFILE=web DSH_PROFILE_DIR="$p/dsh/profiles/web"
export TMPDIR="$p/t" XDG_CONFIG_HOME="$p/config" XDG_CACHE_HOME="$p/cache"
export XDG_DATA_HOME="$p/data" XDG_STATE_HOME="$p/state" npm_config_cache="$p/npm"
export DSH_EXTRAS_CHROMIUM="${CHROME:?}" PLAYWRIGHT_BROWSERS_PATH="$p/pw"
unset DSH_RUNTIME_ROOT DSH_TEST_INSTALL_ANCHOR DSH_INSTALL_DIR NODE_PATH
mkdir -p "$HOME" "$DSH_PROFILE_DIR" "$TMPDIR" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME"
if [ ! -e node_modules ]; then npm ci --ignore-scripts --engine-strict; fi
npm run typecheck
npm test
npm run build && npm run pack
export DSH_EXTRAS_ARTIFACT_DIR="$p/frozen"
mkdir "$p/frozen" "$p/base"
cp artifacts/*-0.13.0.tgz artifacts/SHA256SUMS "$p/frozen/"
(cd "$p/frozen" && sha256sum -c SHA256SUMS)
npm run test:artifacts
probe=(node test/release/upgrade-running-extras.mjs "$PWD" "$p/frozen/dsh-extras-0.13.0.tgz" "$p/frozen/dsh-extras-retry-0.13.0.tgz")
"${probe[@]}" --cold-from "${OLD_0121:?}"
"${probe[@]}" --manual-migration
"${probe[@]}" --manager-from "${OLD_0120:?}"
"${probe[@]}" --manager-from "${OLD_0120:?}" --manual-migration
git archive 17d118f | tar -x -C "$p/base"
ln -s "$(realpath node_modules)" "$p/base/node_modules"
cp docs/research/performance.mjs "$p/base/docs/research/"
for i in 1 2 3; do
  (cd "$p/base" && node --expose-internals --test docs/research/performance.mjs)
  node --expose-internals --test docs/research/performance.mjs
done
for i in 1 2 3; do
  node docs/research/packed-chime.mjs "${OLD_CHIME:?}" "$p/frozen/dsh-extras-chime-0.13.0.tgz"
done
```

本次使用通过项目原生预检的完整只读依赖图（389 个原生包，依赖锁内容一致）。`git archive 17c8da3` 独立工作副本再次执行构建与打包，七个 `.tgz` 和 `SHA256SUMS` 与冻结目录逐字节一致。合包 SHA-256：`82b4c2b4b9d20e3b22f1bea68cccde577a849f7b9a57c21c1725ec3191ef6c5c`；校验清单 SHA-256：`99406b73cec0f2870e154b0df657df192b9613ea2aacc925a7062c605a64c0f1`。

## 6. 本次隔离验收结果

| 验收项 | 结果 |
| --- | --- |
| 原生依赖预检及 TypeScript | 通过，DSH 0.3.0-rc.4 / Cordis 4.2.1 |
| `npm test` 最终串行全套 | **1,063 / 1,063**，0 跳过、0 取消。包含七包设置的 Chromium 中英文、主题、折叠草稿与生命周期覆盖。 |
| `npm run test:artifacts` 指向最终冻结目录 | **106 / 106**，0 跳过、0 取消。包含七包清洁安装、公共类型、独立迁移、原生 Web 合包与各分包、持久设置与身份检查。 |
| 冷升级、未来分代与原生管理器升级 | 0.12.1 冷升级，候选未来分代的自动/手动迁移，0.12.0 原生完整退役升级的自动/手动迁移均通过。 |
| 等条件对照与归档一致性 | Node 两版各三轮，每轮 8/8；Chromium 两版各三轮。七包独立重建及校验清单比对通过。 |

首次集成检查后修订了异步边界，放弃早期包的未完成测试，重新冻结并全量执行；表内只计最终通过的运行。公网发布和本机安装不计入测试样本。
