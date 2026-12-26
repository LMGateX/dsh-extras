# Extras 0.16.0 · DSH 0.4.0-alpha.2 隔离验收

[发行约束](AMENDMENTS.md) · [上游标签](https://github.com/deepseek-ai/deepseek-harness/tree/22f5e5ba5fe4990824a6d5101e75d752763d9ac0) · [相邻标签差异](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.4.0-alpha.1...dsh-v0.4.0-alpha.2)

## 基线与兼容性

- 专用 worktree 从已发布的 `v0.15.0`（`6b404c0`）开始。源码标签为 `22f5e5ba5fe4990824a6d5101e75d752763d9ac0`；实际测试使用官方 npm 0.4.0-alpha.2 及公开锁文件，Cordis 4.2.2-alpha.4、Loader / Include 1.2.2-alpha.4，核验 392 个原生作用域包。Linux x64、Node 24.22.3、npm 11.19.1、Chrome for Testing 156.0.8078.4。
- npm 客户端清单嵌入的短提交号 `fcc1365` 不同于公开 Git 标签。运行时对准实际发布的 npm 字节而非本地重编译产物。核验了 [Goal 来源及原生驱动](../src/modules/goal-wait/driver/provenance.json)、[时区资源与 RPC](../src/modules/host-timezone/NOTICE.txt)、ConfigEditor、Tools 和 PTC Registry。会话及日程脚本指纹更新；Goal 编译入口、连接和其余三个入口指纹未变。版本、所有者和字节验证仍分别执行。
- 按 [Basic 压力指南](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.4.0-alpha.1/compaction-pressure-trigger/guide.zh.md) 和原生实现验证：窗口 1,048,576、请求输出上限 256,000 时默认水位为 943,718。仅按比例原样保留尾部时扣请求输出预算。覆盖逐模型覆盖与清空、单独摘要路由、摘要可用空间、压力和溢出时不同的裁剪时机。原生耗尽摘要缩减机会后，Extras 不再重复启动事务；实际观察到空间不足时零派发、提供方拒绝时由原生缩减后再派发，两种情形分别只有一对开始/结束事件。
- 核对 [PTC](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.4.0-alpha.2/ptc-remove-execution-mode/guide.zh.md)、[Agent 创建](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.4.0-alpha.2/agent-loop-create/guide.zh.md)、[本地 fork](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.4.0-alpha.2/subagent-fork-step/guide.zh.md)、[关联服务键](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.4.0-alpha.1/cordis-associate-colon/guide.zh.md)。测试有/无状态所有者的 scoped REPL、首轮未完成时的 fork、等待和卸载。使用 `agents.create`；服务键迁移到冒号形式，不依赖点号兼容。
- 复核 Cordis 事件、计时器、工作区、任务、Agent 作用域、团队默认值与模型目录；未发现需更换的旧计时器依赖、单会话停止监听器或写死的目录映射。未使用 Forge、搜索、输入候选、滚动标记、文件预览或 Workspace Files 接口，不装配网页命令、CUA 构建、辅助模型或自定义子代理工厂；相应迁移项不作为插件的新增行为。

## 验收方式

使用[隔离环境设置](VALIDATION_0140.md#复测命令)创建短路径 HOME、DSH_HOME、web profile、XDG、缓存和 TMPDIR，设置 `DSH_EXTRAS_CHROMIUM`、`DSH_EXTRAS_REQUIRE_WORKER=1`、`DSH_TELEMETRY_DISABLED=1`，清除宿主定位回退。测试的原生 Web 均为临时回环端口，使用离线模型夹具；未接触当前 GUI、在用配置档或生产安装。没有版本豁免、GitHub Actions 或 npm 发布。

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
taskset -c 0 node --expose-internals --test test/compute/*.test.ts
npm run build && npm run pack
mkdir "$p/release"
cp artifacts/*-0.16.0.tgz artifacts/SHA256SUMS "$p/release/"
export DSH_EXTRAS_ARTIFACT_DIR="$p/release" DSH_EXTRAS_NATIVE_UI_SCREENSHOTS="$p/screens"
(cd "$p/release" && sha256sum -c SHA256SUMS)
npm run host:check && node --expose-internals --test --test-concurrency=4 test/artifacts/*.test.{ts,mjs}
```

## 升级验证

- 从 GitHub 下载并核对 v0.15.0 的清单和合包（合包 SHA-256 `9b0f0f6483e7b894af597a0873f0407ab82fd129487cfd22c08fc1f024638275`）。`OLD` 使用该标签的清单和锁文件运行 `npm ci --ignore-scripts --no-audit --no-fund`。在旧版 alpha.1 运行原合包，停机后使用新 CLI 在同一临时配置档内升级；两个版本均实际重试成功。另验证运行代次与磁盘版本不一致、独立分包冲突、禁用和首次启用。
- 旧包的精确宿主约束不允许跨版本热启用。同宿主测试使用单独的临时夹具 `FIXTURE/test.tgz`：解开合包，仅将包版本及生成入口的 `releasedVersion` 改成 `0.16.0-test.1` 后重打包。原生管理器退役夹具和安装未修改候选包均返回 `applied`，保存配置和重启后都实际完成空响应重试。四个组合均通过。

```bash
probe=(node test/release/upgrade-running-extras.mjs "$PWD" "$p/release/dsh-extras-0.16.0.tgz" "$p/release/dsh-extras-retry-0.16.0.tgz")
for flag in "" --manual-migration; do
  "${probe[@]}" --cold-from "$PRIOR/dsh-extras-0.15.0.tgz" --prior-graph "$OLD" $flag
  "${probe[@]}" --manager-from "$FIXTURE/test.tgz" $flag
done
```

## 验收结果

- `npm run typecheck` 通过；`npm test` 最终 1,119/1,119，四路并发的同一组打包验收文件 106/106，均无失败、跳过或取消。单核计算降级 20/20；合包与时区分包在原生浏览器链路中各记录 16 次真实 Worker 回包。
- 实际加载安装后的浏览器模块，检查六个模块的合包总览、七包独立安装与分包共存、原生保存、配置冲突、关闭与重启行为。原生界面覆盖英文浅色桌面、390 px 窄屏和中文深色桌面；键盘进入次级设置并确认字段可见。打包表单另测中英切换、窄容器、焦点恢复、折叠不写入、草稿与错误提示及字段单位。
- 过程中修复了初版中草稿颜色被普通状态覆盖、主题缺失时焦点框消失和提示音延迟注入仍引用旧服务键的问题。第二个浏览器共用已完成引导的临时宿主，测试按实际引导状态进入插件页，不假定每个浏览器都显示「继续」。
- 对提交 `99e6c9d4f5aa29824de7b754628114d3176a2c26` 使用 `git archive` 建立临时副本，在空依赖目录内执行 `npm ci --ignore-scripts --no-audit --no-fund --offline`、类型检查、构建与打包。清单逐字节一致，七份归档均通过原清单校验。合包 SHA-256 `f956e9ea5bb2a8eff0bf97b413d8a55b5acfbcc8e09ddb38d0fb20ab4b6c2479`，SHA256SUMS 的 SHA-256 `3d2a4ddc4e4cd0d6d14b5a5e948cd7a83ee784020bd53046d922ae8f2b4abac7`。
- 两项独立审查覆盖 UX 与宿主兼容。修订折叠后的驱动、刷新和冲突反馈、提示音标签及摘要空间错误重试；回归还覆盖草稿对比度、无主题时的键盘焦点和延迟注册的服务。没有将测试夹具的通过当作个人配置的生效证明。
