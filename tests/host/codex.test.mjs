import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { mountPlugin } from "../helpers/host-mount.mjs";
import { managementKeyRef } from "../../lib/quota/index.js";
import { normalizeCpaRoot } from "../../lib/host/discovery.js";
import { saveCodexChoice } from "../../lib/host/codex.js";

const base = "/api/dsh-cliproxyapi/";
const model = "team/alias";
const selection = { provider: "a-responses", model };
const state = { accounts: ["a", "b"].map((id) => ({
  id, provider: id, apiKeyEnv: `TEST_${id.toUpperCase()}`, baseURL: `https://${id}.test/prefix/${id === "a" ? "backend-api/" : "v1"}`, selectedModels: [],
})) };
const text = { type: "response.output_text.delta", delta: "你好" };
const complete = { type: "response.completed", response: { usage: { input_tokens: 11, input_tokens_details: { cached_tokens: 7 }, output_tokens: 5 } } };
function sse(...events) {
  const data = Buffer.from(events.map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join(""));
  return new Response(new ReadableStream({ start(c) {
    for (let i = 0; i < data.length; i += 3) c.enqueue(data.subarray(i, i + 3));
    c.close();
  } }));
}
async function mount(t, settings = state) {
  const mock = { version: "v8.1.36", tiers: [{ id: "priority" }, "ultrafast", "future"], calls: [], reply: () => sse(text, complete) };
  const host = mountPlugin({ state: settings, generation: false, credentials: { TEST_A: "demo-a", TEST_B: "demo-b", [managementKeyRef("a")]: "test-management" },
    extraServices: { attachments: { readImage: async () => ({ data: Buffer.from("png"), mediaType: "image/png" }) } },
    fetchImpl: async (url, init) => {
      if (url.endsWith("/v8/management/credentials")) {
        mock.listings = (mock.listings ?? 0) + 1;
        return Response.json({ files: [] }, { headers: { "X-CPA-VERSION": "v8.1.36" } });
      }
      if (init.method === "POST") {
        mock.calls.push({ url, auth: init.headers.get("Authorization"), session: init.headers.get("X-Session-Id"), body: JSON.parse(init.body) });
        return mock.reply(init);
      }
      const rows = [model, "another", "gpt-no-tier", "grok", "decisions"].map((slug) => ({
        slug, owned_by: slug === "grok" ? "xai" : "openai", supports_decisions: slug === "decisions",
        input_modalities: ["text", "image"], supported_reasoning_levels: ["high", "ultra"],
        service_tiers: slug === "gpt-no-tier" ? [] : mock.tiers,
        ...mock.capabilities,
      }));
      return Response.json({ models: rows }, { headers: mock.version ? { "X-CPA-Version": mock.version } : {} });
    } });
  let disposed = false;
  const close = () => { if (!disposed) { host.dispose(); rmSync(host.dir, { recursive: true, force: true }); disposed = true; } };
  t.after(close);
  const refresh = () => host.call("POST", base + "refresh", {});
  await refresh();
  const view = async (overrides) => (await host.call("GET", base + "codex?" + new URLSearchParams({ ...selection, ...overrides }))).body.codex;
  const save = async (patch) => host.call("POST", base + "codex/save", { ...selection, scope: (await view())?.scope, ...patch });
  const native = [{ type: "native" }];
  const stream = (opts = {}) => {
    const options = { ...selection, sessionId: "s", reasoningEffort: "high", messages: [], ...opts };
    return host.listeners["llm/stream"].reduceRight((next, listener) => () => listener(options, next), () => native)();
  };
  return { host, mock, view, save, refresh, stream, native, close };
}

test("CPA address forms preserve the reverse proxy path", () => {
  for (const suffix of ["", "/", "/v1", "/backend-api/", "/v1/responses"]) {
    assert.equal(normalizeCpaRoot("https://example.test/sub" + suffix), "https://example.test/sub");
  }
});

test("Fast snapshots one request; account, model and purpose stay isolated", async (t) => {
  const { view, stream, mock, native, save, host } = await mount(t);
  assert.equal((await view()).tier, "standard");
  assert.equal((await save({ transport: "sse" })).code, 200);
  for (const other of ["gpt-no-tier", "grok", "decisions"]) assert.equal(await view({ model: other }), null);
  assert.equal((await save({ tier: "future" })).code, 400);
  assert.equal((await save({ scope: "stale", tier: "priority" })).code, 400);
  const command = host.commands.find((c) => c.name === "fast");
  const invocation = { agent: { options: { provider: "other" }, model: { current: () => selection } } };
  assert.equal(command.handler(invocation).kind, "success");
  const request = stream();
  assert.equal((await view({ model: "another" })).tier, "standard");
  assert.equal((await view({ provider: "b-responses" })).tier, "standard");
  assert.equal(stream({ model: "gpt-no-tier" }), native);
  assert.equal(stream({ provider: "unmanaged-responses" }), native);
  assert.equal(stream({ purpose: "title" }), native);
  assert.equal(command.handler(invocation).kind, "success");
  assert.equal((await view()).tier, "standard");
  const chunks = await Array.fromAsync(request);
  assert.equal(chunks.at(-1).reason.kind, "stop");
  assert.equal(chunks[1].text, "你好");
  assert.equal(mock.calls[0].url, "https://a.test/prefix/v1/responses");
  assert.equal(mock.calls[0].body.service_tier, "priority");
  assert.equal(mock.calls[0].body.reasoning.effort, "high");
  assert.equal(mock.calls[0].auth, "Bearer demo-a");
  const b = await view({ provider: "b-responses" });
  await save({ ...b, backend: true, transport: "sse" });
  await Array.fromAsync(stream({ provider: b.provider }));
  assert.equal(mock.calls[1].auth, "Bearer demo-b");
  assert.equal(mock.calls[1].url, "https://b.test/prefix/backend-api/codex/responses");
  assert.ok(!("service_tier" in mock.calls[1].body));
});

test("backend: images, tool deltas and output, context, usage, cache key and independent effort", async (t) => {
  const { stream, save, mock } = await mount(t);
  await save({ tier: "ultrafast", backend: true, transport: "sse" });
  const item = { type: "function_call", call_id: "call_1", name: "lookup", arguments: "" };
  mock.reply = () => sse({ type: "response.output_item.added", item },
    { type: "response.function_call_arguments.delta", delta: "{}" },
    { type: "response.output_item.done", item: { ...item, arguments: "{}" } }, complete);
  const messages = [{ role: "system", content: [{ type: "text", text: " exact " }] },
    { role: "user", content: [{ type: "text", text: "test" }, { type: "image", attachment: {} }] }];
  const chunks = await Array.fromAsync(stream({ messages, tools: [{ name: "lookup", parameters: { type: "object" } }] }));
  assert.equal(chunks.at(-1).reason.kind, "tool-calls");
  assert.equal(chunks.at(-2).usage.cacheReadTokens, 7);
  assert.equal(chunks.at(-2).usage.inputTokens, 4);
  const call = chunks.find((c) => c.type === "block-end").block;
  assert.equal(call.arguments, "{}");
  const { body } = mock.calls[0];
  assert.equal(body.input[0].content[0].text, " exact ");
  assert.equal(body.input[1].content[1].image_url, "data:image/png;base64,cG5n");
  assert.equal(body.tools[0].name, "lookup");
  assert.equal(body.service_tier, "ultrafast");
  await save({ tier: "standard" });
  messages.push({ role: "assistant", content: [call] }, { role: "tool", toolCallId: call.id, content: [{ type: "text", text: "ok" }] });
  mock.reply = () => sse(text, complete);
  await Array.fromAsync(stream({ messages, reasoningEffort: "max" }));
  const next = mock.calls[1].body;
  assert.equal(next.reasoning.effort, "ultra");
  assert.equal(next.prompt_cache_key, body.prompt_cache_key);
  assert.equal(next.input.at(-2).call_id, "call_1");
  assert.deepEqual(next.input.at(-1), { type: "function_call_output", call_id: "call_1", output: "ok" });
  assert.ok(!("service_tier" in next));
});

test("restart restores saved choices only for verified capabilities; missing version and refresh fail closed", async (t) => {
  const first = await mount(t);
  await first.save({ tier: "ultrafast", backend: true, transport: "sse" });
  const persisted = readFileSync(join(first.host.stateDir, "state.json"), "utf8");
  assert.ok(!persisted.includes("demo-a"));
  first.close();
  const { view, save, mock, refresh, stream, native } = await mount(t, JSON.parse(persisted));
  assert.equal((await view()).tier, "ultrafast");
  mock.version = "";
  await refresh();
  assert.deepEqual((await view()).tiers, ["priority"]);
  assert.equal((await view()).tier, "standard");
  assert.equal((await save({ tier: "ultrafast" })).code, 400);
  await Array.fromAsync(stream());
  assert.ok(!("service_tier" in mock.calls[0].body));
  mock.tiers = ["unknown"];
  await refresh();
  assert.equal(await view(), null);
  assert.equal(stream(), native);
});

test("only an existing management response for this CPA can confirm an otherwise unknown build", async (t) => {
  const { view, mock, host, refresh } = await mount(t);
  mock.version = "";
  await refresh();
  assert.deepEqual((await view()).tiers, ["priority"]);
  assert.equal(mock.listings, undefined);
  await host.call("POST", base + "quota/refresh", { accountId: "a" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mock.listings, 1);
  assert.deepEqual((await view()).tiers, ["priority", "ultrafast"]);
  assert.deepEqual((await view({ provider: "b-responses" })).tiers, ["priority"]);
});

test("replacing the credential clears saved endpoint and speed", async (t) => {
  const { host, view, save } = await mount(t);
  await save({ backend: true, tier: "priority" });
  for (const fn of host.listeners["credentials/reference-updated"]) fn("TEST_A");
  assert.equal((await view()).tier, "standard");
  assert.equal((await view()).backend, false);
});

const modeCatalog = {
  supported_reasoning_levels: ["low", "high", "max", { effort: "persistent" }],
  model_messages: { persistent_instructions: "catalog-only", persistent_turn_budget: { budget_seconds: 86400 } },
  supports_reasoning_effort_updates: true,
};
const user = (text) => ({ role: "user", content: [{ type: "text", text }] });

test("Persistent uses CPA SDK clock and replays tools without changing speed or session effort", async (t) => {
  const { host, mock, refresh, view, save, stream, native } = await mount(t);
  const sessionId = "s";
  assert.equal((await save({ sessionId, persistent: true })).code, 400);
  mock.capabilities = modeCatalog;
  await refresh();
  assert.equal((await view({ sessionId })).supportsPersistent, true);
  assert.equal((await view({ sessionId })).persistent, false);
  await save({ transport: "sse" });
  for (const patch of [{}, { sessionId: "../" }, { sessionId, scope: "old" }, { sessionId, tier: "priority" }, { sessionId, transport: "auto" }]) {
    assert.equal((await save({ persistent: true, ...patch })).code, 400);
  }
  assert.equal((await save({ sessionId, persistent: true })).body.codex.persistent, true);
  assert.ok(!readFileSync(join(host.stateDir, "state.json"), "utf8").includes("persistent"));
  for (const other of [{ sessionId: "child" }, { sessionId, provider: "b-responses" }, { sessionId, model: "another" }, {}]) {
    assert.ok(!(await view(other)).persistent);
  }
  assert.equal(stream({ purpose: "title" }), native);
  const messages = [user("check")];
  const opts = { system: "verbatim", messages, tools: [{ name: "clock", parameters: { type: "object" } }] };
  mock.reply = () => sse({ type: "response.completed", response: { output: [
    { type: "function_call", name: "clock", call_id: "call_x", arguments: "{}" },
  ] } });
  const first = await Array.fromAsync(stream(opts));
  assert.equal(first.at(-1).reason.kind, "tool-calls");
  assert.equal(mock.calls[0].url, "https://a.test/prefix/v1/responses");
  assert.match(mock.calls[0].session, /^[a-f0-9]{64}$/);
  assert.equal(mock.calls[0].body.service_tier, undefined);
  messages.push({ role: "assistant", content: [{ type: "text", text: "checking" }, first.at(-2).block] },
    { role: "tool", toolCallId: "call_x", content: [{ type: "text", text: "ok" }] }, user("also verify"));
  mock.reply = () => sse(text, complete);
  assert.equal((await save({ sessionId, tier: "priority" })).body.codex.persistent, true);
  await Array.fromAsync(stream(opts));
  assert.equal(mock.calls[1].session, mock.calls[0].session);
  assert.equal(mock.calls[1].body.input[2].phase, "commentary");
  assert.equal(mock.calls[1].body.input.at(-2).call_id, "call_x");
  assert.equal(mock.calls[1].body.service_tier, "priority");
  await save({ sessionId, backend: true });
  const snapshot = stream(opts);
  const command = host.commands.find((c) => c.name === "persistent");
  const run = (rawInput) => command.handler({ agent: { id: sessionId, model: { current: () => selection } }, rawInput });
  assert.match(run("status").text, /ON/);
  assert.equal(run("unknown").kind, "error");
  assert.match(run("off").text, /OFF/);
  await Array.fromAsync(snapshot);
  assert.equal(mock.calls[2].url, "https://a.test/prefix/backend-api/codex/responses");
  for (const { body } of mock.calls) {
    assert.deepEqual(body.reasoning, { experimental: { persistent: { deadline: "24h" } } });
    assert.deepEqual(body.tools.map((tool) => tool.type), ["clock", "function"]);
    assert.equal(body.input[0].content[0].text, "verbatim");
    assert.ok(!JSON.stringify(body).includes("catalog-only"));
    assert.equal(body.previous_response_id, undefined);
  }
  await Array.fromAsync(stream(opts));
  assert.equal(mock.calls[3].body.reasoning.effort, "high");
  assert.deepEqual(mock.calls[3].body.tools.map((tool) => tool.type), ["function"]);
  assert.equal(mock.calls[3].session, null);
  assert.match(run("").text, /ON/);
  for (const fn of host.listeners["credentials/reference-updated"]) fn("TEST_A");
  assert.equal((await view({ sessionId })).persistent, false);
});

test("a listed mode without the catalog budget cannot activate; loss of support clears it", async (t) => {
  const { mock, view, save, refresh } = await mount(t);
  const patch = { sessionId: "s", persistent: true };
  mock.capabilities = modeCatalog;
  await refresh();
  assert.equal((await save(patch)).code, 200);
  mock.capabilities = { ...modeCatalog, model_messages: { persistent_instructions: "partial" } };
  await refresh();
  assert.equal((await view(patch)).persistent, false);
  assert.equal((await save(patch)).code, 400);
  mock.capabilities = modeCatalog;
  await refresh();
  assert.equal((await view(patch)).persistent, false);
});

test("Pi-style effort updates preserve the first turn only for known histories from the same chat", async (t) => {
  const { mock, refresh, save, stream } = await mount(t);
  mock.capabilities = modeCatalog;
  await refresh();
  await save({ backend: true, transport: "sse" });
  const messages = [user("one")];
  async function turn(reasoningEffort) {
    const chunks = await Array.fromAsync(stream({ messages, reasoningEffort }));
    messages.push({ role: "assistant", source: { ...selection, replayState: chunks.at(-1).replayState }, content: [{ type: "text", text: "done" }] });
    return mock.calls.at(-1).body;
  }
  await turn("low");
  messages.push(user("two"));
  const body = await turn("high");
  assert.equal(body.reasoning.effort, "low");
  assert.deepEqual(body.input[2], { type: "configuration_update", reasoning: { effort: "high" } });
  assert.equal(body.input[3].content[0].text, "two");
  messages.push(user("three"));
  assert.equal((await turn("high")).input.filter((i) => i.type === "configuration_update").length, 1);
  messages.push(user("four"));
  await Array.fromAsync(stream({ messages, sessionId: "another", reasoningEffort: "max" }));
  assert.equal(mock.calls.at(-1).body.reasoning.effort, "max");
  assert.ok(!mock.calls.at(-1).body.input.some((i) => i.type === "configuration_update"));
  delete messages[1].source.replayState;
  assert.equal((await turn("high")).reasoning.effort, "high");
});

test("an unset Codex effort never invents off, and an advertised off sends none", async (t) => {
  const { mock, view, save, refresh, stream } = await mount(t);
  await save({ transport: "sse" });
  for (const default_reasoning_level of [undefined, "medium", "persistent"]) {
    mock.capabilities = { default_reasoning_level, supported_reasoning_levels: ["low", "high"] };
    await refresh();
    assert.equal((await view()).defaultEffort, undefined);
    await Array.fromAsync(stream({ reasoningEffort: undefined }));
    assert.equal(mock.calls.at(-1).body.reasoning, undefined);
  }
  mock.capabilities = { supported_reasoning_levels: ["none", "low", "high"], default_reasoning_level: "high" };
  await refresh();
  assert.equal((await view()).defaultEffort, undefined);
  await Array.fromAsync(stream({ reasoningEffort: "off" }));
  assert.equal(mock.calls.at(-1).body.reasoning.effort, "none");
});

test("failed persistence leaves previous choice intact", () => {
  const original = structuredClone(state);
  const view = { ...selection, accountId: "a", scope: "x", tiers: ["priority"], tier: "standard", backend: false };
  assert.throws(() => saveCodexChoice(state, { view }, { scope: "x", tier: "priority" }, () => { throw Error("disk"); }), /disk/);
  assert.deepEqual(state, original);
});

test("cancellation, HTTP error and broken SSE never retry or reveal response bodies", async (t) => {
  const { mock, save, stream } = await mount(t);
  await save({ backend: true, transport: "sse" });
  mock.reply = () => new Response("private upstream detail", { status: 429 });
  const error = (await Array.fromAsync(stream())).at(-1);
  assert.equal(error.reason.failure.status, 429);
  assert.ok(!JSON.stringify(error).includes("private"));
  mock.reply = () => sse(text);
  assert.equal((await Array.fromAsync(stream())).at(-1).reason.kind, "error");
  const controller = new AbortController();
  mock.reply = ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
    controller.abort();
  });
  assert.equal((await Array.fromAsync(stream({ signal: controller.signal }))).at(-1).reason.kind, "aborted");
  assert.equal(mock.calls.length, 3);
});
