import { test } from "node:test";
import assert from "node:assert/strict";
import piCpaSync, { syncProvider } from "../../scripts/pi-cpa-sync.js";
import { harness } from "../helpers/host-harness.mjs";

const provider = "demo", id = "gpt-test", api = "cliproxyapi-codex-responses";
const base = "https://example.test/proxy";
function fixture() {
  const entry = { slug: id, prefer_websockets: true, service_tiers: ["priority"],
    context_window: 272000, max_context_window: 872000, max_tokens: 128000,
    supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max", "ultra"],
    default_reasoning_level: "medium", input_modalities: ["text", "image"], supports_reasoning_effort_updates: true };
  const fetch = async (url, init) => {
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "GET");
    assert.ok([base + "/v1/models", base + "/v1/models?client_version=pi"].includes(url));
    return Response.json(url.includes("?") ? { models: [entry, { slug: "gpt-image-edit" }, { slug: "hide", visibility: "hide" }] }
      : { data: [{ id, owned_by: "openai" }] });
  };
  const sample = { id, cost: { input: 1, output: 2 }, compat: { supportsOpenAIGrammarTools: true } };
  let config = { models: [sample], baseUrl: base + "/backend-api", api, streamSimple() {} };
  let effort = "high", writes = 0, selections = 0;
  const registry = {
    getRegisteredProviderConfig: () => config,
    getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "synthetic" }),
    find: (name, id) => {
      const m = config.models.find((m) => m.id === id);
      return m && { provider: name, api, baseUrl: config.baseUrl, ...m };
    },
    registerProvider(name, patch) {
      assert.equal(name, provider);
      assert.equal(patch.streamSimple, config.streamSimple);
      assert.ok(!JSON.stringify(patch).includes("synthetic"));
      config = { ...config, ...patch };
      writes++;
    },
  };
  const ctx = { isIdle: () => true, modelRegistry: registry, model: registry.find(provider, id) };
  const pi = {
    getThinkingLevel: () => effort,
    setThinkingLevel: (level) => { effort = level; },
    setModel: async (model) => { ctx.model = model; effort = "medium"; selections++; return true; },
  };
  const abort = new AbortController();
  const sync = (get = fetch) => syncProvider(pi, ctx, provider, abort.signal, get);
  return { sync, entry, fetch, registry, ctx, abort, config: () => config, counts: () => [writes, selections, effort] };
}

test("one upstream change updates Pi and DSH in both directions without pinning a model or a speed", async t => {
  const f = fixture();
  const h = harness({ accounts: [{ id: "default", baseURL: base, selectedModels: [id] }] }, {}, { fetch: f.fetch });
  t.after(() => h.controller.dispose());
  const sync = async () => {
    await Promise.all([h.controller.refreshAll(), f.sync()]);
    const route = h.providers["cli-proxy-responses"], dsh = route.models[0], pi = f.ctx.model;
    assert.equal(dsh.contextWindow, f.entry.max_context_window);
    assert.equal(pi.contextWindow, dsh.contextWindow);
    assert.equal(dsh.maxTokens, f.entry.max_tokens);
    assert.equal(pi.maxTokens, dsh.maxTokens);
    assert.deepEqual(dsh.input, f.entry.input_modalities);
    assert.deepEqual(pi.input, dsh.input);
    assert.deepEqual(Object.keys(dsh.reasoningEfforts), Object.keys(pi.thinkingLevelMap).filter(k => pi.thinkingLevelMap[k]));
    assert.equal(pi.compat.supportsOpenAIGrammarTools, true);
    assert.equal(pi.cost.input, 1);
    assert.equal(f.config().models.length, 1);
    const { view } = h.controller.codexTarget("cli-proxy-responses", id, "s");
    assert.equal(view.defaultEffort, f.entry.default_reasoning_level);
    assert.equal(view.tier, "standard");
    return route;
  };
  await sync();
  assert.deepEqual(f.counts(), [1, 1, "high"]);
  Object.assign(f.entry, { max_context_window: 400000, max_tokens: 32000, default_reasoning_level: "low",
    supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }], input_modalities: ["text"] });
  const second = await sync();
  assert.deepEqual(second.models[0].reasoningEfforts, { low: "low", medium: "medium" });
  assert.equal(await sync(), second, "unchanged DSH settings are not replaced");
  assert.deepEqual(f.counts(), [2, 2, "low"]);
  Object.assign(f.entry, { max_context_window: 900000, max_tokens: 64000,
    supported_reasoning_levels: ["low", "medium", "high", "max", "ultra"] });
  assert.equal((await sync()).models[0].reasoningEfforts.max, "max");
  assert.deepEqual(f.counts(), [3, 3, "low"]);
  assert.deepEqual(h.state().accounts[0].modelOverrides, {});
});

test("missing limits keep Pi defaults and a complete catalog takes precedence on the next sync", async () => {
  const f = fixture();
  delete f.entry.context_window;
  delete f.entry.max_context_window;
  delete f.entry.max_tokens;
  await f.sync();
  assert.equal(f.ctx.model.contextWindow, 128000);
  assert.equal(f.ctx.model.maxTokens, 16384);
  f.entry.context_window = 300000;
  f.entry.max_tokens = 64000;
  await f.sync();
  assert.equal(f.ctx.model.contextWindow, 300000);
  assert.equal(f.ctx.model.maxTokens, 64000);
});

test("Pi rejects partial, empty or failed catalogs and drops obsolete or in-flight results", async () => {
  const f = fixture();
  for (const status of [401, 403, 503]) {
    await assert.rejects(f.sync(async () => new Response(null, { status })));
  }
  await assert.rejects(f.sync(async () => Response.json({ models: [] })));
  await assert.rejects(f.sync(async (url, init) => url.includes("?") ? f.fetch(url, init) : new Response(null, { status: 500 })));
  f.ctx.isIdle = () => false;
  assert.equal((await f.sync()).retry, true);
  f.ctx.isIdle = () => true;
  const original = f.config();
  f.registry.getApiKeyAndHeaders = async () => {
    f.registry.getRegisteredProviderConfig = () => ({ ...original });
    return { ok: true, apiKey: "synthetic" };
  };
  assert.equal((await f.sync(() => assert.fail("stale credential used"))).retry, true);
  assert.deepEqual(f.counts(), [0, 0, "high"]);
});

test("Pi preserves local overrides and never resolves credentials for another adapter", async () => {
  const f = fixture();
  const find = f.registry.find;
  f.registry.find = (...args) => ({ ...find(...args), contextWindow: 345000 });
  assert.equal((await f.sync()).pinned, true);
  assert.equal(f.ctx.model.contextWindow, 345000);
  f.registry.getApiKeyAndHeaders = () => assert.fail("foreign credential");
  f.config().api = "openai-responses";
  assert.equal(await f.sync(), undefined);
});

test("the Pi extension only refreshes idle sessions and clears its timer on session shutdown", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = {};
  piCpaSync({ on: (event, listener) => { events[event] = listener; } });
  let idle = false, scans = 0;
  events.session_start({}, { isIdle: () => idle, modelRegistry: { getRegisteredProviderIds: () => { scans++; return []; } } });
  t.mock.timers.tick(3000);
  assert.equal(scans, 0);
  idle = true;
  t.mock.timers.tick(15000);
  assert.equal(scans, 1);
  t.mock.timers.tick(300000);
  assert.equal(scans, 2);
  events.session_shutdown();
  t.mock.timers.tick(300000);
  assert.equal(scans, 2);
});
