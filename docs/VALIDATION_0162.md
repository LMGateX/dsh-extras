# Extras 0.16.2 · DSH 0.4.1-alpha.1 隔离验收

[发行约束](AMENDMENTS.md) · [上游发布](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.1-alpha.1) · [上一基线至目标标签](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.4.0-rc.1...dsh-v0.4.1-alpha.1)

## 源码与发行物

从 Extras v0.16.1（`2d90ad4`）创建独立工作树。另行拉取上游 0.4.0-rc.1、0.4.0-rc.2、[0.4.1-alpha.1](https://github.com/deepseek-ai/deepseek-harness/tree/c66d0951286d8351e85186dc50d660ae2703ba4c) 三个标签。按实际发布的 npm 图运行，未使用源码重编译版替代。Linux x64，Node 24.22.3、npm 11.19.1、pnpm 11.28.5、Chrome for Testing 156.0.8078.4。

- 合包及六个分包精确要求 `engines.dsh: 0.4.1-alpha.1`。锁文件中的 385 个 DSH 包统一版本；本平台预检核验 395 个 `@deepseek-ai` 包。Cordis 4.3.1-alpha.1，Loader 和 Include 1.3.1-alpha.1，Schemastery 3.21.1-alpha.1、Cosmokit 1.11.1-alpha.1。在临时副本重解该作用域，未变更其他作用域的包版本，未忽略 peer 冲突。
- 对照目标标签和 npm 包中已生效的 [Cordis 生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/docs/upgrade-guide/v0.4.1-alpha.1/cordis-fiber-liveness/guide.zh.md)和[同步中止](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/docs/upgrade-guide/v0.4.1-alpha.1/cordis-fiber-signal/guide.zh.md)变化。用 `ctx.use` 挂载；待命的 Fiber 占用注册表但不提供服务，开始释放也不等于清理完成。验证计算任务跨重启撤销、注册表 Set、原生与替代驱动加载期间推进、替代驱动已释放但仍加载时拒绝新轮次。没有使用已移除的错误类或需要用 false 表达继续的 bail / serial 监听器。
- [Goal 来源记录](../src/modules/goal-wait/driver/provenance.json)：独立下载官方驱动包，校验发布入口 `c082abf8…10884`、源码与提示词。原生更新两处驱动存活检查，反激活观察点仍为第 94 行，调用方仍为 357/363。确认原生退役过程中不能提前授予所有权。
- [原生重试](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/llm/llm-retry/src/index.ts) 使用 Fiber 任务和合并信号。验证原生重试卸载后不再派发，且不取消用户轮次；只卸载 Extras 不停止原生重试。ConfigEditor 改用 isReady，更新已核验的入口摘要。pi 适配器正在卸载但仍留有注册效果时，拒绝修改设置。
- [会话模式](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/docs/upgrade-guide/v0.4.1-alpha.1/session-modes/guide.zh.md)：临时 Web 真实首轮请求确认默认 PTC 只直接声明 `run_code`，保留压缩指导且拒绝直接调用；传统模式直接声明并执行压缩工具，聊天模式不提供工具及指导。Tools、PTC 注册表入口哈希未变。Basic 只删去摘要提示词的重复要求，不改变路由与推理策略。
- [浏览器资源](../src/modules/host-timezone/NOTICE.txt)：npm 启动图标识 `dbc578b`，不同于 Git 标签。核验会话收件箱、日程样式和连接二进制返回值变化，更新三个文件摘要。两处时区采样、两个导出标记与 RPC 调用锚点仍各唯一，未更改变换逻辑。
- 上游迁移目录按离开的版本组织，目标目录中的变动也与实物逐项对照。未调用旧 `recompose`、`pendingSubmissions`、二进制预览、日程清理错误、工作区安装目录或账号凭据接口；未维护 pi 模型目录、预设覆盖、自动审查、CUA、Shell 执行器、侧栏预览或上游文件创建操作，不迁移这些配置。

## 复测方式

按[短路径隔离环境](VALIDATION_0140.md#复测命令)设置临时 HOME、DSH_HOME、web 配置档、XDG、TMPDIR、npm 缓存、`DSH_EXTRAS_CHROMIUM`、`DSH_EXTRAS_REQUIRE_WORKER=1`、`DSH_TELEMETRY_DISABLED=1`，清除在用宿主定位变量。将临时安装的上游指定 pnpm 置于 PATH 首位。只用临时回环端口和离线模型夹具，未验证线上服务、桌面版或其他宿主版本。未使用版本豁免、GitHub Actions、npm 发布、本机 DSH 配置档或现用 GUI。

```bash
npm ci --ignore-scripts --no-audit --no-fund --engine-strict
npm run typecheck && npm ls --all --json > "$p/tree.json"
npm test
taskset -c 0 node --expose-internals --test test/compute/*.test.ts
npm run build && npm run pack
mkdir "$p/release" && cp artifacts/*-0.16.2.tgz artifacts/SHA256SUMS "$p/release/"
(cd "$p/release" && sha256sum -c SHA256SUMS)
export DSH_EXTRAS_ARTIFACT_DIR="$p/release" DSH_EXTRAS_NATIVE_UI_SCREENSHOTS="$p/screens"
npm run host:check && node --expose-internals --test --test-concurrency=4 test/artifacts/*.test.{ts,mjs}
```

## 升级与复现

- `PRIOR` 存放从 GitHub 下载、按原清单验证的 0.16.1 合包（SHA-256 `8cae1e1175508a35220bfca16496ea59b6abd163f02c5568f8908d0a27897f1f`），`OLD` 从该标签导出后按锁执行 `npm ci --ignore-scripts --no-audit --no-fund`。在旧宿主停机后升级同一临时配置档。另测进程与磁盘版本分离、首次启用、保存、关闭与分包竞争。
- `FIXTURE/test.tgz` 仅用于同宿主退役验证：解开候选合包，仅把清单版本和生成入口的 `releasedVersion` 同步改为 `0.16.2-test.1`，再打包。不在新宿主强行激活旧发布包。

```bash
probe=(node test/release/upgrade-running-extras.mjs "$PWD" "$p/release/dsh-extras-0.16.2.tgz" "$p/release/dsh-extras-retry-0.16.2.tgz")
for flag in '' --manual-migration; do
  "${probe[@]}" --cold-from "$PRIOR/dsh-extras-0.16.1.tgz" --prior-graph "$OLD" $flag
  "${probe[@]}" --manager-from "$FIXTURE/test.tgz" $flag
done
```

两种迁移模式均通过两条路径。新旧宿主分别将一次 `EMPTY_RESPONSE` 重试为成功；同宿主原生管理器移除和安装均返回 `applied`，保存及重启后重试有效。

从 `7637907fe41e60e0687a04b758c4809bb41c056e` 用 `git archive` 导出空依赖目录，运行 `npm ci --offline --ignore-scripts --engine-strict --no-audit --no-fund`、类型检查、构建、打包、`sha256sum -c SHA256SUMS` 和逐文件 `cmp`，与送测七包和清单完全相同。合包 SHA-256 `970e0d4bd4cf56d02f621c27a883a17562398889716e1145d01206b5686b3d7e`，清单 SHA-256 `8ff5cbaf07bd1a1cd70354a65219f695b764888764514355c7935ecb9f140c4e`。

## 测试结果

- `npm run typecheck` 与 `npm ls --all --json` 通过。`npm test` 运行 98 个文件，1169/1169；单核计算 21/21；打包套件 106/106。失败、取消、跳过均为 0。初次分模块验证时旧 Goal 身份检查拒绝了新宿主，更新守卫后 136/136 聚焦用例通过。
- 原生 CLI 实装合包和分包，验证独立消费、分包共存、各分包设置单独保存、迁移与恢复、公共类型和选定功能载荷。真实 Chromium 验证中文深色、英文浅色、窄屏、重载与禁用。合包与时区分包各有 16 次 Worker 回包；浏览器采用纽约或上海时区，启用后新会话和子代理发出宿主新加坡时区，禁用并重载后恢复原值。
- 发行归档只包含选定包内容，未发现个人路径、包管理器目录、链接或本地运行夹具。七包按原生版本检查均拒绝上一版 RC、0.4.0、0.4.1-alpha.2 和 0.4.1。

## Standards

独立审查指出初版 Goal 加载测试直接构造替代驱动，未经过公开插件入口。已改用真实 Loader 从 off 切换至原生或替代策略，通过 Cordis 配置事件观察加载窗口，另测加载时释放。三项均通过。另有三项维护建议：测试名与 PTC 证据范围已修订；共用驱动版本常量和抽取局部存活谓词留作后续整理，保留独立校验与现有分包边界。

## Spec

独立审查未发现遗漏、越界或错误实现。初版 Web 探针仅验证声明、指导与直接调用，不能证明嵌套执行。已用实际首轮请求检查两个 SDK 签名，并在同一轮次通过 `run_code` 调用 `tools.compact_context({})`。确认一次原生摘要请求、一个 `compaction/summary` 事件、压缩检查点和后续普通请求；并发生成会话标题不计为轮次。

全量运行后对测试做了上述增强；生产及打包输入不变。再次执行 `npm run typecheck` 和 `node --expose-internals --test test/modules/goal-wait/host.test.ts test/integration/{goal-strategies,native-chat-tool-admission,native-driver-lease}.test.ts`，81/81 通过，不与全量结果累加。
