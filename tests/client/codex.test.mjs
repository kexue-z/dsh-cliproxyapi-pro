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
  hold();
  [...h.timers.values()].find((timer) => timer.ms === 650).fn();
  assert.match(content(render()), /松开启用/);
  await slider().onPointerUp(event);
  assert.deepEqual(writes, [{ ...selection, sessionId: "chat-1", scope: "current", persistent: true }]);
  assert.equal(infinity()["aria-checked"], true);
  assert.equal(slider(), undefined);
  await infinity().onClick();
  assert.equal(slider()["aria-valuetext"], "高");
  assert.equal(writes.at(-1).persistent, false);
  h.unmount();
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
