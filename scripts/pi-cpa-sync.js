// Optional Pi extension. The DSH bundle never loads this file. Share the
// catalog parser, but use only Pi's own registered provider and credentials.
import { discoverCpa, normalizeCpaRoot } from "../lib/host/discovery.js";
import { DEFAULT_REFRESH_INTERVAL_SECONDS, fitMaxTokens, REASONING_LEVELS } from "../lib/host/config.js";
import { supportedReasoning } from "../lib/host/routes.js";

const API = "cliproxyapi-codex-responses";
// Keep the Pi provider's conservative defaults when CPA supplies no value.
const PI_CONTEXT = 128000, PI_OUTPUT = 16384;
const interval = DEFAULT_REFRESH_INTERVAL_SECONDS * 1000;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function modelFromCatalog(entry, previous) {
  const efforts = supportedReasoning(entry);
  // Pi's null disables a level, while DSH uses null for an offered off.
  const thinkingLevelMap = efforts && Object.fromEntries(REASONING_LEVELS.map((level) =>
    [level, level === "off" && efforts.off === null ? "none" : efforts[level] ?? null]));
  const compat = { ...previous?.compat };
  if (entry.codex?.effortUpdates && efforts) compat.supportsMidConvoEffort = true;
  else delete compat.supportsMidConvoEffort;
  return {
    id: entry.id, name: entry.name ?? entry.id,
    input: entry.inputModalities.includes("image") ? ["text", "image"] : ["text"],
    contextWindow: entry.contextWindow ?? PI_CONTEXT,
    maxTokens: fitMaxTokens(entry.maxTokens ?? PI_OUTPUT, entry.contextWindow ?? PI_CONTEXT),
    reasoning: Boolean(efforts),
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    ...(Object.keys(compat).length ? { compat } : {}),
    cost: previous?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function capabilities(model) {
  if (!model) return null;
  return [model.name, model.input, model.contextWindow, model.maxTokens, model.reasoning,
    model.thinkingLevelMap, model.compat];
}

function rootOf(url) {
  const parsed = new URL(url);
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("Invalid CPA URL");
  return normalizeCpaRoot(parsed.href);
}

export async function syncProvider(pi, ctx, provider, signal, fetchImpl = fetch) {
  const registry = ctx.modelRegistry;
  const current = () => registry.getRegisteredProviderConfig(provider);
  const config = current();
  if (config?.api !== API || typeof config.streamSimple !== "function" || !config.baseUrl) return;
  const existing = (config.models ?? []).filter((m) => !m.type || m.type === "chat");
  const sample = existing.length && registry.find(provider, existing[0].id);
  if (!sample || sample.api !== API) return;
  const root = rootOf(config.baseUrl);
  if (rootOf(sample.baseUrl) !== root) return;
  const auth = await registry.getApiKeyAndHeaders(sample);
  if (signal.aborted) return;
  if (current() !== config) return { retry: true };
  if (!auth.ok || !auth.apiKey || (auth.baseUrl && rootOf(auth.baseUrl) !== root)) throw new Error("CPA auth unavailable");
  const result = await discoverCpa({ baseURL: root, autoDiscover: false, apiKey: auth.apiKey, signal, fetch: fetchImpl });
  // Never publish half a snapshot, overwrite a newer provider registration,
  // or change the model during a turn. Retry on the next idle check.
  if (signal.aborted) return;
  if (current() !== config || !ctx.isIdle()) return { retry: true };
  if (!result.listingOk) throw new Error("Incomplete CPA listing");
  const other = config.models.filter((m) => m.type && m.type !== "chat");
  const reserved = new Set(other.map((m) => m.id));
  const previous = new Map(existing.map((m) => [m.id, m]));
  const catalog = result.models.filter((m) => m.detectedKind === "chat" && !m.classifier && !reserved.has(m.id));
  if (!catalog.length) throw new Error("No CPA chat models");
  const chat = catalog.map((m) => modelFromCatalog(m, previous.get(m.id)));
  const changed = chat.length !== existing.length || chat.some((m) => !same(capabilities(m), capabilities(previous.get(m.id))));
  if (changed) {
    // Defined fields merge into the existing registration. Keep auth, login,
    // pricing, Fast and the provider's own stream implementation in Pi.
    const { api, baseUrl, streamSimple, classifiers } = config;
    registry.registerProvider(provider, { api, baseUrl, streamSimple, classifiers, models: [...chat, ...other] });
  }
  const pinned = chat.some((m) => {
    const actual = registry.find(provider, m.id);
    return actual && (actual.contextWindow !== m.contextWindow || actual.maxTokens !== m.maxTokens);
  });
  const model = ctx.model;
  if (model?.provider !== provider || model.api !== API) return { changed, pinned };
  const next = registry.find(provider, model.id);
  if (!next) return { changed, pinned, missing: true };
  if (!same(capabilities(model), capabilities(next))) {
    const effort = pi.getThinkingLevel();
    const entry = catalog.find((m) => m.id === model.id);
    if (!await pi.setModel(next)) throw new Error("Model refresh failed");
    if (!signal.aborted && ctx.model?.provider === provider && ctx.model.id === next.id) {
      const offered = (level) => typeof next.thinkingLevelMap?.[level] === "string";
      const level = offered(effort) ? effort : entry?.defaultReasoningLevel;
      if (offered(level) && pi.getThinkingLevel() !== level) pi.setThinkingLevel(level);
    }
  }
  return { changed, pinned };
}

export default function piCpaSync(pi) {
  let cancel, timer;
  function stop() {
    clearTimeout(timer);
    cancel?.abort();
  }
  pi.on("session_shutdown", stop);
  pi.on("session_start", (_event, ctx) => {
    stop();
    cancel = new AbortController();
    const { signal } = cancel;
    let priorWarning;
    async function refresh() {
      if (signal.aborted) return;
      let delay = interval;
      try {
        if (!ctx.isIdle()) { delay = 15000; return; }
        let warning = "";
        for (const provider of ctx.modelRegistry.getRegisteredProviderIds()) {
          if (signal.aborted) return;
          try {
            const result = await syncProvider(pi, ctx, provider, signal);
            if (result?.retry) delay = 15000;
            if (result?.missing) warning = "CPA 当前模型已不在目录中，请重新选择。 / Active CPA model missing. Choose another model.";
            else if (result?.pinned && !warning) warning = "Pi 的本地覆盖优先于 CPA 目录。 / Local Pi overrides take precedence over CPA.";
          } catch {
            warning = "CPA 目录同步失败，将自动重试。 / CPA catalog sync failed. Will retry automatically.";
          }
        }
        if (!signal.aborted && ctx.hasUI && warning && warning !== priorWarning) ctx.ui.notify(warning, "warning");
        priorWarning = warning;
      } catch {
        // Session replacement may invalidate the whole context.
      } finally {
        if (!signal.aborted) {
          timer = setTimeout(refresh, delay);
          timer.unref?.();
        }
      }
    }
    // Let the provider finish loading its cache and its startup refresh first.
    timer = setTimeout(refresh, 3000);
    timer.unref?.();
  });
}
