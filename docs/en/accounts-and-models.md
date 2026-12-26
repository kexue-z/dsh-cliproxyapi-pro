[中文](../zh/accounts-and-models.md) | English · [Back to README](../../README.en.md)

# Features in detail

## CPA reasoning and Codex speed (local development build)

If a catalog probe without a key receives HTTP 401, enabled accounts check the local credential after 2.5 seconds and, if needed, again 5 seconds later. Discovery resumes only when the credential is available. Rejected keys never trigger this check.

For other synchronized CPA models with multiple DSH reasoning choices, open the sliders icon beside the composer. It offers only reasoning and reset, without Persistent, speed or endpoint controls. No management key is required.

Select a synchronized CPA Codex model on OpenAI Responses. Open the composer bolt without changing speed. Use Tab, Enter or Space, and Escape to dismiss.

- **Reasoning**: drag to preview levels offered by the DSH session, release to apply the nearest level or cancel without saving. Arrow keys move one step, Home / End jump to the extremes, and the top-right button restores the model default. The slider hides without multiple levels and respects reduced motion.
- **Speed**: the top-left bolt toggles Standard and Fast or opens a chooser for three speeds. `/fast` and `/ultrafast` return to Standard when repeated. Use the button if another plugin owns the command name.

- Standard adds no `service_tier`. Fast requests `priority`; Ultra Fast requests `ultrafast`. Higher speeds may use more credits. The badge shows the requested tier, not upstream acceptance. Reasoning effort is independent.
- Expand **Endpoint** for **Use Codex backend**, off by default. Turn it on for `/backend-api/codex/responses` on the same CPA, off for `/v1/responses`. Both reuse CPA credentials and the reverse proxy prefix, never a direct ChatGPT login. Enter the root, `/v1`, or `/backend-api`.
- Speed, the endpoint switch and transport persist per CPA account, service and model in this DSH profile (with `transport` defaulting to `auto`), across sessions. Sessions on the same account and model share these preferences, while WebSocket connections and incremental continuation state are kept separate per session. Only subsequent chat requests change, not in-flight generations, titles or media jobs. Replacing the key, changing the address or deleting the account clears the choice. Other tabs and commands normally appear within three seconds.
- `/cpa-refresh` reloads `/v1/models?client_version=pi`. Only models with explicit Codex capabilities have a lightning button; paid tiers must be advertised. Ultra Fast also requires `X-CPA-VERSION` identifying the audited 8.1.36 build. Stock CPA normally reports this on management responses only; the plugin observes existing quota listings for the same endpoint (four hours in memory) without extra probes. No version means no third tier.

### ∞ Persistent mode

Click **∞** beside the slider, or drag to it, hold for 650 ms and release when prompted. Moving farther right or vertically outside the panel still counts. Pull back onto the ordinary rail to cancel the hold. Click again to restore the DSH level. `/persistent` toggles and accepts `on`, `off` or `status`. This is off by default, scoped to the current chat and selected CPA account/model, not a separate `/goal`. Re-enable after plugin reload. Speed, endpoint and transport preference remain independently settable (over HTTP, `persistent` is never mixed with `transport`; see the HTTP API table). **May consume substantially more credits.**

The Pi catalog must explicitly offer `persistent` with mode instructions and a turn budget. [CPA's Responses SDK protocol](https://github.com/router-for-me/CLIProxyAPI/blob/v8.1.36/docs/codex-persistent.md) carries the turn's tools, results and steering, with CPA providing time reminders. The 24-hour deadline guides the model; it is neither a runtime guarantee nor a spending cap. DSH retains approvals and cancellation. There is no automatic resubmission, scheduled wake-up or background polling after a final answer.

Persistent and ordinary chats use the same transport choices, support text, image input, function calls and results, and show reported usage. Persistent adds a session identifier. There is no pause queue across restarts or separate tokens-per-second display.

### Transport and incremental continuation (local build)

Verified CPA Codex Responses chat models (the `-responses` models with the bolt entry, **including Standard speed**) offer four transport modes. Expand **Endpoint** in the bolt panel and pick one in the **Transport** select; the default is `auto`. Ordinary non-Codex Responses models keep their existing protocol and are unaffected.

| Value | UI label | Behavior |
|---|---|---|
| `auto` (default) | Auto (WS first, continuation & fallback) | Prefers WebSocket with safe incremental continuation. When the WS handshake is explicitly unsupported (`unsupported`), or fails with a network error (`network`), connection timeout (`timeout`) or unavailability (`unavailable`) that is safe to fall back from, it switches to HTTP SSE on the **same endpoint** and sends full input. |
| `websocket` | WebSocket only (full context) | Uses only WebSocket with full context every turn; no incremental continuation and no fallback to SSE. |
| `websocket-cached` | WebSocket only (continuation) | Uses only WebSocket and attempts incremental continuation; never falls back to SSE. |
| `sse` | SSE only | Uses only HTTP SSE streaming requests with full input; never uses WebSocket. |

- **No automatic replay boundaries**: rejected authentication (such as 401/403), rate limits (such as 429), a request that was sent with an unknown outcome, or failure **after output has started** are never replayed automatically and never fall back to SSE for a resend, avoiding double charges or duplicate execution. On an explicit `previous_response_not_found` or an expired connection with **no output produced yet**, the plugin may rebuild the connection and continuation state and **recover once with full input** (flagged by `recovered`); it does this at most once and reports an error if it still fails rather than retrying indefinitely.
- **Independence and full-input conditions**: transport is independent of both endpoint choices (the `backend` switch between `/v1/responses` and `/backend-api/codex/responses`) and of the speed tier (`tier`); they combine freely. When `auto` falls back to SSE, it stays on the currently selected endpoint and never switches endpoint or contacts another service directly. Connections and incremental continuation state are isolated per session. A configuration change (endpoint, speed, model, address/key or `scope`) or a history mismatch (prefix mismatch, compaction, branching) uses full input instead of incremental continuation.
- **Reasoning prefix preservation (effort updates)**: only when the catalog advertises effort updates (`supports_reasoning_effort_updates`), in an ordinary (non-Persistent) level, with complete same-session history and verifiable per-turn effort records does the plugin insert `configuration_update` before the changed turn, preserving the input prefix. If the upstream has reported a recognized effort in this history, the plugin also sets the top-level `reasoning.effort` to the current choice. Otherwise the initial effort stays at the top level. Otherwise it never guesses past efforts. **No cache or cost guarantee**: neither incremental continuation, connection reuse nor `prompt_cache_key` guarantees upstream cache hits or downstream billing benefits, nor lower cost or credit usage.
- Memory, time and environment messages injected around a prompt share the same effort selection. When history and the catalog allow continuation, the update precedes the first user item of the changed turn.
- Input items sent counts the final transmission against the full input, including messages, tool outputs and control items. This ratio cannot predict token costs. Requested tier and effort refer to that request. Reported values appear only when supplied. A `default` response to a `priority` request leaves Fast unconfirmed.
- **Last request route (memory only)**: **Last request route** under **Endpoint** shows the last turn's actual protocol (WebSocket or SSE), reused or new connection, incremental or full input, retry count, fallback reason (upstream unsupported / network error / timeout / unavailable) and whether an invalidation was recovered. It mirrors `lastTransport` from the API, scoped by session and model scope, and lives **only in memory** (never written to config files): it clears on plugin reload or DSH restart and shows no details until a request has run.

## Discovery and synchronization

The [optional Pi sync extension](pi-sync.md) lets both clients follow the same CPA catalog. Check both clients for pinned windows or reasoning levels. Both catalog requests reject redirects, so configure the final service address.

Codex respects DSH session and route selections. When neither specifies an effort and off is unavailable, the slider and request use a supported catalog default. With no valid default, omit reasoning and let CPA decide. Both endpoints send the output ceiling, which covers reasoning and visible output. Last request details show the tier and reasoning tokens reported by CPA when available.

- The base URL can be local or remote; suffixes such as `/v1`, `/v1/chat/completions` and `/v1/messages` are stripped.
- With an empty URL, the plugin tries, in order: the existing route's URL, the `CLIPROXYAPI_BASE_URL` environment variable, and local `127.0.0.1:8317`.
- The enriched catalog comes from `/v1/models?client_version=pi` (standard OpenAI `data[]` catalogs work too), alongside the plain `/v1/models` catalog: `owned_by` from the plain catalog identifies each model's family and its `type` marks image models. For the **same `id`**, the plain catalog also fills fields missing from the enriched catalog (context window, max output, image input and reasoning levels). Filling only touches absent fields: it never overrides limits stated by the enriched catalog and never widens paid tiers or protocol capabilities.
- Image and video models are never written to chat routes; see [Image and video models](media.md#image-and-video-models-the-generation-tab).
- All accounts refresh on a shared interval (300 s by default); an unchanged catalog writes no settings.

## Model selection

- Search, family chips, All / Checked / Unchecked tabs and bulk selection. **Only checked models appear in the model picker**; an empty selection shows all of them.
- Include / exclude keyword rules filter further.
- An account that has never saved a selection gets the recommended models checked on its first successful probe (see the next section; at most 12), computed from that server's own catalog; **Reset to Recommended** restores that set at any time. Recommended models carry a **Recommended** tag whose ⓘ tip gives the reason.

## Recommendations and suggestions

- **By product line.** A vendor's product lines are judged separately: Claude Opus, Sonnet, Haiku and Fable; GPT sol / terra / luna / astra; Gemini and Gemini Flash; and so on. Each line is represented by its newest model: by release date when one is known, else by the version in the name (`claude-5-fable` and `claude-fable-5` are the same line, and a date suffix is not a version). Among equal versions, a model without suffixes such as `-thinking`, `-fast` or `-1m` and without a prefix such as `devin/` wins.
- **Lines left behind are dropped.** A line whose newest model is more than 180 days older than its family's newest (without dates: whose major version is below the family's newest) is not recommended, for example Gemini 3.1 Pro next to Gemini 4. Models upstream marks as deprecated or past their end date are not recommended either.
- **Flagships only.** With online capability scores (the Artificial Analysis intelligence index as published by OpenRouter), lines are ranked by score and only those reaching 80% of this server's strongest line are kept, at most 12; light lines (such as Haiku, Flash, luna) and unscored niche models fall away. When a line's newest model is not scored yet, the line keeps its best known score. Without scores (online info off, or no download and no cache), the non-light lines of well-known vendors (Claude, GPT, Gemini, Grok, DeepSeek, Qwen, GLM, Kimi, …) are recommended, vendors taking turns, at most 12. Opaque ids such as `model_private_12` are judged by their display name; ids that still name no line are not recommended.
- **At least one per channel.** Every CPA channel the account connects (prefixed models by prefix, such as `devin/`; others by the `owned_by` of `/v1/models`, such as `xai`, `openai`, `antigravity`) that has no model picked yet adds **its own** best model: the highest-scoring line, or without scores the channel's main line (the one with the most models). Other vendors' models relayed by a prefixed channel do not count as its own: the Devin channel's own models are Cognition's SWE series, so `devin/swe-2` is recommended; a Grok channel adds the best Grok. Their ⓘ tip names the channel, and they take places within the 12.
- **Online model info (on by default, shared by all accounts).** When on, the plugin downloads public model data daily from [models.dev](https://models.dev/api.json) and [OpenRouter](https://openrouter.ai/api/v1/models): product lines, release dates, deprecation, end dates, context and output limits, prices and capability scores. **Download only: no account, key, server address or model list is sent**; matching happens locally. The data is cached in `model-info.json`; after a failure the old cache stays in use and the download is retried an hour later; without data, recommendations use the CPA catalog's own dates and versions. Turn it off with the **Online Model Info** switch at the top of the **Models** tab. The first-run selection waits up to about 4 s for online data.
- **Context sources and fill priority.** The context window is resolved in this order: **manual override > CPA enriched catalog (`/v1/models?client_version=pi`) > same-id plain catalog (`/v1/models`) fill > online model info fill > 262144 fallback**. The plain catalog only fills missing fields for the same `id` (context window, max output, image input and reasoning) and never overrides explicit values from the enriched catalog. Only if context window or max output is still missing, and Online Model Info is on, does the value of an **exact online match of the same model** fill it (**window and output only**, never image or reasoning; max output stays capped at 128K and below the context window). If everything is absent the context window falls back to **262144**; a missing max output still defaults to 64000 as adjusted by the next rule. The **Discovered** value under Edit Parameters notes fields that came from online info.
- **Max output always stays below the context window.** DSH reserves the whole max output inside the context window, so when the two are equal no room is left for messages and compaction fails when switching to that model ("leaving no message budget"). A catalog max output that is not below the context window (such as `1048576 / 1048576`) therefore counts as missing and is filled from online info or the default 64000; a value that is still not below the window (including an Edit Parameters override) becomes the default, at most half the window.
- **Suggestions.** The top of the **Models** tab points out: a checked line has a newer model (**Add** or **Replace**), a checked model is not in the server's catalog (**Use** a same-named prefixed model when there is one), or a checked model is deprecated upstream. Suggestions never change the selection by themselves; after a button, **Save & Apply** still makes it take effect.

## Per-model overrides

**Edit Parameters** on a checked model sets its context window, max output, image input, thinking levels (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) and request protocol. Max output must stay below the context window; otherwise the rule above adjusts it.

- **Override the context window manually**: go to **Settings → CLIProxyAPI → the account's Models tab**, click **Edit Parameters** on the model, enter a positive integer in **Context Window (tokens)** (the **Discovered** line below it shows the currently auto-detected window), then click **Save & Apply** at the bottom. Manual overrides beat every automatic source, and the model shows a **Custom** badge.
- **Reset to automatic**: click **Reset to Discovered** in that model's parameter editor (or change the context window back to the discovered value), then click **Save & Apply**. This clears the override and returns to automatic resolution in the order enriched catalog → same-id plain catalog fill → online fill → fallback.
- Automatic discovery uses the larger `max_context_window` from the same enriched record for unprefixed GPT models owned by OpenAI or Codex with explicit Codex capabilities. For example, a 272K or 500K default with an 872K maximum yields 872K in both Settings and routes. Actual capacity depends on the upstream service. Manual overrides take priority.
- Anthropic-owned Claude models also use a larger maximum from the same enriched record. When the CPA default equals the ceiling (e.g. 272K), Settings separately shows a larger exact-match online specification (e.g. 1M) if online information is enabled. Routes retain the CPA value unless manually overridden. For unknown or disabled models, check channel availability and aliases in CPA.
- **Pi footer and private overrides**: DSH (Pi) footer context usage or percentage may already subtract reserved headroom (tokens reserved for the next output or compaction), so it can differ from the raw context window written to the route. Private overrides made directly in Pi/DSH's own model settings **do not sync** into this plugin's account config or **Discovered** values and are not read here; use this plugin's **Edit Parameters** for context values managed by the plugin.
- **No upstream guarantee**: window, output and capability numbers from catalogs or online info are reference values; the context length, output limit and billing rules upstream actually accepts are up to the upstream and are not guaranteed here.

## Multiple accounts

- Each account writes its own set of routes: the first account uses `cli-proxy` / `cli-proxy-responses` / `cli-proxy-messages` / `cli-proxy-gemini`, later ones `cli-proxy-2*`, `cli-proxy-3*`, …; credential refs are `CLI_PROXY_API_KEY`, `CLI_PROXY_API_KEY_2`, …. The model picker groups models by account name.
- **Disabling** an account keeps its settings but removes its routes, so its models leave the picker; other accounts are unaffected.
- **New** accounts: **+ Add Account** first tests the entered URL and key and creates an enabled account only when that works; **Add Anyway (Disabled)** is also offered.
- Each account page has **Connection / Models / Generation / Quota** tabs under one shared account bar. Next to the account title are the **Probe & Refresh** button (click it to reconnect and refresh when the account shows an error) and the **Enabled** switch, which applies at once; the **⋯** menu holds **Delete Account**. An account error also shows a **Probe again** button beside the message.
- Connection and model changes are tracked together; a bar at the bottom shows **Unsaved changes · Discard / Save & Apply**, and switching accounts asks before dropping unsaved changes. **Test Connection** probes the address and key being edited without saving anything.
- Secondary explanations live in ⓘ tips next to the labels (open on hover, keyboard focus or click).
- An account with a base URL **only connects to that URL** and reports an error when it is unreachable; it never silently falls back to local `:8317`, so two accounts cannot end up on the same server.
- Provider route IDs of different accounts must not overlap; conflicting changes are rejected.
- **Deleting** an account removes its routes but keeps its key in the credentials service.

## Prompt sanitizing (compatibility)

- Some upstream gateways reject system prompts containing the exact phrase **DeepSeek Harness** (any letter case) with an unexplained 429, and CPA then cools the whole account down. Antigravity Gemini accounts show this behavior regardless of model or remaining quota — the same prompt without that phrase returns normally.
- The **Prompt Sanitizing (compat)** switch under **Advanced Routing & Keyword Rules** on the Connection tab (on by default) replaces **every** occurrence of that phrase, as a whole, with the **Replacement Text** below it.
- Blank **Replacement Text** uses the default `Custom Harness`, so the opener reads “You are an AI agent powered by Custom Harness.” and other places such as “the Custom Harness Web GUI” stay grammatical; a custom value replaces each phrase verbatim (for example `Codex`). The phrase is used as a proper noun throughout the prompt, so a custom value should be an article-free name too.
- Renaming alone is not enough: Google judges content as a whole rather than filtering keywords. The DSH Web GUI sentence “The browser provides no implicit DOM, route, or screenshot context.” passes on its own but 429s together with its neighbours (“…they mean this GUI. … The client-plugin…”). With the switch on, that sentence is removed too (its neighbours keep a single space between them), after which the full prompt returns normally. The only cost is that the model loses the hint that the browser supplies no implicit page context.
- The rewrite runs at the last prompt-assembly stage (`system-prompt/assemble`) and covers prompt sections, runtime-context sections and interpolation variables; it applies only while a request is routed to this account — other accounts and native providers are untouched.
- From DSH 0.3 on, DSH re-reads runtime contexts from their registered providers after assembly, so the plugin re-submits each rewritten optional context under the name `<name>#cliproxyapi-sanitized` and the sanitized text survives (names only attribute the text in the UI; the model sees the text). Required contexts and a "complete" prompt section are restored verbatim by DSH and cannot be rewritten.
- Prompts already saved in a conversation are not changed: the sanitized form only applies to newly written prompt versions, so start a fresh session if an old one must be replaced entirely.

## Tool name repair (compatibility)

- CPA renames the tools it sends to Claude to `mcp__<server>__<word>_<tool>` (for example `mcp__give_more__lawn_pwsh`) so they look like Claude Code MCP tools, and maps calls back only when they keep the `mcp__` prefix. Now and then the model drops the prefix and writes `lawn_pwsh`; CPA passes the unknown name through, DSH reports `unknown tool "lawn_pwsh"`, and the model calls again, costing an extra request. This hits about 1% of tool-calling turns, and costs more late in a long session.
- With the **Tool Name Repair (compat)** switch on the Connection tab (off by default), such names in the model output of this account's routes are changed back to the real tool before DSH records or runs the call. The session log keeps the real name, CPA re-aliases it in later requests, and the model sees its own correct call.
- A name changes only when both hold: it is not a tool the request declared, and dropping one leading lowercase word and underscore leaves exactly a declared tool name. Declared names (such as `web_fetch` or `apply_patch`) are never changed, and every repair is written to the DSH log (`repaired tool name "lawn_pwsh" to "pwsh"`).
- The rewrite happens at the `llm/stream` stage, reading the request without changing it; other accounts and native providers are untouched.

## Protocol routing

CPA serves every model on OpenAI Chat, OpenAI Responses, Anthropic Messages and Gemini `generateContent`, translating when the entry protocol differs from the upstream one. The default auto mode sends each model over its upstream's own protocol:

| Model family (from `owned_by` and the model id) | Protocol | Route (for `cli-proxy`) |
|---|---|---|
| Claude (including `devin/claude-*`, Antigravity Claude) | Anthropic Messages `/v1/messages` | `cli-proxy-messages` |
| OpenAI / Codex / GPT, xAI Grok | OpenAI Responses `/v1/responses` | `cli-proxy-responses` |
| Gemini (unprefixed `gemini-*`) | Gemini `/v1beta/models/…:streamGenerateContent` | `cli-proxy-gemini` |
| DeepSeek, Kimi, GLM, SWE, gpt-oss, prefixed Gemini (such as `devin/gemini-*`), … | OpenAI Chat `/v1/chat/completions` | `cli-proxy` |

- The Gemini protocol requires an API key (DSH sends no keyless Gemini request); on an account without a key, Gemini models stay on OpenAI Chat.
- The Gemini route offers only the `minimal` / `low` / `medium` / `high` thinking levels; `xhigh` / `max` are hidden, and turning thinking off is offered only when the catalog declares `off`. For ids that fix the level with a suffix (Antigravity's `gemini-4-hydrogen-xhigh`, for example) the suffix decides.
- Prefixed Gemini ids (such as `devin/gemini-*`) stay on OpenAI Chat: DSH's Gemini adapter applies details such as tool-call ids by an id starting with `gemini-`.
- After the upgrade Gemini models move from `cli-proxy` to `cli-proxy-gemini`; existing conversations that use Gemini need the model picked again once.
- A DSH route has a single protocol, so models are split across the routes; a route left without models is removed. When the default model moves to another route, `agent-default-model` follows it.
- Claude 4.6+ / 5.x / Fable use adaptive thinking (`effort`); older Claude models use a token budget. For adaptive Claude without an off level or a DSH default, the slider uses the valid CPA catalog default (e.g. `medium`) instead of adding a separate Default stop. Reset clears the session effort in that case.
- Switch to one protocol for every model, or set a protocol per model under **Edit Parameters**.
- Other fields you add to a managed route by hand (such as `retryPolicy`) are kept.
- A route without `requestImageMaxDimension` gets `2000`: images sent to the model are at most 2000 px on their long side. Otherwise a wide screenshot (such as 3840×1080) goes out whole, and once a request carries more than 20 images Anthropic rejects it with "exceed max allowed size for many-image requests", failing the turn on every retry. Claude and OpenAI downsample larger images anyway, so no detail is lost; saved attachments are unchanged. To use another value, set it on the route; the plugin keeps it. Needs DSH 0.2.2-rc.5 or later (older versions have no such field, and the plugin writes none).
