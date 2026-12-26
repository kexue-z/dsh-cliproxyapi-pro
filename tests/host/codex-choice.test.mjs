import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { codexTarget, saveCodexChoice } from "../../lib/host/codex.js";
import { normalizeState, patchAccount, CODEX_TRANSPORTS } from "../../lib/host/accounts.js";

function fixture() {
  const accounts = [
    { id: "a", enabled: true, provider: "a", displayName: "A", baseURL: "https://a.test", apiKeyEnv: "KEY_A", selectedModels: [] },
    { id: "b", enabled: true, provider: "b", displayName: "B", baseURL: "https://b.test", apiKeyEnv: "KEY_B", selectedModels: [] },
  ];
  const models = ["m1", "m2"];
  const runtimes = new Map();
  const routes = {};
  for (const account of accounts) {
    const root = account.baseURL;
    const provider = `${account.provider}-responses`;
    const route = { api: "openai-responses", baseURL: `${root}/v1`, apiKeyEnv: account.apiKeyEnv, models: models.map((id) => ({ id })) };
    routes[provider] = route;
    runtimes.set(account.id, {
      currentStatus: { endpoint: root, state: "connected" },
      activeRoutes: { [provider]: route },
      syncedModels: models.map((id) => ({
        route: provider, id, provider: "openai", ownedBy: "openai",
        codex: { version: "v8.1.36", tiers: ["priority", "ultrafast"], persistent: true },
      })),
    });
  }
  const deps = { readExistingPiAiRoute: (provider) => routes[provider], cpaVersion: () => "v8.1.36" };
  return { state: { version: 2, accounts }, runtimes, deps };
}

function readTarget(ctx, provider = "a-responses", model = "m1", state = ctx.state) {
  return codexTarget(state, ctx.runtimes, ctx.deps, provider, model);
}

function readView(ctx, provider = "a-responses", model = "m1", state = ctx.state) {
  return readTarget(ctx, provider, model, state)?.view;
}

function save(ctx, patch, target = readTarget(ctx), state = ctx.state) {
  let written;
  let writes = 0;
  const view = saveCodexChoice(state, target, patch, (next) => { written = next; writes += 1; });
  assert.equal(writes, 1);
  return { state: written, view };
}

// Simulate a state.json write/read plus activation normalization.
function reload(state) {
  return normalizeState(JSON.parse(JSON.stringify(state)));
}

describe("codex transport choice", () => {
  it("always exposes transport on view and defaults to auto", () => {
    const ctx = fixture();
    const view = readView(ctx);
    assert.ok(Object.hasOwn(view, "transport"));
    assert.equal(view.transport, "auto");
    for (const mode of CODEX_TRANSPORTS) {
      const { state, view: saved } = save(ctx, { scope: view.scope, transport: mode });
      assert.equal(saved.transport, mode);
      assert.equal(readView(ctx, "a-responses", "m1", state).transport, mode);
      assert.equal(readView(ctx, "a-responses", "m1", reload(state)).transport, mode);
    }
  });

  it("omits transport when auto and deletes the entry when all settings are default", () => {
    const ctx = fixture();
    const scope = readView(ctx).scope;

    const autoOnly = save(ctx, { scope, transport: "auto" });
    assert.deepEqual(autoOnly.state.accounts[0].codexChoices, []);
    assert.ok(!JSON.stringify(autoOnly.state).includes("transport"));

    const nonAuto = save(ctx, { scope, transport: "websocket" }).state;
    assert.deepEqual(nonAuto.accounts[0].codexChoices, [
      { model: "m1", scope, backend: false, tier: "standard", transport: "websocket" },
    ]);
    assert.equal(readView(ctx, "a-responses", "m1", reload(nonAuto)).transport, "websocket");

    // Explicit auto is stored as an omitted field, not `transport: "auto"`.
    const withPriority = save(ctx, { scope, tier: "priority" }, readTarget(ctx), nonAuto).state;
    const backToAuto = save(ctx, { scope, transport: "auto" }, readTarget(ctx, "a-responses", "m1", withPriority), withPriority).state;
    assert.deepEqual(backToAuto.accounts[0].codexChoices, [
      { model: "m1", scope, backend: false, tier: "priority" },
    ]);
    assert.ok(!("transport" in backToAuto.accounts[0].codexChoices[0]));

    const cleared = save(ctx, { scope, tier: "standard", backend: false }, readTarget(ctx, "a-responses", "m1", backToAuto), backToAuto).state;
    assert.deepEqual(cleared.accounts[0].codexChoices, []);
    assert.ok(!JSON.stringify(cleared).includes("transport"));

    const explicitTransportAuto = save(ctx, { scope, transport: "auto", tier: "standard" }, readTarget(ctx, "a-responses", "m1", reload(nonAuto)), reload(nonAuto)).state;
    assert.deepEqual(explicitTransportAuto.accounts[0].codexChoices, []);
  });

  it("keeps transport when tier or backend changes and keeps tier/backend when transport changes", () => {
    const ctx = fixture();
    let state = ctx.state;
    const run = (patch) => {
      const target = readTarget(ctx, "a-responses", "m1", state);
      const result = save(ctx, { scope: target.view.scope, ...patch }, target, state);
      state = result.state;
      const current = readView(ctx, "a-responses", "m1", reload(state));
      assert.equal(current.transport, result.view.transport);
      return result.view;
    };

    assert.equal(run({ transport: "websocket-cached" }).transport, "websocket-cached");
    let view = run({ tier: "priority" });
    assert.equal(view.transport, "websocket-cached");
    assert.equal(view.tier, "priority");

    view = run({ backend: true });
    assert.equal(view.transport, "websocket-cached");
    assert.equal(view.backend, true);

    view = run({ tier: "standard", backend: false });
    assert.equal(view.transport, "websocket-cached");
    assert.equal(view.tier, "standard");
    assert.equal(view.backend, false);

    view = run({ transport: "sse" });
    assert.equal(view.transport, "sse");
    view = run({ tier: "priority", backend: true });
    assert.equal(view.transport, "sse");
    assert.equal(view.tier, "priority");
    assert.equal(view.backend, true);

    // Generic account patches preserve composer choices while connection scope is unchanged.
    const account = reload(state).accounts[0];
    const patched = patchAccount(account, { displayName: "Renamed", transport: "auto", codexChoices: [] });
    assert.equal(patched.transport, undefined);
    assert.deepEqual(patched.codexChoices, account.codexChoices);
    assert.equal(patched.codexChoices[0].transport, "sse");
  });

  it("isolates choices by scope, account and model", () => {
    const ctx = fixture();
    let state = ctx.state;
    const saveFor = (provider, model, patch) => {
      const target = readTarget(ctx, provider, model, state);
      state = save(ctx, { scope: target.view.scope, ...patch }, target, state).state;
    };

    saveFor("a-responses", "m1", { transport: "websocket", tier: "priority" });
    const aChoicesAfterFirst = state.accounts[0];
    saveFor("a-responses", "m2", { transport: "sse" });
    assert.equal(state.accounts[0].codexChoices.find((c) => c.model === "m1"), aChoicesAfterFirst.codexChoices[0]);
    assert.equal(state.accounts[1].codexChoices, undefined);
    const aBeforeBSave = state.accounts[0];

    saveFor("b-responses", "m1", { transport: "websocket-cached", backend: true });
    assert.equal(state.accounts[0], aBeforeBSave);
    const a1 = readView(ctx, "a-responses", "m1", state);
    assert.equal(a1.transport, "websocket");
    assert.equal(a1.tier, "priority");
    const a2 = readView(ctx, "a-responses", "m2", state);
    assert.equal(a2.transport, "sse");
    assert.equal(a2.tier, "standard");
    const b1 = readView(ctx, "b-responses", "m1", state);
    assert.equal(b1.transport, "websocket-cached");
    assert.equal(b1.backend, true);
    assert.equal(readView(ctx, "b-responses", "m2", state).transport, "auto");

    // A matching model entry under another scope is never applied.
    const foreign = structuredClone(state);
    foreign.accounts[0].codexChoices.push({ model: "m1", scope: "other-scope", backend: false, tier: "standard", transport: "sse" });
    assert.equal(readView(ctx, "a-responses", "m1", foreign).transport, "websocket");

    // Changing the endpoint changes scope, so the previous scope's mode does not leak.
    const moved = structuredClone(state);
    moved.accounts[0].baseURL = "https://a2.test";
    const movedRt = movedRuntimes(ctx, "https://a2.test");
    const movedDeps = { ...ctx.deps, readExistingPiAiRoute: () => movedRt.get("a").activeRoutes["a-responses"] };
    const movedView = codexTarget(moved, movedRt, movedDeps, "a-responses", "m1").view;
    assert.notEqual(movedView.scope, a1.scope);
    assert.equal(movedView.transport, "auto");
  });

  it("reads legacy entries without transport and normalizes missing or invalid persisted transport to auto", () => {
    const ctx = fixture();
    const scope = readView(ctx).scope;
    const legacy = structuredClone(ctx.state);
    legacy.accounts[0].codexChoices = [{ model: "m1", scope, backend: true, tier: "priority" }];

    const legacyView = readView(ctx, "a-responses", "m1", legacy);
    assert.equal(legacyView.transport, "auto");
    assert.equal(legacyView.backend, true);
    assert.equal(legacyView.tier, "priority");

    const normalizedLegacy = reload(legacy);
    assert.deepEqual(normalizedLegacy.accounts[0].codexChoices, [
      { model: "m1", scope, backend: true, tier: "priority" },
    ]);

    for (const bad of [null, "", "grpc", "WebSocket", "websocket_cached", "WS", 0, 1, true, false, {}, ["sse"]]) {
      const raw = structuredClone(legacy);
      raw.accounts[0].codexChoices[0].transport = bad;
      assert.equal(readView(ctx, "a-responses", "m1", raw).transport, "auto", `raw ${JSON.stringify(bad)}`);
      const normalized = normalizeState(raw);
      assert.equal(normalized.accounts[0].codexChoices.length, 1);
      assert.ok(!("transport" in normalized.accounts[0].codexChoices[0]), `normalized ${JSON.stringify(bad)}`);
      assert.equal(readView(ctx, "a-responses", "m1", normalized).transport, "auto");
      assert.deepEqual(normalizeState(normalized), normalized);
    }

    for (const good of ["websocket", "websocket-cached", "sse"]) {
      const raw = structuredClone(legacy);
      raw.accounts[0].codexChoices[0].transport = good;
      assert.equal(normalizeState(raw).accounts[0].codexChoices[0].transport, good);
    }
  });

  it("never persists diagnostics or extra fields from patch or view and strips them on normalize", () => {
    const ctx = fixture();
    const target = readTarget(ctx);
    const lastTransport = { protocol: "websocket", reused: true, incremental: true, retries: 0 };
    target.view.lastTransport = lastTransport;
    target.view.diagnostics = { secret: "nope" };

    let written;
    const returned = saveCodexChoice(ctx.state, target, {
      scope: target.view.scope,
      transport: "websocket",
      lastTransport,
      diagnostics: { retries: 99 },
      retries: 99,
    }, (next) => { written = next; });

    const entry = written.accounts[0].codexChoices[0];
    assert.deepEqual(Object.keys(entry).sort(), ["backend", "model", "scope", "tier", "transport"]);
    assert.equal(entry.transport, "websocket");
    assert.equal(returned.transport, "websocket");
    assert.deepEqual(returned.lastTransport, lastTransport);
    assert.ok(!JSON.stringify(written).includes("lastTransport"));
    assert.ok(!JSON.stringify(written).includes("diagnostics"));

    // Old persisted files carrying diagnostics get cleaned by normalizeState.
    const dirty = structuredClone(written);
    dirty.accounts[0].codexChoices[0].lastTransport = lastTransport;
    dirty.accounts[0].codexChoices[0].fallback = "network";
    const clean = normalizeState(dirty);
    assert.deepEqual(clean.accounts[0].codexChoices[0], {
      model: entry.model, scope: entry.scope, backend: false, tier: "standard", transport: "websocket",
    });
  });

  it("rejects invalid transport values including null atomically without writing", () => {
    const ctx = fixture();
    const initial = save(ctx, { scope: readView(ctx).scope, transport: "websocket", tier: "priority" }).state;
    const snapshot = structuredClone(initial);
    const target = readTarget(ctx, "a-responses", "m1", initial);

    const invalidValues = [null, "", "auto-websocket", "websocket_cached", "SSE", "http", "default", 0, 1, 2, true, false, {}, [], ["sse"]];
    for (const bad of invalidValues) {
      for (const patch of [{ scope: target.view.scope, transport: bad }, { scope: target.view.scope, transport: bad, tier: "standard", backend: false }]) {
        let writes = 0;
        assert.throws(() => saveCodexChoice(initial, target, patch, () => { writes += 1; }), /unsupported-option/);
        assert.equal(writes, 0, `must not write for ${JSON.stringify(patch.transport)}`);
        assert.deepEqual(initial, snapshot);
      }
      assert.equal(readView(ctx, "a-responses", "m1", initial).transport, "websocket");
    }

    // Existing tier/backend and scope checks still hold when transport is supplied.
    for (const [patch, pattern] of [
      [{ scope: target.view.scope, transport: "sse", tier: "bogus" }, /unsupported-option/],
      [{ scope: target.view.scope, transport: "sse", backend: "yes" }, /unsupported-option/],
      [{ scope: "stale", transport: "sse" }, /stale-selection/],
    ]) {
      assert.throws(() => saveCodexChoice(initial, target, patch, () => { throw new Error("unexpected write"); }), pattern);
    }

    // Callers passing a legacy view without transport and omitting transport in patch still succeed.
    const legacyTarget = { view: { ...target.view } };
    delete legacyTarget.view.transport;
    let legacyWrite;
    const legacySaved = saveCodexChoice(initial, legacyTarget, { scope: target.view.scope, backend: false }, (next) => { legacyWrite = next; });
    assert.equal(legacySaved.transport, "auto");
    assert.equal(legacySaved.tier, "priority");
    assert.ok(!("transport" in legacyWrite.accounts[0].codexChoices[0]));
  });
});

function movedRuntimes(ctx, root) {
  const rt = ctx.runtimes.get("a");
  return new Map([
    ...ctx.runtimes,
    ["a", { ...rt, currentStatus: { endpoint: root, state: "connected" },
      activeRoutes: { "a-responses": { ...rt.activeRoutes["a-responses"], baseURL: `${root}/v1` } } }],
  ]);
}
