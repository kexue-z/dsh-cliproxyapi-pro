中文 | [English](../en/reference.md) · [返回 README](../../README.md)

# 斜杠命令与 HTTP 接口

除了默认关闭的生成工具 `generate_media`（见 [生图与生视频](media.md)），本插件不注册 Agent 工具，不占用模型上下文。账号与模型在 **设置** → **CLIProxyAPI** 页管理，也可以用下面的斜杠命令查看和刷新。

### 斜杠命令

- `/persistent [on|off|status]`：切换、开启、关闭或查询当前会话和模型的持续模式，可能增加额度消耗。
- `/fast`、`/ultrafast`：切换当前 CPA 账号和模型的[请求速度](accounts-and-models.md)，重复当前命令恢复标准。加速可能消耗更多额度。

- `/cpa-status`：显示所有账号的状态（含识别出的生图 / 生视频模型数量）。
- `/cpa-refresh`：立即刷新所有账号（也会探测停用账号的模型列表）。
- `/cpa-image [-m 模型] [--aspect 比例] [-n 1-4] 提示词`：生成图片；附带图片时改图。见 [生成图片](media.md#生成图片cpa-image)。
- `/cpa-video [-m 模型] [--aspect 比例] [-s 1-15] [-r 480p|720p] 提示词`：生成视频；可附带一张首帧图。提交后无法取消。见 [生成视频](media.md#生成视频cpa-video)。
- `/cpa-video-status`：列出本会话的视频任务。
- `/cpa-video-edit [--video 路径 | --url 链接 | --from 命令id] [-m 模型] 修改说明`、`/cpa-video-extend [同上] [-s 2-10] 接下来的内容`：编辑 / 延长任意 MP4（可附带视频文件）。见 [编辑 / 延长视频](media.md#编辑--延长视频cpa-video-editcpa-video-extend)。

`/cpa-image` 和 `/cpa-video*` 只在「生成」标签的「启用图片和视频生成」打开时存在。

### HTTP 接口

供设置面板使用，需要 DSH Web 会话的认证；POST 只接受来自本机或受信任主机的同源请求。

| 方法 | 路径 | 请求体 | 说明 |
|---|---|---|---|
| GET | `/api/dsh-cliproxyapi/codex?provider=&model=&sessionId=` | — | `{ ok, codex }`：当前账号、模型、`transport`（`auto` / `websocket` / `websocket-cached` / `sse`）、档位 `tier`、后端接口 `backend`、持续模式支持与状态、`scope`，以及可选的 `lastTransport`（仅内存的最近一轮链路，见表后说明）；不可用时 `codex` 为空 |
| POST | `/api/dsh-cliproxyapi/codex/save` | `{ provider, model, scope, sessionId?, tier?, backend?, transport? }` 或 `{ provider, model, scope, sessionId, persistent }` | `transport` 取 `auto`（默认，省略则不改动当前值）/ `websocket` / `websocket-cached` / `sse`，并与 `standard` / `priority` / `ultrafast` 档位及后端开关独立保存。`persistent: boolean` 须带有效 `sessionId` **单独提交**，不与 `transport`、`tier` 或 `backend` 混传；混传、非法值、不支持项或过期 `scope` 返回 400，成功返回 `{ ok: true, codex }` |
| GET | `/api/dsh-cliproxyapi/status` | — | `{ ok, global, accounts[] }`。`global` 含 `onlineModelInfo`、`sidebarQuota` 和在线资料状态 `modelInfo`（`state`：`off` / `idle` / `loading` / `ready` / `partial` / `error`，以及各来源的型号数、下载时间和错误）；每个账号含 `recommendedModels`、带理由的 `recommendations[]`（`id`、`line`、`family`、`released?`、`source`：`online` / `catalog` / `name`）和针对已保存勾选的 `suggestions`（`upgrades[]`、`missing[]`、`retired[]`）。不触发在线资料下载 |
| POST | `/api/dsh-cliproxyapi/refresh` | `{ accountId? }` | 刷新一个或全部账号 |
| POST | `/api/dsh-cliproxyapi/save` | `{ accountId?, …账号字段, apiKey?, clearApiKey?, refreshIntervalSeconds?, probeTimeoutMs?, onlineModelInfo?, sidebarQuota?, quotaRefreshMinutes? }` | 保存账号（缺省为第一个）；只有全局字段时只保存全局设置。账号字段包括布尔 `sanitizePrompt` 与字符串 `sanitizePromptReplacement`（提示词净化及其替换文本，见 [功能详解](accounts-and-models.md#提示词净化兼容性)），以及布尔 `repairToolNames`（修正工具名，默认关闭，见 [功能详解](accounts-and-models.md#修正工具名兼容性)）。`onlineModelInfo` 改变时立即开始（或停止使用）在线模型资料并重新同步所有账号；`sidebarQuota` 只控制侧边栏额度入口；`quotaRefreshMinutes` 是额度定时刷新间隔（分钟，`0` 关闭或 30–1440，无效值按 180） |
| POST | `/api/dsh-cliproxyapi/accounts/add` | 账号字段（可选） | 新增账号，默认停用；返回 `createdId` |
| POST | `/api/dsh-cliproxyapi/accounts/remove` | `{ accountId }` | 删除账号及其路由 |
| POST | `/api/dsh-cliproxyapi/accounts/test` | `{ accountId?, baseURL?, apiKey? }` | 用未保存的地址和密钥测试连接，不保存、不写路由；`apiKey` 留空时用该账号已保存的密钥；不返回密钥 |
| GET | `/api/dsh-cliproxyapi/updates/status` | — | 只读更新状态，不主动联网检查 |
| POST | `/api/dsh-cliproxyapi/updates/check` | `{}` | 主动检查所选通道与区域；手动检查不触发自动下载 |
| POST | `/api/dsh-cliproxyapi/updates/save` | `{ autoCheck?, autoDownload?, autoInstall?, channel?, region? }` | 只保存这五项更新设置，与账号配置独立 |
| POST | `/api/dsh-cliproxyapi/updates/download` | `{ version }` | 下载最近一次检查确认的新版本，完成校验后保存离线包；不安装 |
| GET | `/api/dsh-cliproxyapi/quota/status` | — | `{ ok, quota }`：缓存的额度快照（`quota.sidebar` 为全局 `sidebarQuota` 开关，`accounts[].pickerModels[].defaultEffort` 为可选的 Claude 目录默认档）；仅未暂停、距上次全量查询已超过 `quotaRefreshMinutes`（±10%）的账号在后台刷新（为 0 时只读取从未查询过的账号一次）；账号与凭证的 `autoRefreshPaused` 表示失败暂停；账号的 `cooldownUntil` 表示在此时间前手动刷新会被忽略 |
| POST | `/api/dsh-cliproxyapi/quota/refresh` | `{ accountId? }` | 开始刷新并立即返回；指定账号会重试其暂停查询，未指定时跳过暂停项；同一账号任何一次查询后 2 分钟内不再执行，此时直接返回快照；正在刷新时 `refreshing` 为真 |
| POST | `/api/dsh-cliproxyapi/quota/save` | `{ accountId, managementKey?, clear? }` | 保存或清除该账号的管理密钥，并开始刷新额度；响应不含密钥 |
| GET | `/api/dsh-cliproxyapi/media/status` | — | `{ ok, media }`：生成设置与每个账号识别出的生图 / 生视频模型；不联网 |
| POST | `/api/dsh-cliproxyapi/media/save` | `{ enabled? }`、全局字段（如 `agentTool`、`outputDir`），或 `{ account: { accountId, disabledModels?, kindOverrides? } }` | `enabled` 打开 / 关闭生成总开关（随即注册或移除生成命令和 agent 工具）；保存某账号关闭的生成模型（整表替换）或类型覆盖（按模型合并，`null` 表示恢复自动识别）；类型变化时重新同步该账号并在响应中附带 `status`。无效值返回 400 和错误码，如 `invalid-enabled`、`invalid-account`、`invalid-kind` |
| POST | `/api/dsh-cliproxyapi/media/diagnose` | `{ accountId }` | 只读诊断（见 [生图与生视频](media.md)），返回 `{ ok, diagnostic }`，不含 Key |
| GET | `/api/dsh-cliproxyapi/media/session?sessionId=` | — | `{ ok, session }`：可选的生图 / 生视频模型、当前选择及其来源（`session` / `last` / `only`）、本会话最近生成的文件（只有文件名和 id，不含路径）；`pendingConfirmations` 仅列出缺少原生提问服务时、属于这个确切会话的待确认项 `{ commandId, kind, en, zh, expiresAt }`，原生提问不在其中；不联网 |
| POST | `/api/dsh-cliproxyapi/media/session/save` | `{ sessionId?, kind: "image" \| "video", ref }` | 为会话选择模型（`ref` 为 `账号id/模型id`，`null` 清除本会话的选择），并记为上一次选择；不在可选列表里的模型返回 400 `invalid-model`。也可以只传 `{ sessionId, videoConfirm?, imageConfirm?, videoBudget? }`（`ask` / `auto` / `inherit`，上限为 `{ mode: "limited", seconds }` / `{ mode: "unlimited" }` / `inherit`）修改本会话的 agent 生成设置 |
| POST | `/api/dsh-cliproxyapi/media/confirm` | `{ sessionId, commandId, allow }` | 仅回答缺少原生提问服务时、输入框旁兼容确认区中的 `generate_media` 确认（每 2 秒读取 `media/session`）；不用于原生提问，与执行审批权限无关。只有该确认所属的确切根会话能回答，已回答或已过期返回 400 `confirm-expired` |
| GET | `/api/dsh-cliproxyapi/media/file?sessionId=&id=` | — | 返回插件为该会话记录过的生成文件；其他文件或其他会话一律 404。视频以流的形式返回，支持单个 `Range` 区间（206），便于播放器拖动 |
| GET | `/api/dsh-cliproxyapi/media/command?sessionId=&commandId=` | — | `{ ok, run, files }`：该会话中某次命令的生成记录（状态 `running` / `done` / `error`、模型、提示词、比例、张数、参考图数量、起止时间、保存目录的显示名、错误代码和摘要）和生成的文件（id、文件名和完整路径，以及保存目录 `folderPath`、Host 的文件管理器类型 `desktop`：`explorer` / `finder` / `filemanager`），供对话里的命令行显示和打开文件；视频记录另有时长、分辨率、请求 id、方式 `mode`（`text` / `first-frame` / `reference` / `first-last` / `last-frame` / `edit` / `extend`）和来源命令 id；还能编辑 / 延长时附带 `actions: { edit, extend, expiresAt }`（不含链接）；进行中时附带阶段 `phase`（`submitting` / `queued` / `running` / `downloading`）和 CPA 返回的进度 `progress`；记录为进行中、但当前没有对应后台任务的（插件重载或崩溃）报告为 `interrupted` |

`status` 返回的模型 `discovered.contextSource` 和 `outputSource` 分别表示上下文窗口和最大输出的探测来源：`catalog`（CPA 增强目录）、`listing`（同模型普通目录）、`online`（在线补缺）或 `default`（默认值）。可选的 `maxContextWindow` 表示目录提供的上限，手动设置另见 `override`。 可选的 `catalogDefaultWindow` 记录启用 扩展窗口前的目录默认值。 `referenceContextWindow` 是可选的在线参考窗口，不写入路由。

可选的 `codex.defaultEffort` 表示没有 DSH 默认档时可使用的目录默认档。`lastTransport.reportedTier` 仅显示回包中可识别的服务档位。`lastTransport.reasoningTokens` 是回包报告的非负整数，包含明确报告的零。未报告时分别省略，不根据请求档位或输出长度推算。

`requestedTier` 仅在显式请求加速时出现。`requestedEffort` 包含最近的行内等级更新。`reportedEffort` 取自回包的 `reasoning.effort`。`sentItems` 和 `totalItems` 分别统计最后一次发送的输入项和完整输入项，失效恢复后按全量计算。

`codex.lastTransport`（可选字段）形如 `{ protocol, reused, incremental, retries, fallback?, recovered?, requestedTier?, reportedTier?, requestedEffort?, reportedEffort?, sentItems?, totalItems?, reasoningTokens? }`：`protocol` 为本轮实际协议（`"websocket"` 或 `"sse"`）；`reused`（布尔值）表示是否复用了已有连接（`false` 为新建连接）；`incremental`（布尔值）表示是否使用增量续接（`false` 为全量输入）；`retries` 为非负整数重试/恢复次数（未重试为 `0`）；`fallback` 仅在降级到同端点 SSE 时出现，取 `"unsupported"`（上游不支持 WS 握手）/ `"network"`（网络异常）/ `"timeout"`（连接超时）/ `"unavailable"`（服务不可用）；`recovered` 为 `true` 表示本轮在明确 `previous_response_not_found` 或连接到期（且尚未输出）后，重建并以全量输入恢复成功。`lastTransport` 按会话（`sessionId`）与账号/模型作用域隔离、**仅保存在内存中**（不写入 `state.json`），该作用域没有记录时省略该字段，插件重载或重启 DSH 后清空；`transport` 偏好本身则与速度、接口一样按账号与模型持久保存。各传输方式与降级/重放边界详见 [功能详解](accounts-and-models.md)。

更新接口的操作响应采用 `{ ok, update }`，状态包含 `currentVersion`、`latestVersion`、`available`、`channel`、`region`、`effectiveRegion`、`autoCheck`、`autoDownload`、`autoInstall`、`checking`、`downloading`、`lastCheckedAt`、`error` / `errorCode`、`blockedReason`、`downloadedVersion`、`downloadPath` 与 `upgradeCommand`。未检查或未下载的相关字段为 `null`。`channel` 为 `stable` / `beta` / `dev`，`region` 为 `auto` / `global` / `cn`；`effectiveRegion` 为本次成功检查使用的 `global` / `cn`（此前为 `null`）。

失败用顶层 `errorCode` 或 `update.errorCode` 表达，不能只凭 HTTP 状态或 `ok` 判断操作成功；常见值包括 `network-error`、`invalid-metadata`、`channel-unavailable`、`integrity-error`、`invalid-package`、`storage-error`、`busy`、`stale-version`、`service-unavailable`、`forbidden-origin` 与 `disposed`。更新 POST 仍然依赖宿主的会话鉴权与可信主机策略：请求带 `Origin` 时必须属于当前监听的同一 authority（按 `Origin` 自身协议比较主机与端口，与宿主规则一致），否则返回 `forbidden-origin`；桌面端桥接请求可能不带 `Origin`，此时只要通过宿主会话鉴权即可执行，未认证请求仍会在到达路由前被拒绝。普通未认证 `curl` 不能调用这些接口。
