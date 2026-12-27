# Extras 0.16.1 · DSH 0.4.0-rc.1 隔离验收

[发行约束](AMENDMENTS.md) · [官方标签](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc) · [与上一基线对比](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.4.0-alpha.2...dsh-v0.4.0-rc.1)

## 基线与接口

- 独立 worktree 从 `v0.16.0`（`f2039be`）开始。拉取官方 `0.4.0-alpha.2`、`0.4.0-alpha.3`、`0.4.0-rc.1` 三个标签，逐段对照；RC 指向 `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`。实际执行使用 npm 发布的 RC，不用标签重编译结果替代。Linux x64，Node 24.22.3、npm 11.19.1、Chrome for Testing 156.0.8078.4。
- 锁中 382 个 `@deepseek-ai/dsh*` 包均为 `0.4.0-rc.1`；宿主预检核验当前平台的 392 个原生作用域包。Cordis 4.3.0，Loader / Include 1.3.0，Schemastery 3.21.0，Cosmokit 1.11.0。旧锁直接重解会让 alpha 与 RC 的 Cordis peer 冲突；在临时副本中整体重解该作用域，保留其他依赖的版本，不使用强制或忽略 peer 的方式生成锁。
- 独立下载 [Goal 驱动](../src/modules/goal-wait/driver/provenance.json)，比对标签、npm 包和实际入口。驱动、提示词、生命周期坐标以及 Cordis、Loader、Include、ConfigEditor、Tools、PTC 注册表入口与前一基线一致。发布包引导图标记 `ffc697b` 不等同于 Git 标签。按实际 [Web 资源](../src/modules/host-timezone/NOTICE.txt) 核验：会话与连接脚本不变，日程脚本中保留规则的 CSS 选择器改变，默认时区函数与替换锚点未变；只更新有变化的资源指纹。
- 对照 [Basic 摘要](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/compaction/compaction-basic/src/summarizer.ts#L217-L232) 和 npm 同名源文件。无匹配规则时，同一提供方和模型使用最近已路由请求的受支持档位；换模型或档位不支持时，原生不复制该值。启用固定规则观察到 `high`，关闭参与和禁用模块后均恢复原生 `low`。保留显式继承、原生校验、普通请求及事务边界。
- 复核 [Agent 创建](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/upgrade-guide/v0.4.0-alpha.2/agent-loop-create/guide.zh.md)、[首轮 fork](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/upgrade-guide/v0.4.0-alpha.2/subagent-fork-step/guide.zh.md)、[PTC](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/upgrade-guide/v0.4.0-alpha.2/ptc-remove-execution-mode/guide.zh.md)，保留 `agents.create`、开放轮次与 scoped REPL 验证。对照 [LLM 类型合并](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/upgrade-guide/v0.4.0-alpha.3/llm-type-map-declarations/guide.zh.md)、[正文宽度](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/upgrade-guide/v0.4.0-alpha.2/transcript-width-variables/guide.zh.md)、计时器、团队默认值和工作区会话停止指南，插件未使用相关旧声明、变量、服务键或事件形状。未使用 Forge、会话搜索、Workspace Files、CUA 构建、滚动标记或自定义 Web 命令、输入候选组合，不做相应配置迁移。

## 隔离与复测

按[隔离环境设置](VALIDATION_0140.md#复测命令)使用短路径的临时 HOME、DSH_HOME、web 配置档、XDG、TMPDIR、npm 缓存和临时回环端口，清除在用宿主定位变量。指定 `DSH_EXTRAS_CHROMIUM`、`DSH_TELEMETRY_DISABLED=1` 和 `DSH_EXTRAS_REQUIRE_WORKER=1`。使用离线模型夹具，不代表线上模型请求。未连接在用 GUI，未修改本机 DSH 或个人配置档。没有版本豁免、GitHub Actions 或 npm 发布。

```bash
npm ci --ignore-scripts --no-audit --no-fund --engine-strict
npm run typecheck && npm ls --all --json > "$p/tree.json"
npm test
taskset -c 0 node --expose-internals --test test/compute/*.test.ts
npm run build && npm run pack
mkdir "$p/release"
cp artifacts/*-0.16.1.tgz artifacts/SHA256SUMS "$p/release/"
export DSH_EXTRAS_ARTIFACT_DIR="$p/release" DSH_EXTRAS_NATIVE_UI_SCREENSHOTS="$p/screens"
(cd "$p/release" && sha256sum -c SHA256SUMS)
npm run host:check && node --expose-internals --test --test-concurrency=4 test/artifacts/*.test.{ts,mjs}
node --expose-internals --test --test-concurrency=3 test/integration/native-compaction-reasoning.test.ts test/host-timezone/*.test.ts test/artifacts/packages.test.mjs
```

## 升级

- `PRIOR` 为从 GitHub 下载并用原始清单验证的 0.16.0 合包（SHA-256 `f956e9ea5bb2a8eff0bf97b413d8a55b5acfbcc8e09ddb38d0fb20ab4b6c2479`）所在目录，`OLD` 用该标签的清单和锁执行 `npm ci --ignore-scripts --no-audit --no-fund`。旧包不能在 RC 上热启用。启动旧 alpha.2 宿主，停机，再在同一临时配置档升级至候选包和 RC。两端都触发一次原生 `EMPTY_RESPONSE` 重试并成功返回。另测运行与磁盘版本不一致、保存配置、禁用、首次启用及竞争分包。
- 环境自带 pnpm 11.8.0 完成了前后宿主切换，但追加离线分包时被两项新依赖的 24 小时等待期拦截。仅在临时目录准备[上游指定版本](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/package.json) `pnpm@11.28.5` 并置于探针 PATH 首位，重新执行两种跨宿主模式均通过。没有放宽供应链策略。遇到 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` 应等待相关依赖满足本地策略再试。
- 同宿主测试单独解开候选合包，仅将清单版本及生成入口的 `releasedVersion` 改为 `0.16.1-test.1`，重打包为临时 `FIXTURE/test.tgz`，不发布。两种模式的原生管理器移除夹具及安装原候选包均返回 `applied`，保存与重启后重试均有效。

```bash
probe=(node test/release/upgrade-running-extras.mjs "$PWD" "$p/release/dsh-extras-0.16.1.tgz" "$p/release/dsh-extras-retry-0.16.1.tgz")
for flag in '' --manual-migration; do
  "${probe[@]}" --cold-from "$PRIOR/dsh-extras-0.16.0.tgz" --prior-graph "$OLD" $flag
  "${probe[@]}" --manager-from "$FIXTURE/test.tgz" $flag
done
```

## 结果

- 类型检查及依赖树检查通过；源码套件 1137/1137、打包套件 106/106、单核计算 20/20。审查后单独复跑所有受影响的原生压缩、时区与归档用例 118/118。均无失败、跳过或取消；重复用例不累计。
- 七份真实归档通过独立消费、公共声明、配置和原生 CLI 安装检查；六个分包可共存。RC 的 `evaluatePluginCompatibility` 接受每份清单，拒绝 0.4.0-alpha.2、alpha.3、rc.2 和 0.4.0 正式版。
- 实际临时 Web 与 Chromium 验证合包中文深色、英文浅色和 390 px 窄屏，分包设置保存、旧配置迁移、重载与禁用。合包和时区分包各收到 16 次真实 Worker 回包；验证新会话和子代理请求、日程默认时区、禁用恢复以及过期页面拒绝。
- 对实现提交 `fcc7fefa5c8363cf4215933958d0d63a96350819` 使用 `git archive` 建立独立副本，空依赖目录执行 `npm ci --offline --ignore-scripts --engine-strict --no-audit --no-fund`、类型检查、构建、打包。七个归档及清单分别用 `cmp` 比对，字节完全相同。合包 SHA-256 `8cae1e1175508a35220bfca16496ea59b6abd163f02c5568f8908d0a27897f1f`，SHA256SUMS 的 SHA-256 `552dee1476fee1dbbd830bbcab4115dfdbe5bf8366cb606ad9ea6f2c3f8d3dbd`。之后仅调整测试与验收文档，打包输入未改动。

## Standards

规范审查指出 REASON-3 的取证缺口：同路由 `inherit` 即使未经过 Extras 也能通过。已在 `9b3852a` 增强断言。另有两项非阻断建议：集中版本常量和复用 `/compact` 事务断言；本次保留既有模块边界，复用测试策略与摘要路由。

## Spec

需求审查独立指出同一缺口，未发现越界功能。已用不同模型验证手动、溢出及多预设继承；模型切换保留原有对照并增加 `fixed`；工具与公开范围验证与普通请求不同的摘要档位。仍检查事件、替换代次、调用次数和会话身份。打包测试也用跨模型继承，不把原生同路由默认值当作插件接管的证据。

规范审查 1 项验收缺口、2 项维护建议；需求审查 1 项验收缺口。两者指向的同一验收缺口已修复并复测。
