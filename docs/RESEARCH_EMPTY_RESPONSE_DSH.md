# 仅从 DSH 侧处理 `EMPTY_RESPONSE`：重试、终帧与 Goal

**结论：在现有 LOOP + 内置 pi-ai 路由上，未发现官方插件接口能只给下一次重试追加模型可见文本、且不进入历史。** 可改的是请求头；可刷新的是写入历史的上下文。现有归一化流也无法还原仅存在于 Responses 终帧的正文。建议保留原生有限重试与错误停机，先补客户端观测。

范围：本机 CLI `@deepseek-ai/dsh/package.json:2–4` 为 `0.3.0-rc.4`。下文 `X/src/...` 指从 CLI 解析的 `@deepseek-ai/dsh-X` 包；`SDK/` 指其 `llm-pi-ai` 实际解析的 `@earendil-works/pi-ai` **1.10.0**（`SDK/package.json:2–3`，不是 `llm-pi-ai/package.json:56` 的范围下限）。未访问真实会话、配置、GUI 或网络。

## 1. 已证：何时能干预一次重试

- [Extras 分类器](../src/modules/retry/index.ts#L78-L110) 把无可见内容的正常 `stop` 改判为失败。LOOP 先存 `assistant/attempt`，再问 `agent/request-error`；只接受 `retry` 或不处理，没有替换 messages 的返回值（`agent-loop/src/agent.ts:523–546`；`agent/src/runtime-types.ts:149,375–390`）。
- 默认 normal 对 `EMPTY_RESPONSE` 最多重试 5 次。`llm/retry` 表示**排定**，可取消等待后才写 `llm/retry-started` 并返回 `retry`。耗尽会委托下游，没人接才终止；不要自己再返回额外的 `retry`（`llm-retry/README.md:50–58`、`src/index.ts:185–222`；[MOD-2](ACCEPTANCE.md#L56)）。
- `agent/pre-step` 不重跑。每次尝试都刷新 `systemPrompt.context`；变化会追加 `user/message`，撤掉贡献也可能再生成替代快照，不会删掉旧记录。**仅重试时触发 ≠ 仅该请求可见**（`agent-loop/README.md:101,161`、`src/agent.ts:429–461`）。
- [离线标记实验](../test/modules/retry/empty-response-diagnosis.test.ts#L38-L64) 用前置监听器 `await next()` 后检查失败码、`retry` 与取消信号，第二次请求确实变化。它用整轮 `signal` 做键，并非一次性消费；也不能仅凭 `retry` 认定一定由原生策略批准。成功条件由 mock 人为设定，不能推断真实恢复率。
- [配套 Responses 请求体实验](../test/modules/retry/empty-response-wire.test.ts#L20-L99) 用离线 fetch 替身验证：第 4 次原生重试保留工具输出并追加一条快照，第 5 次沿用不重复追加；持续为空仍然耗尽，工具只执行一次。下一人类轮同时带历史标记和清除快照，印证不能无痕撤回。

## 2. 已证：请求扩展的边界

| 接口 | 能力与限制 | 安装包依据 |
| --- | --- | --- |
| `agent/request` | 已弃用；只提议配置，不得改消息。步内更换 provider、model 或 reasoning effort 会报错。 | `agent/src/runtime-types.ts:359–374`；`agent-loop/src/agent.ts:608–627` |
| `llm/stream` | LOOP 从会话派生并冻结请求；只能读、包装流或短路自供 chunks。`next()` 无替换参数，闭包仍分派原请求。另起调用不等价于修改本次已准备的请求。 | `agent-loop/src/agent.ts:709–725`；`llm/src/index.ts:65–78,1169–1178` |
| `llm-pi-ai/request-headers` | 同步修改独立 `Headers` 并调用 `next()`；只给 provider、model、baseURL、可选 sessionId/purpose，没有消息、步号或重试序号。可带非敏感关联标识，不是提示词刷新。 | `llm-pi-ai/src/index.ts:125–140`、`src/adapter.ts:269–287` |
| `piAiProviders.register` | 注册路由配置；显式协议从固定表选择，不是注册任意流处理器。 | `llm-pi-ai/src/registry.ts:39–47`、`src/provider.ts:48–64,173–191` |
| SDK `onPayload` / `fetch` | SDK 自身可替换请求体、注入 HTTP 实现；内置 DSH 适配器没有传入这两个选项。它设 `maxRetries: 0`，自己消费 `onResponse`，后者只有 HTTP 状态和头，不含 SSE。 | `SDK/dist/types.d.ts:44–76`、`dist/api/simple-options.js:40–47`、`dist/api/openai-responses.js:139–158,196–199`；`llm-pi-ai/src/adapter.ts:156–172,518–530` |

## 3. 已证：哪些正文能看到

- `SDK/dist/api/openai-responses-shared.js:653–680` 在 `response.output_item.done` 从 `item.content` 写正文与签名；`:492–542,711–713` 在终帧读取状态、用量并从 `response.output` 补 reasoning 签名，**不补 message 正文**。
- `llm-pi-ai/src/stream.ts:24–32,262–274,322–331` 仅向 DSH 给出归一化文本、用量、结束原因及重放状态等，未保留独立 reasoning token 计数。`agent/assistant-stream` 也在这层之后（`agent-loop/src/agent.ts:462–479`）。
- 本次隔离 HOME、禁用真实 fetch，运行 [离线三测](../test/modules/retry/empty-response-diagnosis.test.ts#L8-L141) **3/3 通过**。空 item-done 配空或非空终帧均得到带签名的空失败；故仅凭此流不能判断是否有可补的正文。[先前样本](EMPTY_RESPONSE_DIAGNOSIS.md#L7-L18) 不能证明终帧非空或缓存致错。

## 4. 已证：Goal 的失败边界

- 无下游恢复时，非取消失败先发 `agent/error`，随后才写 `turn/end`（`agent-loop/src/agent.ts:263–268,385–410,541–545`）。原生与 [Extras 替代驱动](../src/modules/goal-wait/driver/native-driver.ts#L303-L307) 均停自动续跑；`disarm` 不改持久阶段或 revision（`goal-round-driver/src/index.ts:124–129,262–265`；`goal/src/index.ts:285–297`）。
- 人工确认已产生的工具副作用和剩余轮数；若仍 `active / disarmed`，可先选可用路由，再 `/goal resume`。命令带当前引用，服务校验版本、阶段、额度；驱动按下一轮 `followup` 调度，**不是原失败请求的精确重放**（`command-goal/src/index.ts:169–171`；`goal/src/index.ts:366–385`；`goal-round-driver/src/index.ts:182–208`）。
- 不在错误回调自动 rearm：错误也可能来自持久化，不能把所有停机当成本插件持有的暂停。原生明确要求异常后人工授权（`goal-round-driver/README.md:73,129`；[Extras 合约](SPEC.md#L53-L55)）。

## 5. 推断与建议（未实现）

针对本次[分步统计](EMPTY_RESPONSE_DIAGNOSIS.md#where-to-spend-a-bounded-retry-experiment)，若只改 Extras，优先验证**第 4 次原生重试前一次性刷新**，而非改 Goal 驱动。前 3 次原样重试已挽回 26/42 步；剩余 16 步基线仍有 3 步自行恢复。只比较到达该阈值的请求链，按链分组比较刷新与不刷新，记录同一步恢复数、耗尽数、延迟和缓存开销。样本仅来自一条会话，不把 3/16 当成跨模型的固定成功率。

可选实验只对指定 provider 的普通对话开启。连续 4 次空响应、同一条 normal 策略重试链的第 4 次 `llm/retry-started` 已确认且没有取消，才采样一次 UTC 时间，注明仅描述该 turn/step 的重试，不伪装成人类指令。第 5 次沿用同一值；下一步撤除本条贡献。若动态上下文受抑制则跳过，不强制恢复。该设计不承诺零历史，也不保证再次生成有正文。

1. **若必须零历史改动**：先做只读统计或人工切换路由。若需判定终帧，在客户端适配器解析前观测；可向 DSH 提议专用钩子，或在独立 provider 名下用 `ctx.llm.registerAdapter` 自管 HTTP 解析（`llm/src/index.ts:184–190,375–399`，重复路由拒绝，须保留归属头）。后者不是给内置路由打补丁，也不应偷偷改写模型输入。
2. **先观测再补文**：只记关联标识、状态、delta/item/终帧文本长度与工具数，不存内容或头。只有验证终帧独有有效正文后才考虑在解析层按 item 去重补全；不从空白推造成功，不用未定稿工具调用。不开全局 fetch 拦截。
3. **若明确接受历史追加**：才考虑同一步连续空响应后最多一次上下文刷新，按 agent/turn/step 及原生重试事件限定，排除辅助调用、取消及卸载。保持原生预算，离线验证后再评估恢复率、费用和后续历史影响。
