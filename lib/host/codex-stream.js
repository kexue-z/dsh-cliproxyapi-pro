// DSH 0.3's pi-ai adapter exposes a header hook, not a request-body hook.
// Only verified CPA Codex routes take this path. Never patch global fetch or retry a POST.
import { createHash } from "node:crypto";

function callId(id) {
  // pi-ai stores Responses call_id|item_id; only the former correlates results.
  if (typeof id !== "string" || !id) throw new Error("Missing tool call id");
  return id.split("|")[0];
}

// Pi-style prefix preservation: only reconstruct complete, known histories.
// No guessed effort for foreign, compacted, Persistent or pre-upgrade turns.
function effortHistory(options, target, current) {
  if (!target.effortUpdates || !current || !options.sessionId) return null;
  const turns = [];
  let echoesEffort = false;
  const session = sessionKey(options, target);
  const allowed = new Set(Object.values(target.profile.reasoningEfforts ?? {}));
  for (const message of options.messages) {
    // DSH injects memory, time and runtime context as user messages on
    // either side of the prompt. Until a verified reply, these are one turn.
    if (message.role === "user" && (!turns.length || turns.at(-1).effort)) {
      // An empty/omitted boundary cannot carry a configuration update.
      if (!message.content.some((b) => ["text", "image", "file"].includes(b.type))) return null;
      turns.push({ message });
    }
    if (message.role !== "assistant") continue;
    const last = turns.at(-1);
    const record = message.source?.replayState?.response;
    if (!last || record?.kind !== "dcpa-effort-v1" || record.scope !== target.view.scope ||
        record.session !== session || typeof record.effort !== "string" || !allowed.has(record.effort) ||
        (last.effort && last.effort !== record.effort)) return null;
    last.effort = record.effort;
    if (record.echoesEffort === true) echoesEffort = true;
  }
  if (turns.length < 2 || (turns.at(-1).effort && turns.at(-1).effort !== current)) return null;
  turns.at(-1).effort = current;
  if (turns.some((turn) => !turn.effort)) return null;
  const changes = new Map();
  for (let i = 1; i < turns.length; i++) {
    if (turns[i].effort !== turns[i - 1].effort) changes.set(turns[i].message, turns[i].effort);
  }
  return { first: turns[0].effort, changes, echoesEffort };
}

function sessionKey(options, target) {
  return createHash("sha256").update(JSON.stringify([target.view.scope, options.sessionId])).digest("hex");
}

// Exactly the visible projection DSH can replay. A tool-name repair, edited
// argument or changed assistant message must invalidate the continuation.
function assistantItem(block, commentary) {
  if (block.type === "tool-call") return { type: "function_call", call_id: callId(block.id), name: block.name, arguments: block.arguments };
  if (block.type === "text") return { role: "assistant", content: block.text, ...(commentary ? { phase: "commentary" } : {}) };
}

async function inputItems(ctx, options, target, history) {
  const input = [];
  const developer = (text) => input.push({ role: "developer", content: [{ type: "input_text", text }] });
  if (options.system) developer(options.system);
  let imageBytes = 0;
  let images = 0;
  for (const message of options.messages) {
    const content = [];
    const commentary = target.view.persistent && message.role === "assistant" && message.content.some((block) => block.type === "tool-call");
    for (const block of message.content) {
      options.signal?.throwIfAborted();
      if (block.type === "reasoning" || block.type === "tool-addition" || block.type === "tool-removal") continue;
      if (block.type === "tool-call" || (block.type === "text" && message.role === "assistant")) {
        input.push(assistantItem(block, commentary));
      } else if (block.type === "text") {
        content.push({ type: "input_text", text: block.text });
      } else if (block.type === "file") {
        const path = ctx.get("attachments")?.fileHostPath?.(block.attachment);
        const local = path && ctx.get("fs")?.processPathFromHostPath(path);
        content.push({ type: "input_text", text: `[File ${JSON.stringify(block.attachment.name)}: ${local ? JSON.stringify(local) : "unavailable"}]` });
      } else if (block.type === "image") {
        if (block.offloaded || !target.profile.input.includes("image")) {
          content.push({ type: "input_text", text: "[Image omitted]" });
          continue;
        }
        const ref = block.attachment;
        const policy = ctx.get("llm")?.imageRequestTarget?.(options.provider, options.model, ref);
        const store = ctx.get("attachments");
        const image = policy ? await store.readImageRequest(ref, policy, options.signal) : await store.readImage(ref, options.signal);
        const data = Buffer.from(image.data).toString("base64");
        imageBytes += data.length;
        if (++images > (target.route.maxRequestImages ?? 50) || imageBytes > (target.route.maxRequestImageBytes ?? 20 * 1024 * 1024)) {
          throw new Error("Image budget exceeded");
        }
        content.push({ type: "input_image", image_url: `data:${image.mediaType};base64,${data}` });
      } else throw new Error("Unsupported content");
    }
    if (message.role === "tool") {
      const output = content.every((c) => c.type === "input_text") ? content.map((c) => c.text).join("\n") : content;
      input.push({ type: "function_call_output", call_id: callId(message.toolCallId), output });
    } else if (content.length) {
      const effort = history?.changes.get(message);
      if (effort) input.push({ type: "configuration_update", reasoning: { effort } });
      input.push({ role: message.role === "system" ? "developer" : message.role, content });
    }
  }
  return input;
}

async function requestBody(ctx, options, target) {
  const { view, profile, route } = target;
  if (options.stop !== undefined) throw new Error("Unsupported stop sequence");
  const body = { model: view.model, stream: true, store: false };
  if (view.tier !== "standard") body.service_tier = view.tier;
  if (options.sessionId && route.cacheRetention !== "none") {
    const session = String(options.sessionId);
    body.prompt_cache_key = session.length <= 64 ? session : createHash("sha256").update(session).digest("hex");
  }
  const level = options.reasoningEffort ?? route.reasoning ?? view.defaultEffort;
  let history, replayState;
  if (view.persistent) {
    // CPA SDK mode, not the native Codex CLI's already-translated "disabled".
    // CPA supplies its own template and time reminders, never a synthetic /goal.
    body.reasoning = { experimental: { persistent: { deadline: "24h" } } };
  } else if (level && level !== "off") {
    const effort = profile.reasoningEfforts?.[level];
    if (typeof effort !== "string") throw new Error("Unsupported reasoning effort");
    history = effortHistory(options, target, effort);
    // Some CPA routes echo the top-level value even after an inline change.
    // Mirror the requested effort there too, without rewriting earlier items.
    const mirror = history?.echoesEffort && history.changes.size > 0;
    body.reasoning = { effort: mirror ? effort : (history?.first ?? effort), summary: "auto" };
    if (target.effortUpdates && options.sessionId) {
      replayState = { response: { kind: "dcpa-effort-v1", scope: view.scope, session: sessionKey(options, target), effort } };
    }
  } else if (level === "off" && profile.reasoningEfforts?.off === null) {
    body.reasoning = { effort: "none" };
  }
  if (options.tools?.length) {
    body.tools = options.tools.map(({ name, description, parameters }) => ({ type: "function", name, description, parameters, strict: false }));
    body.parallel_tool_calls = true;
  }
  if (view.persistent) (body.tools ??= []).unshift({ type: "clock" });
  body.input = await inputItems(ctx, options, target, history);
  // Both CPA endpoints accept the Pi Responses output budget. It covers all
  // output, including reasoning, and is independent of the requested effort.
  const limit = options.maxTokens ?? profile.maxTokens;
  if (Number.isSafeInteger(limit) && limit > 0) body.max_output_tokens = Math.min(limit, profile.maxTokens);
  if (!view.backend && options.temperature !== undefined) body.temperature = options.temperature;
  return { payload: body, replayState, initialEffort: history?.first };
}

// SSE records may span UTF-8 chunks or contain several data lines.
async function* events(body, touch) {
  let pending = "";
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    touch();
    pending += chunk;
    const records = pending.split(/\r?\n\r?\n/);
    pending = records.pop();
    if (pending.length > 16 * 1024 * 1024) throw new Error("Oversize event");
    for (const record of records) {
      const data = record.split(/\r?\n/).filter((s) => s.startsWith("data:")).map((s) => s.slice(5).trimStart()).join("\n");
      if (data === "[DONE]") return;
      if (data) yield JSON.parse(data);
    }
  }
}

async function* chunks(source, replayState, transport, persistent) {
  const blocks = new Map();
  let hasTools = false, replayable = true;
  function inspectItem(item) {
    if (!["message", "reasoning", "function_call"].includes(item.type)) replayable = false;
    if (item.type === "message" && (item.role && item.role !== "assistant" ||
        item.content?.some((part) => !["output_text", "refusal"].includes(part.type)))) replayable = false;
  }
  function* append(key, type, text, done, item) {
    let state = blocks.get(key);
    if (state?.closed) return;
    if (!state) {
      const block = type === "tool-call"
        ? { type, id: callId(item.call_id), name: item.name, arguments: "" }
        : { type, text: "" };
      state = { index: blocks.size, block };
      blocks.set(key, state);
      yield { type: "block-start", index: state.index, blockType: type };
    }
    const { index, block } = state;
    const field = type === "tool-call" ? "arguments" : "text";
    const value = text ?? "";
    const delta = done ? value.slice(block[field].length) : value;
    if (delta) {
      block[field] += delta;
      yield type === "tool-call"
        ? { type: "tool-call-delta", index, id: block.id, name: block.name, argumentsDelta: delta }
        : { type: `${type}-delta`, index, text: delta };
    }
    if (done) {
      if (value) block[field] = value;
      if (type === "tool-call") {
        if (!block.name || !block.arguments) throw new Error("Incomplete tool call");
        hasTools = true;
      }
      state.closed = true;
      yield { type: "block-end", index, block };
    }
  }
  function* finishItem(item, i) {
    inspectItem(item);
    if (item.type === "function_call") yield* append(`${i}:tool`, "tool-call", item.arguments, true, item);
    if (item.type === "message") {
      for (const [j, part] of (item.content ?? []).entries()) {
        if (part.type === "output_text" || part.type === "refusal") yield* append(`${i}:text:${j}`, "text", part.text ?? part.refusal, true);
      }
    }
    if (item.type === "reasoning") {
      for (const [j, part] of (item.summary ?? []).entries()) yield* append(`${i}:reasoning:${j}`, "reasoning", part.text, true);
    }
  }
  for await (const e of source) {
    const i = e.output_index ?? 0;
    if (e.type === "response.output_item.added") {
      inspectItem(e.item);
      if (e.item.type === "function_call") yield* append(`${i}:tool`, "tool-call", e.item.arguments, false, e.item);
    } else if (e.type === "response.function_call_arguments.delta") {
      yield* append(`${i}:tool`, "tool-call", e.delta, false, e);
    } else if (e.type === "response.output_item.done") {
      yield* finishItem(e.item, i);
    } else if (/^response\.(output_text|refusal|reasoning_summary_text)\.(delta|done)$/.test(e.type)) {
      const type = e.type.includes("reasoning") ? "reasoning" : "text";
      yield* append(`${i}:${type}:${e.content_index ?? e.summary_index ?? 0}`, type, e.delta ?? e.text ?? e.refusal, e.type.endsWith(".done"));
    } else if (e.type === "error" || e.type === "response.failed") {
      throw new Error("Upstream failure");
    } else if (e.type === "response.completed" || e.type === "response.done" || e.type === "response.incomplete") {
      const r = e.response;
      if (!r || r.error || (r.status && !["completed", "incomplete"].includes(r.status))) throw new Error("Invalid completion");
      for (const [index, item] of (r.output ?? []).entries()) yield* finishItem(item, index);
      for (const [key, { closed, block }] of blocks) {
        if (closed) continue;
        if (block.type === "tool-call") throw new Error("Unfinished tool call");
        yield* append(key, block.type, "", true);
      }
      const u = r.usage;
      const count = u?.output_tokens_details?.reasoning_tokens;
      const reasoningTokens = Number.isSafeInteger(count) && count >= 0 &&
        (u.output_tokens === undefined || count <= u.output_tokens) ? count : undefined;
      const echoesEffort = transport.report(r.service_tier, reasoningTokens, r.reasoning?.effort);
      if (replayState && echoesEffort) replayState.response.echoesEffort = true;
      if (u) {
        const cached = u.input_tokens_details?.cached_tokens ?? 0;
        const usage = { inputTokens: Math.max(0, (u.input_tokens ?? 0) - cached), cacheReadTokens: cached, outputTokens: u.output_tokens ?? 0 };
        if (Number.isFinite(u.total_tokens)) usage.totalTokens = u.total_tokens;
        if (reasoningTokens !== undefined) usage.reasoningTokens = reasoningTokens;
        yield { type: "usage", usage };
      }
      const limited = e.type === "response.incomplete" || r.status === "incomplete";
      if (!limited && !blocks.size) throw new Error("Empty completion");
      if (!limited && replayable) {
        const visible = Array.from(blocks.values(), ({ block }) => assistantItem(block, persistent && hasTools)).filter(Boolean);
        transport.complete(r.id, visible);
      }
      yield { type: "finish", reason: { kind: limited ? "max-tokens" : hasTools ? "tool-calls" : "stop" },
        ...(!limited && replayState ? { replayState } : {}) };
      return;
    }
  }
  throw new Error("Stream ended before completion");
}

export async function* streamCodex(shared, options, target) {
  const { ctx, resolveApiKey } = shared;
  const { route, root, view } = target;
  const controller = new AbortController();
  const outer = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  let transport;
  let timer;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), route.streamIdleTimeoutMs || 300000);
  };
  let status;
  let phase = "request preparation";
  try {
    transport = shared.codexTransport.begin(view, options.sessionId, outer);
    const { signal } = transport;
    touch();
    signal.throwIfAborted();
    const key = route.apiKeyEnv ? await resolveApiKey(route.apiKeyEnv) : "cpa-local";
    if (!key) throw new Error("Missing credential");
    const { payload, replayState, initialEffort } = await requestBody(ctx, { ...options, signal }, target);
    signal.throwIfAborted();
    phase = "request";
    const baseURL = root + (view.backend ? "/backend-api/codex" : "/v1");
    const initial = new Headers();
    const request = Object.freeze({ provider: view.provider, model: view.model, baseURL, sessionId: options.sessionId });
    const headers = new Headers(ctx.waterfall?.("llm-pi-ai/request-headers", request, initial, () => initial) ?? initial);
    headers.set("Authorization", `Bearer ${key}`);
    headers.set("Content-Type", "application/json");
    headers.set("Accept", "text/event-stream");
    if (view.backend) {
      if (!headers.has("originator")) headers.set("originator", "deepseek-harness");
      if (payload.prompt_cache_key) {
        const session = /^[\w.:-]+$/.test(payload.prompt_cache_key) ? payload.prompt_cache_key : sessionKey(options, target);
        if (!headers.has("session-id")) headers.set("session-id", session);
        if (!headers.has("x-client-request-id")) headers.set("x-client-request-id", session);
      }
    }
    if (view.persistent) headers.set("X-Session-Id", sessionKey(options, target));
    headers.set("User-Agent", "deepseek-harness (https://github.com/deepseek-ai/deepseek-harness)");
    const url = `${baseURL}/responses`;
    let source = await transport.open(url, headers, payload, touch, initialEffort);
    if (!source) {
      const res = await fetch(url, { method: "POST", redirect: "error", signal, headers, body: JSON.stringify(payload) });
      if (!res.ok) {
        status = res.status;
        throw new Error("HTTP error");
      }
      source = events(res.body, touch);
    }
    phase = "stream";
    for await (const chunk of chunks(source, replayState, transport, view.persistent)) {
      signal.throwIfAborted();
      if (chunk.type === "finish") transport.end(chunk.reason.kind !== "max-tokens");
      yield chunk;
    }
  } catch (error) {
    if (Number.isInteger(error?.status)) status = error.status;
    transport?.end(false);
    const aborted = options.signal?.aborted;
    const message = aborted ? "Cancelled" : controller.signal.aborted ? "CPA idle timeout" : `CPA Codex ${phase} failed${status ? ` (HTTP ${status})` : ""}`;
    yield { type: "finish", reason: { kind: aborted ? "aborted" : "error",
      failure: { code: aborted ? "ABORTED" : "CPA_CODEX_ERROR", message, ...(status ? { status } : {}) } } };
  } finally {
    transport?.end(false);
    clearTimeout(timer);
    controller.abort();
  }
}
