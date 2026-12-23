# Extras 0.15.0 · DSH 0.4.0-alpha.1 隔离验收

[发行约束](AMENDMENTS.md) · [上游版本](https://github.com/deepseek-ai/deepseek-harness/tree/e018ed8b99eca2bef24dcd5299146e4e9ab002c4) · [工作区变更](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/upgrade-guide/v0.4.0-alpha.1/workspace-environment/guide.zh.md)

- 基线：Linux x64，Node 24.22.3，npm 11.19.1，Chrome for Testing 156.0.8078.4。官方标签 `dsh-v0.4.0-alpha.1`，实际运行 npm DSH 0.4.0-alpha.1，Cordis 4.2.2-alpha.3、Loader / Include 1.2.2-alpha.3。`npm run host:check` 识别 387 个原生作用域包。
- 在专用工作树与临时目录运行，HOME、DSH_HOME、web profile、XDG、npm 缓存和 TMPDIR 均隔离，使用临时回环端口与离线模型。没有使用版本豁免、生产配置、当前 Web 服务或 npm 发布。
- `agent/request-finish` 只将 error / aborted 送往原有失败逻辑，保留其他监听器。Basic 默认引用近期消息，原始尾部须明确开启；工具配对、未读步骤和当前轮仍受保护。新工作区允许同目录多归属，未挂接时拒绝歧义匹配。原生 Goal 驱动编译入口 SHA-256 未变，仍同时验证版本；时区适配器重新核对客户端资源指纹。

## 复测

使用独立目录按[上一版隔离设置](VALIDATION_0140.md#复测命令)设置环境，`DSH_EXTRAS_REQUIRE_WORKER=1`。旧宿主目录 `OLD` 使用 v0.14.0 的清单和锁文件执行 `npm ci --ignore-scripts --no-audit --no-fund`；`PRIOR` 内合包已按 v0.14.0 发布清单校验。

```bash
npm run typecheck
npm test
npm run build && npm run pack
(cd artifacts && sha256sum -c SHA256SUMS)
npm run test:artifacts
taskset -c 0 node --expose-internals --test test/compute/*.test.ts
probe=(node test/release/upgrade-running-extras.mjs "$PWD" artifacts/dsh-extras-0.15.0.tgz artifacts/dsh-extras-retry-0.15.0.tgz)
for flag in "" --manual-migration; do
  "${probe[@]}" --cold-from "$PRIOR/dsh-extras-0.14.0.tgz" --prior-graph "$OLD" $flag
  "${probe[@]}" --manager-from "$FIXTURE/test.tgz" $flag
done
```

- 先在旧版 rc.4 进程启动已发布 0.14.0 并触发重试，退出后用新 CLI 在同一临时 profile 升级，再从新宿主启动，验证重试、所有者换代、冲突与首次启用。自动和手动迁移均通过。
- 同宿主退役测试使用隔离夹具而非冒充跨宿主热升级：在临时 `FIXTURE` 解开合包，仅将包版本和生成入口的 `releasedVersion` 改为 `0.15.0-test.1`，重新打包为 `test.tgz`。原生管理器卸载该代、安装未修改的 0.15.0 都返回 `applied`；保存配置与重启后均验证实际重试，两个迁移模式均通过。
- 单核降级 20/20。独立 `git archive` 快照运行 `npm ci --ignore-scripts --no-audit --no-fund`、类型检查、构建、打包，七份归档重建校验一致。合包 SHA-256 `9b0f0f6483e7b894af597a0873f0407ab82fd129487cfd22c08fc1f024638275`，清单 SHA-256 `54b69470e75f70eb2a124515ace7891c8a69cdbf254c468c973dec988656a390`。
- 源套件首轮有一项嵌套预设测试仍假设仅设 `retainTokens` 即可保留原始尾部；改为显式 `retainTail: true`，`npm test` 重跑 1097/1097，零跳过、取消。
- 首轮 `npm run test:artifacts` 98/106，新插件列表不再有 `View …`，任务字段改为 `Name` 和 `Instruction`。更新定位方式而不放宽行为断言，相关浏览器文件 9/9。合包和时区分包分别观察到 16 次 Worker 回包。最终提交 `2d59795` 对同一组归档运行以下四路并发全套：106/106，零跳过、取消。产物来自 `c3d4649`，后续改动仅涉及测试和验收报告。

```bash
export DSH_EXTRAS_ARTIFACT_DIR="$PWD/artifacts"; npm run host:check && node --expose-internals --test --test-concurrency=4 test/artifacts/*.test.{ts,mjs}
```
