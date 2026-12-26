// One pool per Host activation. Idle entries never retain prompts, credentials
// or request options. A busy connection is not in the pool: no multiplexing.
import { createHash } from "node:crypto";
import { validSessionId } from "../media/index.js";
import { connectCodex } from "./codex-socket.js";

const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
const MAX_IDLE = 32;
const IDLE_MS = 5 * 60_000;
const LIFETIME_MS = 55 * 60_000;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function remember(map, key, value, maximum) {
  map.delete(key);
  map.set(key, value);
  if (map.size > maximum) map.delete(map.keys().next().value);
}

// Only classify errors from GET Upgrade, never a failed response.create.
function fallbackFor(error) {
  if ([200, 400, 404, 405, 426, 501].includes(error.status)) return "unsupported";
  if ([502, 503, 504].includes(error.status)) return "unavailable";
  if (error.code === "ETIMEDOUT") return "timeout";
  if (["ECONNRESET", "ECONNREFUSED", "EPIPE", "EAI_AGAIN"].includes(error.code)) return "network";
}

export function createCodexTransport() {
  const idle = new Map(), active = new Set(), reports = new Map(), cooldown = new Map();
  let disposed = false;

  function drop(id) {
    const entry = idle.get(id);
    if (!entry) return;
    idle.delete(id);
    clearTimeout(entry.timer);
    entry.socket.close();
  }
  function clear(matches) {
    for (const [id, entry] of idle) if (matches(entry)) drop(id);
    for (const [id, entry] of reports) if (matches(entry)) reports.delete(id);
    for (const [key, entry] of cooldown) if (matches(entry)) cooldown.delete(key);
    for (const request of active) if (matches(request)) request.cancel.abort();
  }
  function begin(view, sessionId, signal) {
    if (disposed) throw new Error("Disposed");
    const id = validSessionId(sessionId);
    const { accountId, scope, transport } = view;
    const cancel = new AbortController();
    const request = { id, accountId, scope, cancel };
    const concurrent = id && [...active].some((other) => other.id === id);
    active.add(request);
    const combined = AbortSignal.any([signal, cancel.signal]);
    const stats = { protocol: transport === "sse" ? "sse" : "websocket", reused: false, incremental: false, retries: 0 };
    let entry, input, signature;
    const disconnect = () => entry?.socket.close();
    combined.addEventListener("abort", disconnect, { once: true });

    async function open(url, headers, payload, touch, initialEffort) {
      combined.throwIfAborted();
      // Derive the effective request from the projected payload. A continued
      // request can retain its initial effort and use later inline updates.
      if (["priority", "ultrafast"].includes(payload.service_tier)) stats.requestedTier = payload.service_tier;
      const update = payload.input.findLast((item) => item.type === "configuration_update");
      const effort = (update ?? payload).reasoning?.effort;
      if (EFFORTS.has(effort)) stats.requestedEffort = effort;
      stats.sentItems = stats.totalItems = payload.input.length;
      const binding = digest([scope, url, transport, [...headers]]);
      if (id && !concurrent) {
        const saved = idle.get(id);
        if (saved?.binding === binding && saved.socket.ready && saved.expires > Date.now()) {
          entry = saved;
          idle.delete(id);
          clearTimeout(saved.timer);
          stats.reused = true;
        } else drop(id);
      }
      if (transport === "sse") return null;
      if (!entry && transport === "auto" && cooldown.get(binding)?.until > Date.now()) {
        stats.protocol = "sse";
        stats.fallback = "unsupported";
        return null;
      }
      while (!entry) {
        try {
          const socket = await connectCodex(url, headers, combined);
          entry = { id, accountId, scope, binding, socket, expires: Date.now() + LIFETIME_MS };
        } catch (error) {
          combined.throwIfAborted();
          const reason = fallbackFor(error);
          if (reason === "network" && !stats.retries) {
            stats.retries++;
            continue;
          }
          if (transport !== "auto" || !reason) throw error;
          if (reason === "unsupported") remember(cooldown, binding, { accountId, until: Date.now() + 60_000 }, 128);
          stats.protocol = "sse";
          stats.fallback = reason;
          return null;
        }
      }
      combined.throwIfAborted();
      const { stream, background, input: all, ...body } = payload;
      const previous = entry.previous;
      entry.previous = undefined;
      if (id && !concurrent && transport !== "websocket" && body.prompt_cache_key) {
        input = all;
        // Only normalize a mirrored effort backed by a verified, advertised
        // update. The ordered updates remain part of the exact input digest.
        signature = digest(initialEffort && update && effort === body.reasoning?.effort
          ? { ...body, reasoning: { ...body.reasoning, effort: initialEffort } } : body);
      }
      // Never send a stale ID for a changed toolset, tier, effort, edited
      // message or compacted history. The server must know the *whole* prefix.
      const create = { type: "response.create", ...body, input: all };
      if (input && previous?.signature === signature && input.length > previous.count &&
          digest(input.slice(0, previous.count)) === previous.prefix) {
        create.previous_response_id = previous.id;
        create.input = input.slice(previous.count);
        stats.incremental = true;
      }
      entry.socket.send(create);
      stats.sentItems = create.input.length;
      return readEvents();

      async function* readEvents() {
        let started = false;
        while (true) {
          const event = await entry.socket.read();
          touch();
          if (event.type === "error" || event.type === "response.failed") {
            const code = event.error?.code ?? event.response?.error?.code ?? event.code;
            const status = event.status ?? event.status_code ?? event.error?.status;
            const expired = (stats.incremental && code === "previous_response_not_found") || code === "websocket_connection_limit_reached";
            // Only an explicit rejection of this chain can be replayed. Never
            // infer rejection from a disconnect, timeout or partial stream.
            if (!started && expired && !stats.recovered && ![401, 403, 429].includes(Number(status))) {
              entry.socket.close();
              const socket = await connectCodex(url, headers, combined);
              entry = { id, accountId, scope, binding, socket, expires: Date.now() + LIFETIME_MS };
              combined.throwIfAborted();
              stats.retries++;
              stats.reused = stats.incremental = false;
              stats.recovered = true;
              stats.sentItems = all.length;
              socket.send({ type: "response.create", ...body, input: all });
              continue;
            }
            const failure = new Error("WS request failed");
            if (Number.isInteger(status) && status >= 400 && status <= 599) failure.status = status;
            throw failure;
          }
          if (!["response.created", "response.in_progress", "response.queued", "rate_limits.updated"].includes(event.type)) started = true;
          yield event;
        }
      }
    }
    // Keep response metadata separate from requested speed. An absent field
    // tells us nothing about service tier or reasoning usage.
    function report(tier, reasoningTokens, effort) {
      if (EFFORTS.has(effort)) stats.reportedEffort = effort;
      if (["default", "standard", "auto", "priority", "ultrafast", "flex", "scale"].includes(tier)) stats.reportedTier = tier;
      if (reasoningTokens !== undefined) stats.reasoningTokens = reasoningTokens;
      return stats.reportedEffort !== undefined;
    }
    function complete(responseId, output) {
      if (!input || !output.length || typeof responseId !== "string" || !responseId.trim() || responseId.length > 512) return;
      entry.previous = { id: responseId, signature, count: input.length + output.length, prefix: digest([...input, ...output]) };
    }
    function end(ok) {
      if (!active.delete(request)) return;
      combined.removeEventListener("abort", disconnect);
      if (!ok) delete stats.recovered;
      if (id && !cancel.signal.aborted && (entry || stats.protocol === "sse")) {
        remember(reports, id, { id, accountId, scope, stats }, 500);
      }
      input = undefined;
      if (!entry) return;
      const { socket, expires } = entry;
      socket.finish();
      const ttl = Math.min(IDLE_MS, expires - Date.now());
      if (!ok || !id || concurrent || combined.aborted || !socket.ready || ttl <= 0) return socket.close();
      if (idle.size >= MAX_IDLE) drop(idle.keys().next().value);
      entry.timer = setTimeout(() => drop(id), ttl);
      entry.timer.unref();
      idle.set(id, entry);
    }
    return { signal: combined, open, report, complete, end };
  }
  return {
    begin,
    last(id, scope) {
      const report = reports.get(id);
      if (report?.scope === scope) return { ...report.stats };
    },
    clearAccount(accountId) { clear((item) => item.accountId === accountId); },
    clearSession(id) { if (id) clear((item) => item.id === id); },
    dispose() { disposed = true; clear(() => true); },
  };
}
