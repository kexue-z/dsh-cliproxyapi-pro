中文 | [English](../en/pi-sync.md) · [返回 README](../../README.md)

# Pi 的 CPA 目录同步扩展

这是独立的 Pi 扩展。它和 DSH CPA Pro 共用目录解析规则。已用 Pi 1.12.0 的内存模型注册表及 `@router-for-me/pi-cliproxyapi-provider` 1.5.3 的接口验证。需要先在 Pi 中配置好该提供方，保留原提供方及其 Fast、传输和登录设置。

## 启用与停用

1. 等 Pi 任务结束，关闭需要更新的 Pi 会话。将压缩包中的整个 `pi-cpa-sync` 目录解压到 `~/.pi/agent/extensions/`，确认入口为 `~/.pi/agent/extensions/pi-cpa-sync/index.js`。不要单独复制入口文件。
2. 如果之前手动固定过窗口，先备份 `~/.pi/agent/models.json`。在 `providers.<提供方>.modelOverrides` 中，仅移除希望跟随上游的 `contextWindow`、`maxTokens` 或 `thinkingLevelMap`。删掉因此变空的模型项、覆盖表和提供方配置。保留其余设置。若文件仅包含这些覆盖，可以将它改名备份。扩展不会自行修改文件。
3. 正常启动 Pi。会话开始约 3 秒后首次检查，之后每 5 分钟同步。忙碌时延后 15 秒再检查。要停用时，在 Pi 关闭后将该扩展目录移出 `extensions`。无需更改 DSH。

## 目录与优先级

扩展只读取 Pi 已注册的 `cliproxyapi-codex-responses` 提供方，沿用该提供方的认证和地址。只请求同一 CPA 的 `/v1/models?client_version=pi` 和 `/v1/models`，不跟随重定向。普通目录按完整 ID 补缺。Pi 和 DSH 各自的本地覆盖优先。

- 对有 Codex 能力且归属明确的无前缀 GPT、归属 Anthropic 的 Claude，使用增强记录中更大的 `max_context_window`。其他模型优先用 `context_window`。如需降低这两类模型的上限，请同时检查两个字段。
- 请在 CPA 明确填写 `max_tokens`、`supported_reasoning_levels`、`default_reasoning_level` 和 `input_modalities`。未给上限时，Pi 采用提供方的回退值（上下文 128000、输出 16384，输出须小于窗口）。DSH 可能用精确匹配的在线资料补缺，回退值会不同。
- Pi 1.12.0 的普通思考等级最高为 `max`。若目录同时列出 `max` 和 `ultra`，保留 `max`；若只有 `ultra` 作为最高档，选择 `max` 时发送 `ultra`。现有会话的强度仍有效时保留。强度撤下时优先采用目录里仍可用的默认档。
- 扩展只更新内存中的聊天模型目录和当前同名模型。不会替用户切换到另一个模型。空目录、请求失败或普通目录获取不全时保留旧目录。模型消失时检查 CPA 渠道和别名。原 Pi 提供方仍管理磁盘缓存、费用和加速名单。新模型的费用和 Fast 资格可通过原提供方的 `/cliproxyapi-refresh` 更新。

从源码构建时，在仓库根目录运行 `node scripts/build-pi-sync.mjs <全新输出目录>`，再打包该目录。扩展不随 DSH 的 npm 包一起安装。
