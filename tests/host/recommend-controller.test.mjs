// Recommendations, suggestions and online model info through the account controller and HTTP routes.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeState } from "../../lib/index.js";
import { harness } from "../helpers/host-harness.mjs";
import { mountPlugin } from "../helpers/host-mount.mjs";
import { onlineLookup, recordedFetch } from "../helpers/model-fixtures.mjs";

/** A controllable stand-in for createModelInfo(). */
function fakeModelInfo({ lookup = () => undefined, loaded = true } = {}) {
  const state = { loaded, readyCalls: 0, refreshes: 0 };
  return {
    state,
    lookup: (model) => (state.loaded ? lookup(model) : undefined),
    ready: async () => {
      state.readyCalls += 1;
      await new Promise((resolve) => setImmediate(resolve));
      state.loaded = true;
    },
    refresh: async () => {
      state.refreshes += 1;
      return false;
    },
    status: () => ({ enabled: true, state: state.loaded ? "ready" : "idle", sources: {} }),
  };
}

describe("recommendations in the account controller", () => {
  it("reports recommendations with reasons and suggestions for the saved selection", async () => {
    const modelInfo = fakeModelInfo({ lookup: onlineLookup() });
    const h = harness(
      { accounts: [{ id: "default", baseURL: "http://b.test", selectedModels: ["claude-fable-5-1", "claude-opus-5-5", "claude-gone-1"] }] },
      {},
      { fetch: recordedFetch({ "b.test": "server-b" }), modelInfo }
    );
    await h.controller.refreshAll();
    const payload = await h.controller.statusPayload();
    const [account] = payload.accounts;
    assert.equal(account.status.state, "connected", account.status.error);
    assert.deepEqual(account.recommendedModels, ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5"]);
    assert.equal(account.recommendations[0].source, "online");
    assert.deepEqual(account.suggestions.upgrades.map((u) => [u.from, u.to]), [[["claude-fable-5-1"], "claude-fable-5-2"]]);
    assert.deepEqual(account.suggestions.missing, [{ id: "claude-gone-1" }]);
    assert.equal(payload.global.onlineModelInfo, true);
    assert.equal(payload.global.modelInfo.state, "ready");
    // Advice never changes the saved selection.
    assert.deepEqual(h.state().accounts[0].selectedModels, ["claude-fable-5-1", "claude-opus-5-5", "claude-gone-1"]);
  });

  it("waits for online info before a first-run seed and seeds what the panel recommends", async () => {
    const modelInfo = fakeModelInfo({ lookup: onlineLookup(), loaded: false });
    const h = harness({ accounts: [{ id: "default", baseURL: "http://b.test" }] }, {}, { fetch: recordedFetch({ "b.test": "server-b" }), modelInfo });
    await h.controller.refreshAll();
    assert.equal(modelInfo.state.readyCalls, 1);
    assert.deepEqual(h.state().accounts[0].selectedModels, ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5"], "flagships by score, not the offline order");
    // A saved selection never waits again.
    await h.controller.refreshAll();
    assert.equal(modelInfo.state.readyCalls, 1);
  });

  it("fills limits the catalog leaves out into routes and marks them", async () => {
    const lookup = (model) => (model.id === "acme-max-2" ? { exact: true, context: 400_000, output: 300_000 } : undefined);
    const fetch = async (url) => {
      const body = String(url).includes("client_version=pi")
        ? { models: [{ slug: "acme-max-2" }, { slug: "acme-max-1", context_window: 100_000, max_tokens: 8000 }] }
        : { data: [{ id: "acme-max-2" }, { id: "acme-max-1" }] };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const h = harness({ accounts: [{ id: "default", baseURL: "http://x.test", selectedModels: [] }] }, {}, { fetch, modelInfo: fakeModelInfo({ lookup }) });
    await h.controller.refreshAll();
    const profiles = Object.fromEntries(h.providers["cli-proxy"].models.map((m) => [m.id, m]));
    assert.equal(profiles["acme-max-2"].contextWindow, 400_000);
    assert.equal(profiles["acme-max-2"].maxTokens, 128_000, "capped");
    assert.equal(profiles["acme-max-1"].contextWindow, 100_000, "catalog values win");
    const view = (await h.controller.statusPayload()).accounts[0].status.allModels.find((m) => m.id === "acme-max-2");
    assert.deepEqual(view.discovered.onlineLimits, ["contextWindow", "maxTokens"]);
    assert.equal(view.discovered.contextSource, "online");
    assert.equal(view.discovered.outputSource, "online");
  });

  it("refreshes the effective model from the same CPA listing without overwriting explicit limits or capabilities", async (t) => {
    let listed = 856_000;
    const fetch = async (url) => Response.json(url.includes("client_version=pi") ? { models: [
      { slug: "gpt-test", owned_by: "openai" }, { slug: "gpt-fixed", context_window: 272000, max_context_window: 1048576,
        input_modalities: ["text"], supported_reasoning_levels: [], max_completion_tokens: 128000 },
      { slug: "gpt-pinned" }, { slug: "other/gpt-test" }, { slug: "gpt-conflict", owned_by: "openai" },
    ] } : { data: ["gpt-test", "gpt-fixed", "gpt-pinned", "gpt-conflict"].map((id) => ({
      id, owned_by: id === "gpt-conflict" ? "xai" : "openai", context_window: String(listed), max_output_tokens: 96000,
      input_modalities: ["text", "image"], supported_reasoning_levels: ["low", "ultra"], service_tiers: ["priority"],
    })) });
    const h = harness({ accounts: [{ id: "default", baseURL: "http://x.test", selectedModels: [],
      modelOverrides: { "gpt-pinned": { contextWindow: 872000 } } }] }, {}, { fetch });
    t.after(() => h.controller.dispose());
    const registered = (id) => Object.values(h.providers).flatMap((r) => r.models).find((m) => m.id === id);
    await h.controller.refreshAll();
    const model = registered("gpt-test");
    assert.equal(model.contextWindow, 856000);
    assert.equal(model.maxTokens, 96000);
    assert.deepEqual(model.input, ["text", "image"]);
    assert.equal(model.reasoningEfforts.max, "ultra");
    assert.equal(h.controller.codexTarget("cli-proxy-responses", "gpt-test", "s"), null);
    const fixed = registered("gpt-fixed");
    assert.deepEqual(fixed.input, ["text"]);
    assert.equal(fixed.reasoningEfforts, undefined);
    assert.equal(fixed.contextWindow, 272000);
    assert.equal(fixed.maxTokens, 128000);
    assert.equal(registered("gpt-pinned").contextWindow, 872000);
    assert.equal(registered("other/gpt-test").contextWindow, 262144);
    assert.equal(registered("gpt-conflict").contextWindow, 262144);
    listed = 500000;
    await h.controller.refreshAll();
    assert.equal(registered("gpt-test").contextWindow, 500000);
    assert.equal(registered("gpt-pinned").contextWindow, 872000);
    const views = (await h.controller.statusPayload()).accounts[0].status.allModels;
    const detected = (id) => views.find((m) => m.id === id).discovered;
    assert.equal(detected("gpt-pinned").contextWindow, 500000);
    assert.equal(detected("gpt-test").contextSource, "listing");
    assert.equal(detected("gpt-test").outputSource, "listing");
    assert.equal(detected("gpt-fixed").contextSource, "catalog");
    assert.equal(detected("gpt-fixed").maxContextWindow, 1048576);
    assert.equal(detected("other/gpt-test").contextSource, "default");
  });

  it("syncs the enriched Codex maximum to both the panel and routes on each probe", async (t) => {
    let maximum = 872000;
    const defaults = [272000, 500000, 500000, 272000];
    const fetch = async (url) => Response.json(url.includes("client_version=pi") ? { models: [
      ...defaults.map((context_window, i) => ({ slug: `gpt-${i}`, context_window, max_context_window: maximum,
        max_tokens: 128000, prefer_websockets: true })),
      { slug: "claude-test", context_window: 272000, max_context_window: maximum, prefer_websockets: true },
      { slug: "gpt-other", context_window: 272000, max_context_window: maximum, prefer_websockets: true },
      { slug: "gpt-plain", context_window: 272000, prefer_websockets: true },
    ] } : { data: [...defaults.map((_, i) => `gpt-${i}`), "gpt-other", "gpt-plain"].map(id => ({
      id, owned_by: id === "gpt-other" ? "other" : "openai", max_context_window: 1000000,
    })) });
    const h = harness({ accounts: [{ id: "default", baseURL: "http://x.test", selectedModels: [],
      modelOverrides: { "gpt-3": { contextWindow: 320000 } } }] }, {}, { fetch });
    t.after(() => h.controller.dispose());
    for (maximum of [872000, 800000, 250000]) {
      await h.controller.refreshAll();
      const views = (await h.controller.statusPayload()).accounts[0].status.allModels;
      const routes = Object.values(h.providers).flatMap(r => r.models);
      for (const view of views) {
        const index = defaults.findIndex((_, i) => view.id === `gpt-${i}`);
        const auto = index < 0 ? 272000 : Math.max(defaults[index], maximum);
        assert.equal(view.discovered.contextWindow, auto);
        assert.equal(view.contextWindow, index === 3 ? 320000 : auto);
        assert.equal(routes.find(m => m.id === view.id).contextWindow, view.contextWindow);
      }
      assert.equal(views.length, 7);
    }
  });

  it("uses only confirmed Claude ceilings and keeps online specs separate from synchronized limits", async (t) => {
    const ids = ["claude-extended", "oma/claude-small", "claude-pinned", "claude-other", "claude-listing"];
    const fetch = async url => Response.json(url.includes("client_version=pi")
      ? { models: ids.map(slug => ({ slug, context_window: 272000,
          max_context_window: slug === "oma/claude-small" ? 272000 : slug === "claude-listing" ? undefined : 1000000 })) }
      : { data: ids.map(id => ({ id, owned_by: id === "claude-other" ? "other" : "anthropic", max_context_window: 1000000 })) });
    const lookup = () => ({ exact: true, context: 1000000, output: 128000 });
    const h = harness({ accounts: [{ id: "default", baseURL: "http://x.test", selectedModels: [],
      modelOverrides: { "claude-pinned": { contextWindow: 320000 } } }] }, {}, { fetch, modelInfo: fakeModelInfo({ lookup }) });
    t.after(() => h.controller.dispose());
    await h.controller.refreshAll();
    const views = (await h.controller.statusPayload()).accounts[0].status.allModels;
    const routes = Object.values(h.providers).flatMap(r => r.models);
    for (const [i, id] of ids.entries()) {
      const view = views.find(m => m.id === id);
      const expected = [1000000, 272000, 320000, 272000, 272000][i];
      assert.equal(view.contextWindow, expected);
      assert.equal(routes.find(m => m.id === id).contextWindow, expected);
      assert.equal(view.discovered.referenceContextWindow, i === 1 ? 1000000 : undefined);
      assert.equal(view.discovered.contextSource, "catalog");
    }
  });

  it("syncs Opus windows and five adaptive efforts, including the catalog default for the slider", async t => {
    const ids = ["claude-opus-5-5", "claude-opus-5-6", "oma/claude-opus-5-6"];
    const levels = ["low", "medium", "high", "xhigh", "max"];
    let window = 272000;
    const m = mountPlugin({
      state: { accounts: [{ id: "default", baseURL: "http://cpa.test", selectedModels: ids }] },
      fetchImpl: async url => Response.json(url.includes("client_version=pi")
        ? { models: ids.map((slug, i) => ({ slug, context_window: i ? window : 1000000,
            max_context_window: i === 1 ? window : 1000000, default_reasoning_level: "medium",
            ...(i === 2 ? {} : { supported_reasoning_levels: levels.map(effort => ({ effort })) }) })) }
        : { data: ids.map(id => ({ id, owned_by: "anthropic", reasoning_levels: levels, input_modalities: ["text", "image"] })) }),
    });
    t.after(() => m.dispose());
    for (window of [272000, 1000000]) {
      await m.call("POST", "/api/dsh-cliproxyapi/refresh", {});
      const route = m.providers["cli-proxy-messages"];
      const { pickerModels } = (await m.call("GET", "/api/dsh-cliproxyapi/quota/status")).body.quota.accounts[0];
      for (const id of ids) {
        const model = route.models.find(item => item.id === id);
        assert.equal(model.contextWindow, id === ids[1] ? window : 1000000);
        assert.deepEqual(model.input, ["text", "image"]);
        assert.deepEqual(Object.keys(model.reasoningEfforts), levels);
        assert.equal(model.compat.forceAdaptiveThinking, true);
        assert.equal(pickerModels.find(item => item.id === id).defaultEffort, "medium");
      }
    }
  });

  it("keeps every output limit below its context window", async () => {
    // Catalogs sometimes list the window as the output limit (gemini-4-carbon-high: 1048576 / 1048576),
    // which DSH compaction refuses ("leaving no message budget").
    const lookup = (model) => (model.id === "gem-online" ? { exact: true, output: 65_536 } : undefined);
    const fetch = async (url) => {
      const body = String(url).includes("client_version=pi")
        ? {
            models: [
              { slug: "gem-equal", context_window: 1_048_576, max_tokens: 1_048_576 },
              { slug: "gem-online", context_window: 1_048_576, max_output_tokens: 2_000_000 },
              { slug: "no-window", max_tokens: 300_000 },
              { slug: "fine", context_window: 200_000, max_tokens: 128_000 },
              { slug: "tight", context_window: 200_000, max_tokens: 64_000 },
            ],
          }
        : { data: [{ id: "gem-equal" }, { id: "gem-online" }, { id: "no-window" }, { id: "fine" }, { id: "tight" }] };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const h = harness(
      { accounts: [{ id: "default", baseURL: "http://x.test", selectedModels: [], modelOverrides: { tight: { contextWindow: 32_768, maxTokens: 40_000 } } }] },
      {},
      { fetch, modelInfo: fakeModelInfo({ lookup }) }
    );
    await h.controller.refreshAll();
    const profiles = Object.fromEntries(Object.values(h.providers).flatMap((r) => r.models).map((m) => [m.id, m]));
    assert.equal(profiles["gem-equal"].maxTokens, 64_000, "an output limit equal to the window falls back to the default");
    assert.equal(profiles["gem-online"].maxTokens, 65_536, "an unusable catalog value lets exact online info fill it");
    assert.equal(profiles["no-window"].contextWindow, 262_144);
    assert.equal(profiles["no-window"].maxTokens, 64_000, "the default window bounds a catalog output limit too");
    assert.equal(profiles.fine.maxTokens, 128_000, "a usable catalog value is kept as listed");
    assert.equal(profiles.tight.maxTokens, 16_384, "an override above its own window is kept to half the window");
    for (const p of Object.values(profiles)) assert.ok(p.maxTokens < p.contextWindow, `${p.id} leaves room for input`);
    const view = (await h.controller.statusPayload()).accounts[0].status.allModels.find((m) => m.id === "gem-equal");
    assert.equal(view.maxTokens, 64_000, "the Models tab shows what the route receives");
  });

  it("keeps the global switch in the state file and reports toggles", async () => {
    assert.equal(normalizeState({ accounts: [] }).onlineModelInfo, true, "on unless switched off");
    assert.equal(normalizeState({ onlineModelInfo: false, accounts: [] }).onlineModelInfo, false);
    assert.equal(normalizeState({ provider: "cli-proxy" }).onlineModelInfo, true, "a v1 file migrates with the default");
    const toggles = [];
    const h = harness({ accounts: [{ id: "default", baseURL: "http://b.test" }] }, {}, {
      fetch: recordedFetch({ "b.test": "server-b" }),
      onModelInfoToggled: (on) => toggles.push(on),
    });
    let payload = await h.controller.updateGlobals({ onlineModelInfo: false });
    assert.equal(payload.global.onlineModelInfo, false);
    assert.equal(h.state().onlineModelInfo, false);
    await h.controller.updateGlobals({ refreshIntervalSeconds: 120 });
    payload = await h.controller.updateAccount("default", { onlineModelInfo: true, displayName: "Server B" });
    assert.equal(payload.global.onlineModelInfo, true);
    assert.deepEqual(toggles, [false, true]);
  });
});

describe("online model info in the mounted plugin", () => {
  it("saves the switch through the settings route and reports its state", async () => {
    const calls = [];
    const fetch = async (url, init) => {
      calls.push(String(url));
      return recordedFetch({ "b.test": "server-b" })(url, init);
    };
    const m = mountPlugin({
      state: { onlineModelInfo: true, accounts: [{ id: "default", baseURL: "http://b.test", selectedModels: ["claude-opus-5-5"] }] },
      fetchImpl: fetch,
    });
    try {
      let res = await m.call("GET", "/api/dsh-cliproxyapi/status");
      assert.equal(res.body.global.onlineModelInfo, true);
      assert.ok(["idle", "loading", "error"].includes(res.body.global.modelInfo.state));
      res = await m.call("POST", "/api/dsh-cliproxyapi/save", { onlineModelInfo: false });
      assert.equal(res.code, 200, res.body?.error);
      assert.equal(res.body.global.onlineModelInfo, false);
      assert.equal(res.body.global.modelInfo.state, "off");
      assert.ok(!calls.some((url) => /models\.dev|openrouter/.test(url)), "nothing is downloaded before the delayed first look, or once off");
    } finally {
      m.dispose();
    }
  });
});
