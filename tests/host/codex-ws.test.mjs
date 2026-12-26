// Real loopback HTTP Upgrade and POSTs; mock only discovery and Host services.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { mountPlugin } from "../helpers/host-mount.mjs";
import { codexLoopback } from "../helpers/codex-loopback.mjs";

const base = "/api/dsh-cliproxyapi/";
const selected = { provider: "a-responses", model: "team/alias", sessionId: "chat" };
const user = (text) => ({ role: "user", content: [{ type: "text", text }] });
function complete(id, text = "收到") {
  return { type: "response.completed", response: { id, status: "completed", output: [
    { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
  ], usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 7 }, output_tokens: 2 } } };
}
async function setup(t, hooks = {}, capabilities = {}) {
  const mock = await codexLoopback(t, {
    onCreate: (peer) => peer.send(complete(`resp_${mock.frames.length}`)),
    onPost: (res) => res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify(complete("http"))}\n\n`),
    ...hooks,
  });
  const local = globalThis.fetch;
  const host = mountPlugin({ generation: false, credentials: { TEST_A: "loopback-only" },
    state: { accounts: [{ id: "a", provider: "a", apiKeyEnv: "TEST_A", baseURL: mock.root + "/prefix/v1", selectedModels: [] }] },
    fetchImpl: (url, init) => {
      if (init.method === "POST" && url.startsWith(mock.root + "/")) return local(url, init);
      return Response.json({ models: [selected.model, "another"].map((slug) => ({ slug, owned_by: "openai",
        input_modalities: ["text", "image"], supported_reasoning_levels: ["low", "high", "max"],
        service_tiers: ["priority"], prefer_websockets: true, supports_reasoning_effort_updates: true, ...capabilities })) });
    } });
  t.after(() => { host.dispose(); rmSync(host.dir, { recursive: true, force: true }); });
  await host.call("POST", base + "refresh", {});
  const view = async (overrides) => (await host.call("GET", base + "codex?" + new URLSearchParams({ ...selected, ...overrides }))).body.codex;
  const save = async (patch) => host.call("POST", base + "codex/save", { ...selected, scope: (await view()).scope, ...patch });
  const stream = (opts = {}) => {
    const options = { ...selected, reasoningEffort: "low", messages: [user("start")], ...opts };
    return host.listeners["llm/stream"].reduceRight((next, listener) => () => listener(options, next), () => [{ type: "native" }])();
  };
  const run = (opts) => Array.fromAsync(stream(opts));
  return { ...mock, host, stream, run, view, save };
}

test("auto opens one authenticated Responses socket for successive standard requests", async (t) => {
  const m = await setup(t);
  assert.equal((await m.view()).transport, "auto");
  for (const text of ["first", "replacement"]) {
    const result = await m.run({ messages: [user(text)] });
    assert.equal(result.at(-1).reason?.kind, "stop");
    assert.equal(result.at(-2).usage.cacheReadTokens, 7);
  }
  assert.equal(m.upgrades.length, 1);
  const { url, headers } = m.upgrades[0];
  assert.equal(url, "/prefix/v1/responses");
  assert.equal(headers.authorization, "Bearer loopback-only");
  assert.equal(headers["openai-beta"], "responses_websockets=2026-02-06");
  assert.equal(m.posts.length, 0);
  assert.equal(m.frames.length, 2);
  const body = m.frames[1].body;
  assert.equal(body.type, "response.create");
  assert.equal(body.store, false);
  assert.equal(body.input[0].content[0].text, "replacement");
  for (const key of ["stream", "background", "previous_response_id", "service_tier"]) assert.ok(!(key in body));
  assert.deepEqual((await m.view()).lastTransport, { protocol: "websocket", reused: true, incremental: false, retries: 0,
    requestedEffort: "low", sentItems: 1, totalItems: 1 });
  assert.equal((await m.view({ sessionId: "other" })).lastTransport, undefined);
  assert.equal((await m.view({ model: "another" })).lastTransport, undefined);
  assert.doesNotMatch(readFileSync(join(m.host.stateDir, "state.json"), "utf8"), /loopback-only|lastTransport|resp_1/);
});

async function step(m, messages, options = {}) {
  const chunks = await m.run({ messages, ...options });
  const last = chunks.at(-1);
  assert.ok(["stop", "tool-calls"].includes(last.reason?.kind), JSON.stringify(last));
  messages.push({ role: "assistant", content: chunks.filter((c) => c.type === "block-end").map((c) => c.block),
    source: { kind: "model", provider: selected.provider, model: selected.model, replayState: last.replayState } });
  return m.frames.at(-1)?.body;
}

test("DSH injections before and after a prompt share a single effort boundary on a live socket", async (t) => {
  const m = await setup(t);
  await m.save({ backend: true, tier: "priority" });
  const injected = (kind) => ({ ...user(kind), source: { kind } });
  const messages = [injected("plugin:memory"), user("one"), injected("runtime-context"), injected("time-context")];
  await step(m, messages);
  messages.push(user("two"), injected("plugin:memory"));
  const frame = await step(m, messages, { reasoningEffort: "high" });
  assert.equal(frame.previous_response_id, "resp_1");
  assert.equal(frame.reasoning.effort, "low");
  assert.deepEqual(frame.input[0], { type: "configuration_update", reasoning: { effort: "high" } });
  assert.equal(frame.input[1].content[0].text, "two");
  assert.equal(frame.input[2].content[0].text, "plugin:memory");
  assert.equal(frame.input.length, 3);
  const { lastTransport } = await m.view();
  assert.equal(lastTransport.requestedEffort, "high");
  assert.equal(lastTransport.requestedTier, frame.service_tier);
  assert.equal(lastTransport.sentItems, 3);
  assert.equal(lastTransport.totalItems, 8);
  messages.push(injected("plugin:memory"), user("three"));
  const next = await step(m, messages, { reasoningEffort: "high" });
  assert.equal(next.previous_response_id, "resp_2");
  assert.equal(next.input.length, 2);
  assert.equal((await m.view()).lastTransport.requestedEffort, "high");
  delete messages[4].source.replayState;
  messages.push(user("four"));
  const reset = await step(m, messages, { reasoningEffort: "max" });
  assert.equal(reset.previous_response_id, undefined);
  assert.equal(reset.reasoning.effort, "max");
  assert.ok(!reset.input.some((i) => i.type === "configuration_update"));
});

test("an upstream echoing the top-level effort gets the current value on verified deltas and full sends", async (t) => {
  const m = await setup(t, { onCreate(peer, frame) {
    const event = complete("echo_" + m.frames.length);
    event.response.reasoning = { effort: m.frames.at(-1).body.reasoning.effort };
    peer.send(event);
  } });
  const messages = [];
  for (const [index, reasoningEffort] of ["low", "high", "high", "max", "low"].entries()) {
    messages.push(user("turn " + index), user("memory"));
    const frame = await step(m, messages, { reasoningEffort });
    assert.equal(frame.reasoning.effort, reasoningEffort);
    assert.equal((await m.view()).lastTransport.reportedEffort, reasoningEffort);
    if (index) assert.equal(frame.previous_response_id, "echo_" + index);
    if ([1, 3, 4].includes(index)) assert.deepEqual(frame.input[0], { type: "configuration_update", reasoning: { effort: reasoningEffort } });
  }
  messages[0] = user("edited");
  messages.push(user("more"));
  const full = await step(m, messages, { reasoningEffort: "high" });
  assert.equal(full.previous_response_id, undefined);
  assert.equal(full.reasoning.effort, "high");
  await m.save({ transport: "sse" });
  messages.push(user("final"));
  await m.run({ messages, reasoningEffort: "max" });
  assert.equal(m.posts.at(-1).body.reasoning.effort, "max");
});

test("ten backend turns reuse one socket and send only new input, preserving the initial effort across changes", async (t) => {
  const m = await setup(t);
  assert.equal((await m.save({ backend: true, tier: "priority" })).code, 200);
  const messages = [];
  for (let i = 0; i < 10; i++) {
    messages.push(user(`q${i}`));
    const reasoningEffort = i < 3 || i >= 8 ? "low" : "high";
    const body = await step(m, messages, { system: "prefix", reasoningEffort, maxTokens: 4096, temperature: 0 });
    assert.equal(body.model, selected.model);
    assert.equal(body.service_tier, "priority");
    assert.equal(body.prompt_cache_key, "chat");
    assert.equal(body.reasoning.effort, "low");
    assert.equal(body.max_output_tokens, 4096);
    assert.equal(body.temperature, undefined);
    assert.equal(body.previous_response_id, i ? `resp_${i}` : undefined);
    assert.equal(body.input.length, [0, 3, 8].includes(i) ? 2 : 1);
    if (i === 3 || i === 8) assert.deepEqual(body.input[0], { type: "configuration_update", reasoning: { effort: reasoningEffort } });
    assert.equal(body.input.at(-1).content[0].text, `q${i}`);
  }
  assert.equal(m.upgrades.length, 1);
  assert.equal(m.upgrades[0].url, "/prefix/backend-api/codex/responses");
  assert.equal(m.frames.length, 10);
  assert.equal((await m.view()).lastTransport.incremental, true);
});

test("Codex defaults, native effort choices and output ceilings survive both endpoints and transports", async (t) => {
  const levels = ["low", "medium", "high", "xhigh", "max"];
  const m = await setup(t, {}, {
    context_window: 272000, max_context_window: 872000, max_tokens: 128000,
    supported_reasoning_levels: [...levels, "ultra", "persistent"], default_reasoning_level: "medium",
  });
  assert.equal((await m.view()).defaultEffort, "medium");
  const profile = m.host.providers[selected.provider].models.find((model) => model.id === selected.model);
  assert.deepEqual(Object.keys(profile.reasoningEfforts), levels);
  assert.equal(profile.maxTokens, 128000);
  for (const backend of [true, false]) {
    for (const transport of ["auto", "sse"]) {
      await m.save({ backend, transport, tier: "priority" });
      for (const reasoningEffort of [undefined, ...levels]) {
        const chunks = await m.run({ reasoningEffort, maxTokens: reasoningEffort ? 2048 : undefined });
        assert.equal(chunks.at(-1).reason.kind, "stop");
        const body = (transport === "sse" ? m.posts : m.frames).at(-1).body;
        assert.equal(body.max_output_tokens, reasoningEffort ? 2048 : 128000);
        assert.equal(body.reasoning.effort, reasoningEffort ?? "medium");
        assert.equal(body.service_tier, "priority");
      }
    }
  }
});

test("WS and SSE expose only reported tier and valid reasoning tokens, including zero", async (t) => {
  let tokens = 0, tier = "default";
  function response() {
    const event = complete("test");
    event.response.service_tier = tier;
    event.response.reasoning = { effort: tier === "private" ? "private" : "low" };
    event.response.usage.output_tokens_details = { reasoning_tokens: tokens };
    return event;
  }
  const m = await setup(t, { onCreate: (peer) => peer.send(response()),
    onPost: (res) => res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify(response())}\n\n`) });
  await m.save({ tier: "priority" });
  for (const transport of ["auto", "sse"]) {
    await m.save({ transport });
    for ([tokens, tier] of [[0, "default"], [2, "priority"], [-1, "private"], [3, "private"], [1.2, "private"]]) {
      const chunks = await m.run();
      const { lastTransport: last } = await m.view();
      const valid = tier !== "private";
      assert.equal(chunks.at(-2).usage.reasoningTokens, valid ? tokens : undefined);
      assert.equal(last.reasoningTokens, valid ? tokens : undefined);
      assert.equal(last.reportedTier, valid ? tier : undefined);
      assert.equal(last.requestedTier, "priority");
      assert.equal(last.requestedEffort, "low");
      assert.equal(last.reportedEffort, valid ? "low" : undefined);
      assert.equal(last.sentItems, 1);
      assert.equal(last.totalItems, 1);
      assert.doesNotMatch(JSON.stringify(last), /private/);
    }
  }
});

test("auto retries a broken upgrade once, before sending; no session means no reuse", async (t) => {
  const m = await setup(t, { reject(req, i) {
    if (i === 0 || i === 2 || i === 3) { req.socket.destroy(); return 502; }
    if (i === 4) return 503;
  } });
  assert.equal((await m.run()).at(-1).reason.kind, "stop");
  assert.equal(m.upgrades.length, 2);
  assert.equal(m.frames.length, 1);
  assert.equal((await m.view()).lastTransport.retries, 1);
  await m.save({ backend: true });
  assert.equal((await m.run()).at(-1).reason.kind, "stop");
  assert.equal(m.posts.length, 1);
  assert.equal(m.frames.length, 1);
  assert.equal((await m.view()).lastTransport.fallback, "network");
  assert.equal((await m.run()).at(-1).reason.kind, "stop");
  assert.equal((await m.view()).lastTransport.fallback, "unavailable");
  assert.equal(m.posts.length, 2);
  for (let i = 0; i < 2; i++) await m.run({ sessionId: undefined });
  assert.equal(m.upgrades.length, 7);
  assert.equal(m.frames.at(-1).body.prompt_cache_key, undefined);
});

test("unsupported WS falls back only in auto, on the same endpoint, with a bounded cooldown", async (t) => {
  const m = await setup(t, { reject: () => 426 });
  await m.save({ backend: true });
  for (let n = 0; n < 2; n++) {
    assert.equal((await m.run()).at(-1).reason.kind, "stop");
    assert.equal(m.posts[n].url, "/prefix/backend-api/codex/responses");
    assert.equal(m.posts[n].headers.authorization, "Bearer loopback-only");
    assert.equal(m.posts[n].body.stream, true);
    assert.equal(m.posts[n].body.previous_response_id, undefined);
    assert.deepEqual((await m.view()).lastTransport, { protocol: "sse", fallback: "unsupported", reused: false, incremental: false, retries: 0,
      requestedEffort: "low", sentItems: 1, totalItems: 1 });
  }
  assert.equal(m.upgrades.length, 1);
  for (const transport of ["websocket", "websocket-cached"]) {
    await m.save({ transport });
    assert.equal((await m.run()).at(-1).reason.failure.status, 426);
  }
  assert.equal(m.posts.length, 2);
  assert.equal(m.upgrades.length, 3);
  await m.save({ transport: "sse" });
  assert.equal((await m.run()).at(-1).reason.kind, "stop");
  assert.equal(m.upgrades.length, 3);
  assert.equal((await m.view()).lastTransport.fallback, undefined);
});

test("expired continuation is retried once on a fresh socket with the entire prefix, and reseeds the chain", async (t) => {
  let n = 0;
  const m = await setup(t, { onCreate(peer) {
    n++;
    if (n === 2) return peer.send({ type: "error", status: 400, error: { code: "previous_response_not_found" } });
    if (n >= 5) return peer.send({ type: "error", code: "websocket_connection_limit_reached" });
    peer.send(complete(`r${n}`));
  } });
  const messages = [user("one")];
  await step(m, messages);
  messages.push(user("two"));
  const retry = await step(m, messages);
  assert.equal(m.frames[1].body.previous_response_id, "r1");
  assert.equal(m.upgrades.length, 2);
  assert.equal(retry.previous_response_id, undefined);
  assert.equal(retry.input.length, 3);
  assert.deepEqual((await m.view()).lastTransport, { protocol: "websocket", reused: false, incremental: false, retries: 1, recovered: true,
    requestedEffort: "low", sentItems: 3, totalItems: 3 });
  messages.push(user("three"));
  assert.equal((await step(m, messages)).previous_response_id, "r3");
  messages.push(user("four"));
  assert.equal((await m.run({ messages })).at(-1).reason.kind, "error");
  assert.equal(m.upgrades.length, 3);
  assert.equal(m.frames.length, 6);
  assert.equal(m.frames[5].body.previous_response_id, undefined);
  assert.equal(m.posts.length, 0);
  assert.notEqual((await m.view()).lastTransport.recovered, true, "a second rejection was not a successful recovery");
});

test("backend response.done, reasoning, streamed tools and result-only continuation round-trip", async (t) => {
  let first = true;
  const m = await setup(t, { onCreate(peer) {
    if (!first) return peer.send(complete("next"));
    first = false;
    peer.send({ type: "response.reasoning_summary_text.done", text: "checking" });
    const item = { type: "function_call", call_id: "call_1", name: "lookup", arguments: "" };
    peer.send({ type: "response.output_item.added", output_index: 1, item });
    peer.send({ type: "response.function_call_arguments.delta", output_index: 1, delta: "{}" });
    peer.send({ type: "response.output_item.done", output_index: 1, item: { ...item, arguments: "{}" } });
    peer.send({ type: "response.done", response: { status: "completed", id: "tool_resp" } });
  } });
  m.host.providers[selected.provider].streamIdleTimeoutMs = 1000;
  await m.save({ backend: true, transport: "websocket-cached" });
  const messages = [user("find")], opts = { tools: [{ name: "lookup", parameters: { type: "object" } }] };
  await step(m, messages, opts);
  assert.equal(m.upgrades[0].headers["session-id"], "chat");
  assert.equal(m.upgrades[0].headers.originator, "deepseek-harness");
  assert.equal(messages.at(-1).content[0].type, "reasoning");
  assert.equal(messages.at(-1).content[1].arguments, "{}");
  messages.push({ role: "tool", toolCallId: "call_1|opaque", content: [{ type: "text", text: "done" }] });
  const second = await step(m, messages, opts);
  assert.equal(second.previous_response_id, "tool_resp");
  assert.deepEqual(second.input, [{ type: "function_call_output", call_id: "call_1", output: "done" }]);
  assert.equal(m.upgrades.length, 1);
});

test("auth, quota, redirects and ambiguous failures do not replay; frames and error bodies are private", async (t) => {
  const statuses = [401, 403, 429, 307];
  const replies = [
    (p) => p.send({ type: "error", status: 429, error: { code: "rate_limit_exceeded", message: "private" } }),
    (p) => p.close(),
    (p) => p.sendText("private invalid JSON"),
    (p) => { p.send({ type: "response.output_text.delta", delta: "partial" }); p.send({ type: "error", code: "websocket_connection_limit_reached" }); },
    (p) => p.send({ type: "response.failed", response: { error: { code: "previous_response_not_found", message: "private" } } }),
    (p) => p.sendRaw(Buffer.from([0x81, 0x80, 0, 0, 0, 0])), // illegal masked server frame
    (p) => p.sendRaw(Buffer.from([0x81, 127, 0, 0, 0, 0, 1, 0, 0, 1])), // over 16 MiB
    (p) => p.sendRaw(Buffer.from([0x81, 1, 0xff])),
    (p) => { p.sendRaw(Buffer.from([0x81, 127, 0])); p.close(); },
  ];
  const m = await setup(t, { reject: (_, i) => statuses[i], onCreate(peer) { replies.shift()?.(peer); } });
  for (const status of statuses) assert.equal((await m.run()).at(-1).reason.failure.status, status);
  const count = replies.length;
  for (let i = 0; i < count; i++) {
    const result = await m.run();
    assert.equal(result.at(-1).reason.kind, "error");
    assert.doesNotMatch(JSON.stringify(result), /private|loopback-only/);
    if (!i) assert.equal(result.at(-1).reason.failure.status, 429);
    if (i === 3) assert.equal(result[1].text, "partial");
  }
  assert.equal(m.upgrades.length, count + statuses.length);
  assert.equal(m.frames.length, count);
  assert.equal(m.posts.length, 0);
});

test("fragmented Unicode, interleaved ping and 64-bit frame lengths in both directions", { timeout: 5000 }, async (t) => {
  const huge = "大".repeat(30000);
  const m = await setup(t, { onCreate(peer) {
    const json = Buffer.from(JSON.stringify({ type: "response.output_text.delta", delta: "大" }));
    const split = json.indexOf(Buffer.from("大")) + 1;
    peer.sendRaw(Buffer.concat([Buffer.from([1, split]), json.subarray(0, split), Buffer.from([0x89, 1, 65]),
      Buffer.from([0x80, json.length - split]), json.subarray(split)]));
    peer.send(complete("long", huge));
  } });
  const result = await m.run({ messages: [user(huge)] });
  assert.equal(m.frames[0].body.input[0].content[0].text, huge);
  assert.equal(result[1].text, "大");
  assert.equal(result.find((c) => c.type === "block-end").block.text, huge);
  assert.equal((await m.peers[0].pong.promise).toString(), "A");
});

test("an unfamiliar output type never seeds an unverifiable continuation; missing IDs stay full", async (t) => {
  let turn = 0;
  const m = await setup(t, { onCreate(peer) {
    const event = complete(++turn === 1 ? "opaque" : undefined);
    if (turn === 1) event.response.output.push({ type: "unknown_action" });
    peer.send(event);
  } });
  const messages = [user("one")];
  for (const question of ["two", "three", "four"]) {
    const body = await step(m, messages);
    assert.equal(body.previous_response_id, undefined);
    messages.push(user(question));
  }
  assert.equal(m.upgrades.length, 1);
});

test("an edited prefix, compacted messages, changed tools, disabled retention, or unsupported effort change stays full", async (t) => {
  const m = await setup(t, {}, { supports_reasoning_effort_updates: false });
  const messages = [user("one")];
  await step(m, messages);
  messages.push(user("two"));
  const high = await step(m, messages, { reasoningEffort: "high" });
  assert.equal(high.previous_response_id, undefined);
  assert.equal(high.reasoning.effort, "high");
  assert.ok(!high.input.some((item) => item.type === "configuration_update"));
  messages[1].content[0].text = "edited";
  messages.push(user("three"));
  const full = await step(m, messages, { reasoningEffort: "high" });
  assert.equal(full.input.length, 5);
  assert.equal(full.previous_response_id, undefined);
  messages.push(user("four"));
  const opts = { reasoningEffort: "high", tools: [{ name: "fresh", parameters: { type: "object" } }] };
  assert.equal((await step(m, messages, opts)).previous_response_id, undefined);
  messages.splice(0, messages.length, user("summary"));
  assert.equal((await step(m, messages, opts)).previous_response_id, undefined);
  m.host.providers[selected.provider].cacheRetention = "none";
  for (const question of ["again", "more"]) {
    messages.push(user(question));
    const next = await step(m, messages, opts);
    assert.equal(next.prompt_cache_key, undefined);
    assert.equal(next.previous_response_id, undefined);
  }
});

test("plain WS reuses without deltas; endpoint, session, model and agent lifetime isolate connections", async (t) => {
  const m = await setup(t);
  await m.save({ transport: "websocket" });
  const messages = [user("one")];
  await step(m, messages);
  messages.push(user("two"));
  const full = await step(m, messages);
  assert.equal(full.previous_response_id, undefined);
  assert.equal(full.input.length, 3);
  assert.equal(m.upgrades.length, 1);
  await m.save({ backend: true, transport: "websocket-cached" });
  await m.run();
  await m.run({ sessionId: "child" });
  await m.run({ model: "another" });
  await m.run();
  assert.equal(m.upgrades.length, 5);
  for (const fn of m.host.listeners["agent/disposed"]) fn({ agent: { id: "chat" } });
  assert.equal((await m.view()).lastTransport, undefined);
  await m.run();
  await m.run({ sessionId: "child" });
  assert.equal(m.upgrades.length, 6);
  assert.equal(m.frames.at(-1).peer, m.frames[3].peer);
  for (const fn of m.host.listeners["credentials/reference-updated"]) fn("TEST_A");
  assert.equal((await m.view()).lastTransport, undefined);
  await m.run({ sessionId: "child" });
  assert.equal(m.upgrades.length, 7);
  assert.equal(m.upgrades.at(-1).url, "/prefix/v1/responses");
});

test("overlapping generations never interleave on one socket; cancellation and timeout retire their sockets", async (t) => {
  const arrived = Promise.withResolvers();
  const m = await setup(t, { onCreate(peer, body) {
    const text = body.input.at(-1).content[0].text;
    if (text === "hold") return arrived.resolve();
    if (text !== "timeout") peer.send(complete(text, text));
  } });
  const controller = new AbortController();
  const pending = m.run({ signal: controller.signal, messages: [user("hold")] });
  await arrived.promise;
  assert.equal((await m.run())[1].text, "start");
  controller.abort();
  assert.equal((await pending).at(-1).reason.kind, "aborted");
  assert.equal(m.upgrades.length, 2);
  m.host.providers[selected.provider].streamIdleTimeoutMs = 100;
  const failed = await m.run({ messages: [user("timeout")] });
  assert.match(failed.at(-1).reason.failure.message, /idle timeout/);
  m.host.providers[selected.provider].streamIdleTimeoutMs = 3000;
  assert.equal((await m.run()).at(-1).reason.kind, "stop");
  assert.equal(m.upgrades.length, 4);
  assert.equal(m.posts.length, 0);
});

test("a consumer breaking early and a plugin unload both release active sockets", async (t) => {
  const m = await setup(t, { onCreate(peer) { peer.send({ type: "response.output_text.delta", delta: "started" }); } });
  for await (const chunk of m.stream()) if (chunk.type === "text-delta") break;
  const second = m.stream();
  assert.equal((await second.next()).value.type, "block-start");
  assert.equal((await second.next()).value.text, "started");
  m.host.dispose();
  assert.equal((await second.next()).value.reason.kind, "error");
  await second.return();
  assert.equal(m.upgrades.length, 2);
  assert.equal(m.posts.length, 0);
});
