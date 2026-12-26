// The composer and the stream must resolve exactly the same account and model.
import { createHash } from "node:crypto";
import { accountConflicts, CODEX_TRANSPORTS, normalizeCodexTransport } from "./accounts.js";
import { normalizeCpaRoot } from "./discovery.js";

export function codexTarget(state, runtimes, deps, provider, model) {
  if (typeof provider !== "string" || !provider.endsWith("-responses")) return null;
  const account = state.accounts.find((a) => `${a.provider}-responses` === provider);
  if (!account?.enabled || accountConflicts(state.accounts).has(account.id)) return null;
  const runtime = runtimes.get(account.id);
  const root = runtime?.currentStatus.endpoint;
  if (!root || !["connected", "probing"].includes(runtime.currentStatus.state)) return null;
  const route = runtime.activeRoutes?.[provider];
  if (!route || route.api !== "openai-responses" || route.baseURL !== `${root}/v1`) return null;
  const live = deps.readExistingPiAiRoute?.(provider);
  if (live?.api !== route.api || live.baseURL !== route.baseURL || live.apiKeyEnv !== route.apiKeyEnv ||
      !Array.isArray(live.models) || !live.models.some((m) => m?.id === model)) return null;
  try {
    if (account.baseURL && normalizeCpaRoot(account.baseURL) !== root) return null;
  } catch {
    return null;
  }
  const entry = runtime.syncedModels.find((m) => m.route === provider && m.id === model);
  if (!entry?.codex || [entry.provider, entry.ownedBy].some((s) => s && !/^(codex|openai)$/i.test(s))) return null;
  const scope = createHash("sha256").update(JSON.stringify([account.id, provider, root, route.apiKeyEnv, model])).digest("hex");
  const saved = account.codexChoices?.find((c) => c.scope === scope && c.model === model);
  const version = entry.codex.version ?? deps.cpaVersion?.(root);
  const tiers = entry.codex.tiers.filter((t) => t !== "ultrafast" || /^v?8\.1\.36$/.test(version ?? ""));
  const tier = tiers.includes(saved?.tier) ? saved.tier : "standard";
  const backend = saved?.backend === true;
  const transport = normalizeCodexTransport(saved?.transport);
  // A suffix overrides SDK Persistent in CPA. Do not offer a misleading toggle.
  const supportsPersistent = entry.codex.persistent === true && !model.endsWith(")");
  const view = { scope, accountId: account.id, displayName: account.displayName, provider, model, tiers, tier, backend, transport, supportsPersistent };
  const profile = route.models.find((m) => m.id === model);
  if (!profile) return null;
  // DSH supplies its own default when off is available. Otherwise match the
  // catalog default against the effective route (including user overrides).
  const efforts = profile.reasoningEfforts;
  if (efforts && !Object.hasOwn(efforts, "off") && typeof efforts[entry.defaultReasoningLevel] === "string") {
    view.defaultEffort = entry.defaultReasoningLevel;
  }
  return { view, root, route, profile, effortUpdates: entry.codex.effortUpdates };
}

export function saveCodexChoice(state, target, patch, write) {
  const current = target?.view;
  if (!current || patch.scope !== current.scope) throw new Error("stale-selection");
  const { tier = current.tier, backend = current.backend, transport = normalizeCodexTransport(current.transport) } = patch;
  if (typeof backend !== "boolean" || (tier !== "standard" && !current.tiers.includes(tier)) ||
      !CODEX_TRANSPORTS.includes(transport)) throw new Error("unsupported-option");
  const { accountId, scope, model } = current;
  const accounts = state.accounts.map((a) => {
    if (a.id !== accountId) return a;
    const codexChoices = (a.codexChoices ?? []).filter((c) => c.model !== model);
    if (backend || tier !== "standard" || transport !== "auto") {
      codexChoices.push({ model, scope, backend, tier, ...(transport !== "auto" ? { transport } : {}) });
    }
    return { ...a, codexChoices };
  });
  write({ ...state, accounts });
  return { ...current, tier, backend, transport };
}
