import { test } from "node:test";
import assert from "node:assert/strict";
import { clientHarness, content, nodes, flushClient } from "../helpers/client-harness.mjs";

const selection = { provider: "cli-proxy-responses", model: "team/alias" };
const data = { ...selection, scope: "current", displayName: "A", tiers: ["priority"], tier: "standard", backend: false };

test("two speeds toggle directly; failed save does not light the bolt", async () => {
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
  const failed = render();
  assert.equal(failed.children[0].props["aria-checked"], false);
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
  const menu = render();
  assert.match(content(menu), /Ultra Fast/);
  assert.match(content(menu), /more credits/);
  assert.equal(writes.length, 0);
  await nodes(menu, (n) => n.props?.role === "switch")[0].props.onClick();
  assert.deepEqual(writes, [{ ...selection, scope: "current", backend: true }]);
  assert.match(content(render()), /backend-api\/codex\/responses/);
  h.unmount();
});

test("no controls on unrelated providers and no updates after unmount", async () => {
  const h = clientHarness({ loading: false });
  assert.equal(h.rerender("CodexBadge", { directory: { getSnapshot: () => ({ current: { provider: "other", model: "alias" } }) } }), null);
  const page = clientHarness({ loading: false, fetch: async () => Response.json({ ok: true, codex: data }) });
  page.rerender("CodexControl", selection);
  page.flushEffects();
  page.unmount();
  await flushClient();
  assert.equal(page.afterUnmountWrites, 0);
});
