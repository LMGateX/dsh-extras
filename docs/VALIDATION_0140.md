# 0.14.0 — Extras 弹性计算验收

[发行约束](ELASTIC_0140.md) · [资源采样](../src/compute/resources.ts) · [共享池](../src/compute/pool.ts) · [生命周期](../src/compute/dispatch.ts) · [按需打包](../scripts/build.mjs)

只修改 Extras，目标为官方 npm DSH `0.3.0-rc.4`、Cordis 4.2.1，未修改、注入或另行分发 DSH。Node 24.22.3，Linux x64，Chromium 156.0.8078.4。会话、Agent、子代理、原生任务调度、操作授权和提交不进入计算池。本次不以原生 Agent 吞吐量作为插件提速指标。

## 实现边界

- 每个运行插件的 JS 环境按协议共享一个预算，合包和独立分包不各自申请整机资源。没有启动即预开的线程。首次有合格任务才按需启动，积压持续时以至少 20 ms 的启动间隔增长，任务减少不补空位；空闲约 5 秒退出，最后一个使用该入口的原生作用域卸载时主动终止。线程数没有固定值。
- 有任务时约每 500 ms 更新预算。CPU 容量取 `availableParallelism` 与可读取的 Linux cgroup v2 层级配额的较小值取整，留出向上取整的四分之一，按最近三次 CPU 时间增量的中位负载估计外部竞争，扣除本池忙碌量的影响。Linux 首次派发与大数组创建前等待异步配额探测；无可读配额时遵从 Node 的可用并行度。
- 内存以进程可用与系统空闲中的较小值，预留 128 MiB，再按两份在途数据和每个隔离环境 64 MiB 估算。大数组分配前先占用任务与字节预算。单任务估算不超过 16 MiB，总量不超过余量的 1/8 或 64 MiB，两者取小；包含排队和执行的任务数不超过当时容量的五倍。估算不是内存硬隔离。容量下降停止增派，超额线程完成当前计算再回收。
- 每个计算线程只接收自身包的白名单任务，入口文件名带构建内容摘要，空环境变量且不继承启动参数。仅隔离纯计算，不把 Worker 当权限沙箱。不同任务所有者轮转；取消和超时回收工作，Worker 意外退出对该入口短暂冷却。不可用时使用原算式；失效的 Cordis 所有者不能把回退当作新许可。
- 仅在本机有显式订阅时向 `node:diagnostics_channel` 的 `dsh-extras.compute` 发布任务种类、是否得到 Worker 结果、池线程数、估算在途字节和队列项数。无任务正文、会话 ID、权限信息或网络上报。

| 插件操作 | 选择边界 |
| --- | --- |
| [手动范围选择](../src/modules/compact-context/manual.ts) | 原生压力路径未执行压缩后，插件才选择保留范围。未证明部分 ≥65,536 且 ≤1,000,000 节点、配对计数变化 ≥8,192 才转移独占数值数组；大范围必要事件读取每 8,192 项让出。复用同一会话、同投影代次的已平衡前缀。仍由原生引擎计量与执行。 |
| [策略读取](../src/shared-compaction/routes.ts) | 仅对已校验并冻结的快照，按冻结时估算的输入与输出内存 2–16 MiB 派发，不是按 HTTP 正文字节。并发请求共用编码结果，但每次重新确认路由、所有者和现行快照。原始写入不发送。 |
| [时区资源](../src/modules/host-timezone/index.ts) | 只处理已启用模块的证明与组合脚本。达到 384 × 1,024 个 UTF-16 代码单元且未超预算才派发；每次重新读取和核对，取消、重建、撤回或失权不应用旧结果。 |
| 其他 | 模型策略按每次已接受的配置建立查找索引；Retry 复用原生工具配对能力并减少多余扫描。Retry、Chime 和 Goal-wait 单包不带 Worker；无新的 Agent、客户端或宿主调度机制。 |

## 资源与实际执行

在独立开发夹具中向同一 Cordis 环境同时提交 8 份各含 262,144 个数字的独占数组，记录本地诊断事件；用 Linux `taskset` 限制进程 CPU 集合。观察的是**本轮最大线程数**，不是配置值或每次必然结果。

| 可用逻辑 CPU | 观测到的最大 Worker 数 | 收到的 Worker 结果 |
| ---: | ---: | ---: |
| 1 | 0 | 0 / 8 |
| 2 | 1 | 5 / 8 |
| 4 | 3 | 8 / 8 |
| 64 | 5 | 8 / 8 |

单核全部返回本地处理；双核只剩一个计算槽，5 项在途上限使另 3 项直接返回给调用者。脚本单独测派发接口，并未把本地回退计为 Worker 结果。四组在途字节最终均为 0，作用域关闭后共享池退出。冷启动和消息复制有成本，稀疏请求未必更快；真实使用中若没有符合条件的插件工作，Worker 数为零是正常现象。不能由此推导模型生成、宿主整体或每个会话的加速比。

## 发行边界与复核

- 独立审查指出长历史临时数组需要提前计入预算、首次创建线程须等待 CPU 配额探测、过载时本地编码也应合并。修订后重新冻结归档。计算池只为插件自有工作提供容量，不承载宿主任务。
- 独立临时目录首次过长导致 Chromium `SingletonSocket` 启动失败。改用短路径从头执行验收，未调整测试预期或跳过场景。
- 采用[原生退役约束](AMENDMENTS.md)与[运行中版本规则](RUNNING_UPGRADE_0121.md)，禁止在仍有活动旧所有者时把磁盘替换宣称为已加载。产品测试仅使用临时配置、回环端口和离线模型，不测试当前用户的 Web。
- 合包 SHA-256 `878c6310bea3eb5f9532488e8af562fa87bc62658ce62371cc6e43a12e3e07f0`，发行清单 SHA-256 `3b93210d3810410372ade6e5649bef718874307469163783a3cf37c65b3345e6`。

| 验收 | 最终结果 |
| --- | --- |
| `npm run typecheck`，`npm run build && npm run pack` | 通过；7 份自包含归档。独立 Git 快照重建、校验清单及所有字节一致。 |
| `npm test` | 1,090/1,090；零失败、跳过或取消。含卡片、语言、主题、单会话和协作、原生运行与隔离 Chromium。 |
| `npm run test:artifacts` | 106/106；零失败、跳过或取消。真实安装与公共类型、原生 Web、浏览器和按分包选择的独立计算核均通过。 |
| 后台任务 | 原生浏览器时区用例合包 16 次、时区分包 18 次 Worker 回包；3,200 条规则的两个并发读共用一次编码；单核降级实测也只编码一次。 |
| 升级 | 0.13.0 关停升级、分代检测与原生管理器退役升级，0.12.0 原生退役升级：自动、手动迁移均通过。含配置保持、旧 Fiber 销毁、新回调、原生重试和重启后验证。 |

## 复测命令

在固定源码 `79eeed279c32781c755ac4321432f46a3b248317` 的干净副本中，`CHROME` 指向已有 Chromium，`PRIOR` 下是已用对应发行清单校验的 0.13.0 与 0.12.0 合包。隔离目录使用短路径，避免 Linux Chromium 单例套接字超出路径长度。

```bash
set -euo pipefail
p=$(mktemp -d /tmp/ex.XXXXXX)
export HOME="$p/home" DSH_HOME="$p/dsh" DSH_PROFILE=web DSH_PROFILE_DIR="$p/dsh/profiles/web"
export TMPDIR="$p/t" XDG_CONFIG_HOME="$p/config" XDG_CACHE_HOME="$p/cache" XDG_DATA_HOME="$p/data" XDG_STATE_HOME="$p/state"
export DSH_EXTRAS_CHROMIUM="${CHROME:?}" PLAYWRIGHT_BROWSERS_PATH="$p/pw" npm_config_cache="$p/npm"
export DSH_TELEMETRY_DISABLED=1 DSH_EXTRAS_REQUIRE_WORKER=1
unset DSH_RUNTIME_ROOT DSH_TEST_INSTALL_ANCHOR DSH_INSTALL_DIR NODE_PATH
mkdir -p "$HOME" "$DSH_PROFILE_DIR" "$TMPDIR" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME"
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm run build && npm run pack
export DSH_EXTRAS_ARTIFACT_DIR="$p/frozen"
mkdir "$p/frozen"
cp artifacts/*-0.14.0.tgz artifacts/SHA256SUMS "$p/frozen/"
(cd "$p/frozen" && sha256sum -c SHA256SUMS)
npm run test:artifacts
probe=(node test/release/upgrade-running-extras.mjs "$PWD" "$p/frozen/dsh-extras-0.14.0.tgz" "$p/frozen/dsh-extras-retry-0.14.0.tgz")
for flag in '' --manual-migration; do
  "${probe[@]}" --cold-from "${PRIOR:?}/dsh-extras-0.13.0.tgz" $flag
  "${probe[@]}" --manager-from "$PRIOR/dsh-extras-0.13.0.tgz" $flag
  "${probe[@]}" --manager-from "$PRIOR/dsh-extras-0.12.0.tgz" $flag
done
```

`DSH_EXTRAS_REQUIRE_WORKER=1` 是多核发行验收的测试断言，不是插件设置。单核运行 `taskset -c 0 node --expose-internals --test test/compute/*.test.ts` 可以单独验证降级行为。以下为资源样本命令，CPU 列表按机器可用集合调整：

```bash
for mask in 0 0,1 0-3 0-63; do
  taskset -c "$mask" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
import {Context} from '@deepseek-ai/cordis';
import {runCompute} from './src/compute/dispatch.ts';
const ctx = new Context();
const stats = []; channel('dsh-extras.compute').subscribe(event => stats.push(event));
try {
 const tasks=Array.from({length:8}, (_,i) => {const data=new Float64Array(262144); data[100]=1;data[105]=-1; return runCompute(ctx, 'compact', data, {bytes:data.byteLength+1024, owner:String(i),transfer:[data.buffer]});});
 const results = await Promise.all(tasks);
 assert.equal(results.length,8);
 for (const result of results) if (result) assert.equal(result.value,262144);
 console.log('calls',stats.length,'offloaded',stats.filter(x=>x.offloaded).length,'max workers',Math.max(...stats.map(x=>x.workers)),'remaining bytes',stats.at(-1).bytes);
} finally {await ctx.fiber.dispose();}
assert.equal(globalThis[Symbol.for('dsh-extras.compute.v1')],undefined);
JS
done
```
