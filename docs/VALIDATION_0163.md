# Extras 0.16.3 · DSH 0.4.1-alpha.2 隔离验收

[发行约束](AMENDMENTS.md) · [目标发行版](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.1-alpha.2) · [上游标签比较](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.4.1-alpha.1...dsh-v0.4.1-alpha.2)

## 范围与上游核对

从 Extras v0.16.2（`636b2e2`）开独立工作树。另拉取两个 DSH 标签，目标为 `361c7c02f1cdfd9afb63042cbbdf7f909d127754`。实测官方 npm 发行物，不以源码重编译替代。Linux x64、Node 24.22.3、npm 11.19.1、pnpm 11.28.5、Chrome for Testing 156.0.8078.4。合包及六个分包精确要求 DSH 0.4.1-alpha.2；本平台核验 396 个 `@deepseek-ai` 包。Cordis 4.3.1-alpha.3、Loader 和 Include 1.3.1-alpha.3、Schemastery 3.21.1-alpha.3、Cosmokit 1.11.1-alpha.3。

按[离开版本的升级指南](https://github.com/deepseek-ai/deepseek-harness/tree/361c7c02f1cdfd9afb63042cbbdf7f909d127754/docs/upgrade-guide/v0.4.1-alpha.1)核对：

- **Fiber**：`ctx.use` 直接返回可等待的 Fiber，等待它得到的是实例而非控制句柄。状态查询用 `snapshot`、`settle()`，激活依赖按顺序等待。待命、已释放不是驱动加载失败；即使抛出 `0` 也不能误判成功。使用 `Component`、`Context.components`、`Context.services`。检查类分派、错误码、监听器清理，未依赖旧构造方式、错误类型或清理返回的布尔值。
- **服务可见性**：提供方自读不再证明服务就绪。重试区域检查原生压缩提供方的 `isReady`；全局扫描不提前处理其他作用域仍在装载的 LLM 或 PTC。独立审查指出了后一个问题，修复后增加延迟发布的隔离 LLM 用例。另测子模块抛出非 Error 后仍可关闭，兄弟模块保持运行。
- **Goal 和工具**：[驱动来源记录](../src/modules/goal-wait/driver/provenance.json)中官方源码、提示词与 npm 入口均未变，观察点仍为 94、357、363 行。旧宿主即使驱动字节相同仍拒绝。更新 PTC 注册表入口摘要；原生工具、ConfigEditor、原生重试实现无须替换。
- **Web**：npm 启动图提交号 `e40ccda` 不同于公开标签。[时区资源清单](../src/modules/host-timezone/NOTICE.txt)更新会话控制器摘要；日程、连接脚本和 RPC 锚点未变。不实现会话删除、工作区客户端或会话移除事件，不接管 MCP 指令、搜索提供方或配置；对应指南不需要迁移。
- **独立复核**：实现与规格两路审查。除上述就绪检查，还修订了旧 Fiber 注释并改用符号注册表。未改变默认开关、迁移规则、对未知版本或字节的拒绝策略。

## 复测

按[临时环境说明](VALIDATION_0140.md#复测命令)设置显式 HOME、DSH_HOME、web 配置档、TMPDIR、XDG、缓存、浏览器和 Worker 要求，关闭遥测并清除宿主定位变量。原生 PTC 子进程拥有私有 `/tmp`，初次在该目录的工作树中无法加载运行时；改用 `/var/tmp` 下独立导出重测，未放宽沙箱。仅用临时端口和离线模型，未操作本机安装、配置档或当前 GUI，未验证真实在线提供方、桌面端或其他宿主版本。

```bash
npm ci --offline --ignore-scripts --engine-strict --no-audit --no-fund
npm ls --all --json > "$p/tree.json"
npm run typecheck && npm run build && npm run pack
cp -r artifacts "$p/frozen" && (cd "$p/frozen" && sha256sum -c SHA256SUMS)
npm test
taskset -c 0 node --expose-internals --test test/compute/*.test.ts
export DSH_EXTRAS_ARTIFACT_DIR="$p/frozen" DSH_EXTRAS_NATIVE_UI_SCREENSHOTS="$p/screens"
npm run host:check && node --expose-internals --test --test-concurrency=4 test/artifacts/*.test.{ts,mjs}
```

从 `e2177a67e985d24820fbd9e107f1bcd0dd4b5826` 用 `git archive` 独立导出，在空目录按锁离线安装、检查依赖树、类型、构建、打包、校验并逐个 `cmp`。七包和清单与冻结候选逐字节一致，无链接、开发目录或本机路径。合包 SHA-256 `b82c96d35b1d272ee7a524966eb771ef7ecd30b06a6656e8d771c80ce64d60e2`；清单 `d26f3ab9eb34354c75206f466d685900ef3f0e6e6923446f902e94bfd18d4518`。

## 升级与结果

从 GitHub 下载 v0.16.2 合包，按原清单验证 `970e0d4bd4cf56d02f621c27a883a17562398889716e1145d01206b5686b3d7e`，从旧标签按锁安装原宿主到 `$p/old`。另解开候选合包，只把清单和生成入口的 `releasedVersion` 同步改成 `0.16.3-test.1`，重新打包为 `$p/test.tgz` 作为同宿主退役夹具。

```bash
probe=(node test/release/upgrade-running-extras.mjs "$PWD" "$p/frozen/dsh-extras-0.16.3.tgz" "$p/frozen/dsh-extras-retry-0.16.3.tgz")
for flag in '' --manual-migration; do
  "${probe[@]}" --cold-from "$p/prior/dsh-extras-0.16.2.tgz" --prior-graph "$p/old" $flag
  "${probe[@]}" --manager-from "$p/test.tgz" $flag
done
```

- 停机升级：初次新旧宿主均成功重试，但后续离线增装分包缺少 Cosmokit 完整元数据。pnpm 11 的普通安装只填充简略镜像。在独立临时目录安装候选运行依赖并用 `pnpm outdated --compatible` 预热完整元数据，不改配置档或离线增装条件。自动与手动两种模式均通过，包含进程与磁盘版本分离、保存、停用、分包冲突及首次启用。
- 同宿主替换：两种模式的原生管理器移除、安装均返回 `applied`，保存与重启后仍能重试。新旧宿主的 `EMPTY_RESPONSE` 用例均经一次重试成功。
- 源码 98 个文件，1184/1184；单核计算 21/21；打包验收 106/106，均无失败、取消或跳过。覆盖原生 CLI、独立消费、分包共存、迁移恢复、公开类型、真实 Chromium 设置持久化、时区保护与重载失效。纽约和上海时区的合包、时区分包分别完成 16 次 Worker 任务，宿主时区为新加坡。七包拒绝上一版及未核验版本。
