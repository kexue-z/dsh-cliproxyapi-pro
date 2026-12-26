import { test } from "node:test";
import assert from "node:assert/strict";
import { clientHarness, content, nodes, flushClient } from "../helpers/client-harness.mjs";

const selection = { provider: "cli-proxy-responses", model: "team/alias" };
const data = { ...selection, scope: "current", displayName: "A", tiers: ["priority"], tier: "standard", backend: false };

test("opening never spends credits; the top-left bolt toggles Fast and a failed save leaves it off", async () => {
  const h = clientHarness({ update: data, loading: false, fetch: async (_, init) => {
    if (!init.body) return Response.json({ ok: true, codex: data });
    assert.equal(JSON.parse(init.body).tier, "priority");
    return Response.json({ ok: false }, { status: 400 });
  } });
  const render = () => h.rerender("CodexControl", { ...selection, t: (k) => h.zh[k] });
  const button = render().children[0];
  h.flushEffects();
  await flushClient();
  assert.match(button.props.title, /消耗更多额度/);
  await button.props.onClick();
  const speed = (tree) => nodes(tree, (n) => n.props?.className?.includes("dcpa-speed"))[0];
  assert.equal(speed(render()).props["aria-checked"], false);
  await speed(render()).props.onClick();
  const failed = render();
  assert.equal(speed(failed).props["aria-checked"], false);
  assert.match(content(failed), /未能确认/);
  h.unmount();
});

test("three speeds open the menu; endpoint switch changes only the selected route/model", async () => {
  const initial = { ...data, tiers: ["priority", "ultrafast"], tier: "priority" };
  const writes = [];
  const h = clientHarness({ update: initial, loading: false, fetch: async (_, init) => {
    const patch = init.body ? JSON.parse(init.body) : {};
    if (init.body) writes.push(patch);
    return Response.json({ ok: true, codex: { ...initial, ...patch } });
  } });
  const render = () => h.rerender("CodexControl", { ...selection, t: (k) => h.en[k] });
  const first = render();
  h.flushEffects();
  await flushClient();
  first.children[0].props.onClick();
  await flushClient();
  nodes(render(), (n) => n.props?.className?.includes("dcpa-speed"))[0].props.onClick();
  const menu = render();
  assert.match(content(menu), /Ultra Fast/);
  assert.match(content(menu), /more credits/);
  assert.equal(writes.length, 0);
  await nodes(menu, (n) => n.props?.role === "switch")[0].props.onClick();
  assert.deepEqual(writes, [{ ...selection, scope: "current", backend: true }]);
  assert.match(content(render()), /backend-api\/codex\/responses/);
  h.unmount();
});

function effortHarness(select, defaultEffort = "medium") {
  const h = clientHarness({ update: data, loading: true, fetch: async () => Response.json({ ok: true, codex: data }) });
  const efforts = ["low", "medium", "high", "max"].map((id) => ({ id, name: id }));
  const state = { current: { ...selection, reasoningEffort: "medium" }, groups: [
    { id: "other", models: [{ id: selection.model }] },
    { id: selection.provider, models: [{ id: selection.model, reasoning: { efforts, defaultEffort } }] },
  ] };
  const store = { getSnapshot: () => state };
  const props = { ...selection, store, resolvePicker: () => ({ store, select }), t: (k) => h.zh[k] };
  const render = () => h.rerender("CodexControl", props);
  const slider = () => nodes(render(), (n) => n.props?.role === "slider")[0]?.props;
  const pointer = (clientX, pointerId = 1) => ({ clientX, pointerId, button: 0, currentTarget: {
    setPointerCapture() {}, focus() {}, getBoundingClientRect: () => ({ left: 0, width: 328 }),
  } });
  const key = (key) => slider().onKeyDown({ key, preventDefault() {}, stopPropagation() {} });
  render();
  h.flushEffects();
  return { h, state, render, slider, pointer, key };
}

test("drag previews smoothly, ignores other pointers, cancels or commits the nearest DSH level once", async () => {
  const picks = [];
  const { h, slider, pointer, state } = effortHarness(async (pick) => { picks.push(pick); state.current = pick; return { ok: true }; });
  assert.equal(slider()["aria-valuetext"], "中等");
  slider().onPointerDown(pointer(120));
  slider().onPointerMove(pointer(284));
  assert.equal(slider().style["--at"], "90%");
  assert.equal(slider()["aria-valuetext"], "最高");
  slider().onPointerUp(pointer(20, 2));
  assert.equal(slider()["aria-valuetext"], "最高");
  slider().onPointerCancel(pointer(284));
  slider().onPointerUp(pointer(284));
  assert.equal(slider()["aria-valuetext"], "中等");
  assert.equal(picks.length, 0);
  slider().onPointerDown(pointer(20));
  await slider().onPointerUp(pointer(283));
  assert.deepEqual(JSON.parse(JSON.stringify(picks)), [{ ...selection, reasoningEffort: "max" }]);
  h.unmount();
});

test("keyboard, reset and host rejection use the existing session selection, never a guessed level", async () => {
  const picks = [];
  const { h, slider, render, key, state } = effortHarness(async (pick) => {
    picks.push(pick);
    if (pick.reasoningEffort === "max") return { ok: false };
    state.current = pick;
    return { ok: true };
  });
  await key("End");
  assert.match(content(render()), /未能确认/);
  assert.equal(slider()["aria-valuetext"], "中等");
  await key("ArrowRight");
  assert.equal(slider()["aria-valuetext"], "高");
  await nodes(render(), (n) => n.props?.className?.includes("dcpa-reset"))[0].props.onClick();
  await key("Home");
  assert.deepEqual(picks.map((p) => p.reasoningEffort), ["max", "high", "medium", "low"]);
  state.current.reasoningEffort = "unknown";
  assert.equal(slider(), undefined);
  state.groups = [];
  assert.equal(slider(), undefined);
  h.unmount();
});

test("a successful selection stays at the submitted level until DSH projects the new choice", async () => {
  let saved;
  const { h, slider, state, pointer } = effortHarness(async (p) => { saved = p; return { ok: true }; });
  slider().onPointerDown(pointer(114));
  slider().onPointerMove(pointer(214));
  await slider().onPointerUp(pointer(214));
  assert.equal(slider()["aria-valuetext"], "高");
  h.flushEffects();
  state.current = saved;
  slider();
  h.flushEffects();
  assert.equal(slider()["aria-valuetext"], "高");
  assert.equal(slider()["aria-disabled"], false);
  h.unmount();
  assert.equal(h.timers.size, 0);
});

test("a missing DSH projection times out and shows the actual level", async () => {
  const { h, slider, render, key } = effortHarness(async () => ({ ok: true }));
  await key("ArrowRight");
  assert.equal(slider()["aria-valuetext"], "高");
  h.flushEffects();
  [...h.timers.values()].find((timer) => timer.ms === 2500).fn();
  assert.equal(slider()["aria-valuetext"], "中等");
  assert.equal(slider()["aria-disabled"], false);
  assert.match(content(render()), /未能确认/);
  h.unmount();
});

test("catalog change or a pending model switch prevents a stale effort submission", async () => {
  let count = 0;
  const { h, slider, state, pointer } = effortHarness(async () => { count++; });
  const before = slider();
  before.onPointerDown(pointer(20));
  state.groups[1].models[0].reasoning.efforts.pop();
  await before.onPointerUp(pointer(314));
  const now = slider();
  now.onPointerDown(pointer(20));
  state.pending = { ...selection, model: "another" };
  await now.onPointerUp(pointer(314));
  assert.equal(count, 0);
  h.unmount();
});

test("provider default omits the effort field; late rejection cannot update an unmounted control", async () => {
  let pick, finish;
  const { h, key, state } = effortHarness((value) => { pick = value; return new Promise((resolve) => { finish = resolve; }); });
  delete state.groups[1].models[0].reasoning.defaultEffort;
  const pending = key("Home");
  assert.deepEqual(JSON.parse(JSON.stringify(pick)), selection);
  h.unmount();
  finish({ ok: false });
  await pending;
  assert.equal(h.afterUnmountWrites, 0);
});

test("Persistent click and hold are session-only, cancel cleanly and restore the previous slider", async () => {
  const writes = [];
  const initial = { ...data, supportsPersistent: true, persistent: false };
  const h = clientHarness({ update: initial, loading: true, fetch: async (_, init) => {
    const change = init.body ? JSON.parse(init.body) : {};
    if (init.body) writes.push(change);
    return Response.json({ ok: true, codex: { ...initial, ...change } });
  } });
  const efforts = ["low", "high"].map((id) => ({ id, name: id }));
  const store = { getSnapshot: () => ({ current: { ...selection, reasoningEffort: "high" },
    groups: [{ id: selection.provider, models: [{ id: selection.model, reasoning: { efforts, defaultEffort: "low" } }] }] }) };
  const render = () => h.rerender("CodexControl", { ...selection, store, sessionId: "chat-1", t: (key) => h.zh[key], resolvePicker: () => null });
  const infinity = () => nodes(render(), (n) => n.props?.className === "dcpa-infinity")[0].props;
  const slider = () => nodes(render(), (n) => n.props?.role === "slider")[0]?.props;
  render();
  h.flushEffects();
  await flushClient();
  const event = { pointerId: 1, clientX: 322, clientY: 20, button: 0, currentTarget: { focus() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, width: 300, right: 300, top: 0, bottom: 42 }) } };
  const hold = () => {
    slider().onPointerDown({ ...event, clientX: 280 });
    slider().onPointerMove(event);
    assert.match(content(render()), /继续按住/);
  };
  hold();
  slider().onPointerUp(event);
  assert.equal(writes.length, 0);
  hold();
  slider().onPointerCancel(event);
  assert.equal(h.timers.size, 0);
  const outside = { ...event, clientX: 600, clientY: -75 };
  hold();
  slider().onPointerMove(outside);
  assert.match(content(render()), /继续按住/);
  slider().onPointerMove({ ...event, clientX: 280 });
  assert.equal(h.timers.size, 0);
  await slider().onPointerUp({ ...event, clientX: 280 });
  assert.equal(writes.length, 0);
  // A fast flick may skip every sample inside the button itself.
  slider().onPointerDown({ ...event, clientX: 280 });
  slider().onPointerMove(outside);
  const timer = [...h.timers.values()].find((timer) => timer.ms === 650);
  slider().onPointerMove({ ...outside, clientY: 140 });
  assert.ok([...h.timers.values()].includes(timer));
  timer.fn();
  assert.match(content(render()), /松开启用/);
  await slider().onPointerUp(outside);
  assert.deepEqual(writes, [{ ...selection, sessionId: "chat-1", scope: "current", persistent: true }]);
  assert.equal(infinity()["aria-checked"], true);
  assert.equal(slider(), undefined);
  await infinity().onClick();
  assert.equal(slider()["aria-valuetext"], "高");
  assert.equal(writes.at(-1).persistent, false);
  hold();
  [...h.timers.values()].find((t) => t.ms === 650).fn();
  // A small wobble to the edge on mouseup must use the same held threshold.
  await slider().onPointerUp({ ...event, clientX: 300 });
  assert.equal(infinity()["aria-checked"], true);
  h.unmount();
});

test("Opus uses the matched CPA default without adding a sixth stop or pinning reset", async t => {
  const provider = "cli-proxy-messages", model = "oma/claude-opus-5-6";
  const matched = { id: model, route: provider, defaultEffort: "medium" };
  const account = { enabled: true, routes: [provider], pickerModels: [{ ...matched, route: "other", defaultEffort: "max" }, matched] };
  const quotaStore = { getSnapshot: () => ({ data: { accounts: [account] } }) };
  const reasoning = { efforts: ["low", "medium", "high", "xhigh", "max"].map(id => ({ id })) };
  const state = { current: { provider, model }, groups: [{ id: provider, models: [{ id: model, reasoning }] }] };
  const directory = { getSnapshot: () => state };
  const picker = { store: directory, select: async pick => { state.current = { ...pick }; return { ok: true }; } };
  const badge = clientHarness(), h = clientHarness();
  t.after(() => { h.unmount(); badge.unmount(); });
  const props = { quotaStore, directory, resolvePicker: () => picker, t: k => h.zh[k] };
  const render = () => h.rerender("CodexControl", badge.rerender("CodexBadge", props).props);
  const slider = () => nodes(render(), n => n.props?.role === "slider")[0].props;
  render(); h.flushEffects();
  assert.equal(slider()["aria-valuemax"], 4);
  assert.equal(slider()["aria-valuenow"], 1);
  await slider().onKeyDown({ key: "End", preventDefault() {}, stopPropagation() {} });
  assert.equal(state.current.reasoningEffort, "max");
  await nodes(render(), n => n.props?.className?.includes("dcpa-reset"))[0].props.onClick();
  assert.deepEqual(state.current, { provider, model });
  assert.equal(slider()["aria-valuenow"], 1);
  reasoning.defaultEffort = "high";
  assert.equal(slider()["aria-valuenow"], 2);
  delete reasoning.defaultEffort;
  matched.defaultEffort = "unsupported";
  assert.equal(slider()["aria-valuemax"], 5);
});

test("other synchronized CPA models have only their session's reasoning slider, even without a quota key", async () => {
  for (const provider of ["team", "team-gemini", "team-messages", "team-responses"]) {
    const model = "shared-name";
    const account = { enabled: true, keyConfigured: false, routes: [provider], pickerModels: [{ id: model, route: provider }] };
    const quotaStore = { getSnapshot: () => ({ data: { accounts: [account] } }) };
    const reasoning = { efforts: [{ id: "low" }, { id: "high" }, { id: "persistent" }], defaultEffort: "low" };
    const state = { current: { provider, model }, groups: [{ id: provider, models: [{ id: model, reasoning }] }] };
    const directory = { getSnapshot: () => state };
    const picker = { store: directory, select: async (pick) => { state.current = pick; return { ok: true }; } };
    const badge = clientHarness();
    const props = { quotaStore, directory, resolvePicker: () => picker, t: (k) => badge.zh[k] };
    const entry = () => badge.rerender("CodexBadge", props);
    const control = entry().props;
    assert.equal(control.managed, true);
    account.pickerModels[0].route = "another";
    assert.ok(!entry()?.props.managed);
    account.pickerModels[0].route = provider;
    account.enabled = false;
    assert.ok(!entry()?.props.managed);
    const requests = [];
    const h = clientHarness({ fetch: async (url, init) => {
      requests.push(init.method ?? "GET");
      return Response.json({ ok: true, codex: null });
    } });
    const render = () => h.rerender("CodexControl", control);
    render(); h.flushEffects(); await flushClient();
    assert.equal(nodes(render(), (n) => n.props?.role === "switch" || n.type === "details").length, 0);
    assert.doesNotMatch(content(render()), /Persistent|加速|接口|∞/);
    const rail = nodes(render(), (n) => n.props?.role === "slider")[0].props;
    assert.equal(rail["aria-valuemax"], 1);
    await rail.onKeyDown({ key: "End", preventDefault() {}, stopPropagation() {} });
    assert.deepEqual({ ...state.current }, { provider, model, reasoningEffort: "high" });
    assert.deepEqual(requests, provider.endsWith("-responses") ? ["GET"] : []);
    reasoning.efforts = [{ id: "high" }];
    reasoning.defaultEffort = "high";
    assert.equal(render(), null);
    h.unmount(); badge.unmount();
  }
});

const transportOptions = (tree) => nodes(tree, (n) => n.type === "option").map((n) => n.props.value);
const transportSelect = (tree) => nodes(tree, (n) => n.type === "select" && n.props.className === "dcpa-codex-transport-select")[0];
const settingsDetails = (tree) => nodes(tree, (n) => n.type === "details" && n.props.className === "dcpa-codex-settings")[0];

test("route details offers four localized transport modes, saves only transport and keeps speed/backend independent", async () => {
  for (const lang of ["zh", "en"]) {
    let server = { ...data, tier: "priority", tiers: ["priority", "ultrafast"], backend: true };
    const posts = [];
    const h = clientHarness({ loading: false, fetch: async (url, init) => {
      if (!init.body) return Response.json({ ok: true, codex: server });
      const body = JSON.parse(init.body);
      posts.push({ url, body });
      server = { ...server, ...body };
      return Response.json({ ok: true, codex: server });
    } });
    const t = (k) => h[lang][k];
    const render = () => h.rerender("CodexControl", { ...selection, sessionId: "s-transport", t });
    render();
    h.flushEffects();
    await flushClient();
    assert.equal(transportSelect(render()), undefined);
    render().children[0].props.onClick();
    await flushClient();
    const details = settingsDetails(render());
    assert.ok(details);
    assert.equal(details.props.open, undefined);
    assert.equal(transportSelect(render()).props.value, "auto");
    assert.deepEqual(transportOptions(render()), ["auto", "websocket", "websocket-cached", "sse"]);
    assert.equal(transportSelect(render()).props["aria-label"], t("codexTransport"));
    assert.ok(content(render()).includes(t("codexTransportAuto")));
    assert.ok(content(render()).includes(t("codexTransportWebsocket")));
    assert.ok(content(render()).includes(t("codexTransportWebsocketCached")));
    assert.ok(content(render()).includes(t("codexTransportSse")));

    const hintKey = { auto: "codexTransportHintAuto", websocket: "codexTransportHintWebsocket", "websocket-cached": "codexTransportHintWebsocketCached", sse: "codexTransportHintSse" };
    for (const next of ["websocket", "websocket-cached", "sse", "auto"]) {
      await transportSelect(render()).props.onChange({ target: { value: next } });
      const last = posts.at(-1);
      assert.equal(last.url, h.API.codexSave);
      assert.deepEqual(last.body, { ...selection, sessionId: "s-transport", scope: "current", transport: next });
      assert.equal(transportSelect(render()).props.value, next);
      const backendSwitch = nodes(render(), (n) => n.props?.className?.includes("dcpa-codex-route"))[0];
      assert.equal(backendSwitch.props["aria-checked"], true);
      assert.ok(content(render()).includes(t(hintKey[next])));
      assert.equal(server.tier, "priority");
      assert.equal(server.backend, true);
    }

    // Invalid select values never issue a write.
    const before = posts.length;
    await transportSelect(render()).props.onChange({ target: { value: "http3" } });
    assert.equal(posts.length, before);

    // Endpoint switch and speed changes omit transport, preserving the stored choice.
    await transportSelect(render()).props.onChange({ target: { value: "websocket-cached" } });
    await nodes(render(), (n) => n.props?.className?.includes("dcpa-codex-route"))[0].props.onClick();
    assert.equal(posts.at(-1).body.transport, undefined);
    assert.equal(server.transport, "websocket-cached");
    assert.equal(server.backend, false);
    nodes(render(), (n) => n.props?.className?.includes("dcpa-speed"))[0].props.onClick();
    await nodes(render(), (n) => n.props?.["aria-pressed"] !== undefined && n.children.includes(t("codexUltra")))[0].props.onClick();
    assert.equal(posts.at(-1).body.transport, undefined);
    assert.equal(server.transport, "websocket-cached");
    assert.equal(server.tier, "ultrafast");
    h.unmount();
  }
});

test("opening popover refreshes diagnostics once per open without extra timers", async () => {
  let gets = 0;
  let lastTransport = { protocol: "websocket", reused: false, incremental: false, retries: 0 };
  const h = clientHarness({ loading: false, fetch: async (_, init) => {
    if (!init.body) {
      gets++;
      return Response.json({ ok: true, codex: { ...data, transport: "auto", lastTransport } });
    }
    return Response.json({ ok: false }, { status: 400 });
  } });
  const render = () => h.rerender("CodexControl", { ...selection, t: (k) => h.zh[k] });
  render();
  h.flushEffects();
  await flushClient();
  const initialGets = gets;
  lastTransport = { protocol: "sse", reused: false, incremental: false, retries: 2, fallback: "network", recovered: true };
  render().children[0].props.onClick();
  await flushClient();
  assert.equal(gets, initialGets + 1);
  assert.match(content(render()), /SSE新建连接全量输入重试 2 次回退：网络异常失效已恢复/);

  render().children[0].props.onClick();
  h.flushEffects();
  lastTransport = { protocol: "websocket", reused: true, incremental: true, retries: 0 };
  render().children[0].props.onClick();
  await flushClient();
  assert.equal(gets, initialGets + 2);
  assert.match(content(render()), /WebSocket复用连接增量续接重试 0 次/);
  assert.doesNotMatch(content(render()), /回退：|失效已恢复/);
  assert.equal(h.timers.size, 0);
  h.unmount();
});

test("lastTransport renders every fallback reason bilingually and never leaks unknown or sensitive fields", async () => {
  for (const lang of ["zh", "en"]) {
    let current = { protocol: "websocket", reused: true, incremental: true, retries: 1 };
    const h = clientHarness({ loading: false, fetch: async () => Response.json({ ok: true, codex: { ...data, transport: "websocket", lastTransport: current } }) });
    const t = (k) => h[lang][k];
    const render = () => h.rerender("CodexControl", { ...selection, t });
    const reopen = async () => {
      render().children[0].props.onClick();
      h.flushEffects();
      render().children[0].props.onClick();
      await flushClient();
    };
    render();
    h.flushEffects();
    await flushClient();
    render().children[0].props.onClick();
    await flushClient();
    assert.ok(content(render()).includes(lang === "zh" ? "复用连接增量续接重试 1 次" : "Reused connectionIncrementalRetries: 1"));

    for (const reason of ["unsupported", "network", "timeout", "unavailable"]) {
      current = {
        protocol: "sse", reused: false, incremental: false, retries: 3, fallback: reason, recovered: true,
        apiKey: "sk-secret-999", authorization: "Bearer tok-secret", url: "https://internal.example/?token=secret",
        error: "raw upstream stack secret", headers: { cookie: "session=secret" },
      };
      await reopen();
      const text = content(render());
      const serialized = JSON.stringify(render());
      assert.ok(text.includes(t(`codexFallback${reason[0].toUpperCase() + reason.slice(1)}`)), `${lang} ${reason}`);
      assert.ok(text.includes(lang === "zh" ? "重试 3 次" : "Retries: 3"));
      assert.ok(text.includes(t("codexRecovered")));
      assert.ok(text.includes(t("codexLinkNew")) && text.includes(t("codexLinkFull")));
      for (const leak of ["sk-secret-999", "tok-secret", "internal.example", "raw upstream", "cookie", "session=secret"]) {
        assert.ok(!serialized.includes(leak), `must not render ${leak}`);
      }
      assert.equal(nodes(render(), (n) => n.props?.className === "dcpa-codex-chip" && n.props["data-kind"] === "recovered").length, 1);
    }

    // recovered: false omits the recovery badge; unknown values never render raw text.
    current = { protocol: "websocket", reused: true, incremental: false, retries: -5, recovered: false,
      fallback: "https://evil.example/?key=secret", reportedTier: "secret-tier", reasoningTokens: "secret-count",
      requestedTier: "secret-tier", requestedEffort: "secret", reportedEffort: "secret", sentItems: "secret", totalItems: 4 };
    await reopen();
    assert.ok(!JSON.stringify(render()).includes("secret"));
    assert.ok(!content(render()).includes(t("codexRecovered")));
    assert.ok(content(render()).includes(t("codexRetries").replace("{n}", "0")));

    // Invalid protocol or missing lastTransport renders only the localized empty state.
    current = { protocol: "wss://secret-host.internal", fallback: "unsupported" };
    await reopen();
    assert.ok(!JSON.stringify(render()).includes("secret-host"));
    assert.ok(content(render()).includes(t("codexLastNone")));
    current = undefined;
    await reopen();
    assert.ok(content(render()).includes(t("codexLastNone")));
    h.unmount();
  }
});

test("failed transport save keeps prior choice, shows error and recovers on retry", async () => {
  for (const lang of ["zh", "en"]) {
    let failNext = false;
    let server = { ...data, transport: "auto", lastTransport: { protocol: "sse", reused: false, incremental: false, retries: 0 } };
    const h = clientHarness({ loading: false, fetch: async (_, init) => {
      if (!init.body) return Response.json({ ok: true, codex: server });
      const patch = JSON.parse(init.body);
      if (failNext) { failNext = false; return Response.json({ ok: false }, { status: 400 }); }
      server = { ...server, ...patch };
      // Simulate a Host save response that omits runtime-only lastTransport.
      const { lastTransport, ...withoutLast } = server;
      return Response.json({ ok: true, codex: withoutLast });
    } });
    const t = (k) => h[lang][k];
    const render = () => h.rerender("CodexControl", { ...selection, t });
    render();
    h.flushEffects();
    await flushClient();
    render().children[0].props.onClick();
    await flushClient();
    assert.ok(content(render()).includes(lang === "zh" ? "新建连接" : "New connection"));

    failNext = true;
    await transportSelect(render()).props.onChange({ target: { value: "websocket" } });
    assert.equal(transportSelect(render()).props.value, "auto");
    assert.equal(transportSelect(render()).props.disabled, false);
    assert.ok(content(render()).includes(t("codexFailed")));
    assert.equal(nodes(render(), (n) => n.props?.role === "alert").length, 1);
    assert.equal(server.transport, "auto");

    // Retry succeeds; diagnostics survive even when POST response omits lastTransport.
    await transportSelect(render()).props.onChange({ target: { value: "websocket-cached" } });
    assert.equal(server.transport, "websocket-cached");
    assert.equal(transportSelect(render()).props.value, "websocket-cached");
    assert.ok(!content(render()).includes(t("codexFailed")));
    assert.equal(nodes(render(), (n) => n.props?.role === "alert").length, 0);
    assert.ok(content(render()).includes(lang === "zh" ? "新建连接" : "New connection"));
    h.unmount();
  }
});

test("Codex shows a supported catalog default, reported tier and reasoning usage independently of Fast", async () => {
  for (const lang of ["en", "zh"]) {
    const lastTransport = { protocol: "websocket", reasoningTokens: 0, reportedTier: "default",
      requestedTier: "priority", requestedEffort: "high", reportedEffort: "medium", sentItems: 3, totalItems: 27 };
    const server = { ...data, tier: "priority", defaultEffort: "medium", lastTransport };
    const h = clientHarness({ update: server, loading: true, fetch: async () => Response.json({ ok: true, codex: server }) });
    const efforts = ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id }));
    const reasoning = { efforts };
    const state = { current: selection, groups: [{ id: selection.provider, models: [{ id: selection.model, reasoning }] }] };
    const store = { getSnapshot: () => state };
    const t = (key) => h[lang][key];
    const render = () => h.rerender("CodexControl", { ...selection, store, t });
    const rail = () => nodes(render(), (n) => n.props.role === "slider")[0].props;
    render(); h.flushEffects(); await flushClient();
    assert.equal(rail()["aria-valuemax"], 4);
    assert.equal(rail()["aria-valuetext"], t("codexLevel_medium"));
    assert.ok(content(render()).includes(t("codexReasoningTokens").replace("{n}", "0")));
    assert.ok(content(render()).includes(t("codexReportedTier").replace("{tier}", "default")));
    assert.ok(content(render()).includes(t("codexRequestedTier").replace("{tier}", "priority")));
    assert.ok(content(render()).includes(t("codexTierMismatch")));
    assert.ok(content(render()).includes(t("codexEffortMismatch")));
    assert.ok(content(render()).includes(t("codexRequestedEffort").replace("{effort}", "high")));
    assert.ok(content(render()).includes(t("codexReportedEffort").replace("{effort}", "medium")));
    assert.ok(content(render()).includes(t("codexInputItems").replace("{sent}", "3").replace("{total}", "27")));
    reasoning.defaultEffort = "low";
    assert.equal(rail()["aria-valuetext"], t("codexLevel_low"));
    state.current = { ...selection, reasoningEffort: "high" };
    assert.equal(rail()["aria-valuetext"], t("codexLevel_high"));
    h.unmount();
  }
});

test("late transport save resolution after unmount never writes state", async () => {
  let finish;
  const h = clientHarness({ loading: false, fetch: async (_, init) => {
    if (!init.body) return Response.json({ ok: true, codex: data });
    return new Promise((resolve) => { finish = resolve; });
  } });
  const render = () => h.rerender("CodexControl", { ...selection, t: (k) => h.en[k] });
  render();
  h.flushEffects();
  await flushClient();
  render().children[0].props.onClick();
  await flushClient();
  const pending = transportSelect(render()).props.onChange({ target: { value: "sse" } });
  h.unmount();
  finish(Response.json({ ok: true, codex: { ...data, transport: "sse" } }));
  await pending;
  await flushClient();
  assert.equal(h.afterUnmountWrites, 0);
});

test("no controls on unrelated providers and no updates after unmount", async () => {
  const h = clientHarness({ loading: false });
  assert.equal(h.rerender("CodexBadge", { directory: { getSnapshot: () => ({ current: { provider: "other", model: "alias" } }) } }), null);
  const page = clientHarness({ loading: false, fetch: async () => Response.json({ ok: true, codex: data }) });
  page.rerender("CodexControl", { ...selection, t: (key) => page.zh[key] });
  page.flushEffects();
  page.unmount();
  await flushClient();
  assert.equal(page.afterUnmountWrites, 0);
});
