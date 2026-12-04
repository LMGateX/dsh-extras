# DSH Extras 0.9.0 / DSH 0.2.3-alpha.3

## 中文

Goal-wait 新增可单独开启的 **「根代理遇到网络安全策略拒绝时阻塞目标」**。默认关闭，不改变现有 goal 或续跑策略。开启后，已验证的根代理若以 `PI_AI_ERROR` 或 `CONTENT_REFUSED` 结束一轮模型请求，且消息以 `cyber_policy:` 开头，当前活跃 goal 会被标记为 **blocked**，不再自动续跑。记录的阻塞原因不包含原始错误。应先处理拒绝原因，再手动恢复 goal。

该保护不回溯；宿主验证完成前的错误、子代理错误和无法识别为上述类型的错误不会触发。设置页会分别显示 goal 续跑和拒绝保护的运行状态。

继续支持确切的官方 npm DSH `0.2.3-alpha.3`，需要 Node.js `^24.22.3 || >=26.13.1`。发布资产为组合包、六个独立功能包和 `SHA256SUMS`。Extras 未发布到 npm。

## English

Goal-wait can now **block an active root goal on a cyber-policy refusal**, stopping automatic continuation. The setting is off by default. Once host and root identity are verified, it matches terminal model failures with code `PI_AI_ERROR` or `CONTENT_REFUSED` and a case-sensitive `cyber_policy:` prefix. The recorded blocked reason omits raw provider text. Address the refusal before resuming manually.

The stop does not apply retroactively, during host verification, to child agents, or to errors whose identifying details are unavailable. Settings report the stop’s runtime status separately from the continuation driver.

The exact official npm DSH `0.2.3-alpha.3` baseline is unchanged; Node.js `^24.22.3 || >=26.13.1` is required. Verify the combined and six standalone GitHub archives with `SHA256SUMS`. No Extras npm publication.
