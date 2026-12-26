// Model editor limit provenance, legacy compatibility and optional CPA ceiling.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clientHarness, nodes, content } from "../helpers/client-harness.mjs";

function fixtureModel(id, discovered = {}, extra = {}) {
  return {
    id,
    kind: "chat",
    contextWindow: discovered.contextWindow ?? 262144,
    maxTokens: discovered.maxTokens ?? 64000,
    image: false,
    reasoning: false,
    ...extra,
    discovered: {
      contextWindow: 262144,
      maxTokens: 64000,
      image: false,
      reasoningLevels: [],
      ...discovered,
    },
  };
}

function panelHarness(models, { overrides = {}, selected } = {}) {
  const account = {
    id: "acc-ctx",
    config: {
      baseURL: "http://127.0.0.1:8317",
      displayName: "Limits",
      enabled: true,
      selectedModels: selected ?? models.map((m) => m.id),
      modelOverrides: overrides,
    },
    credential: { configured: true, ref: "CLI_PROXY_API_KEY" },
    status: { state: "ok", modelCount: models.length, models, allModels: models },
  };
  const saved = [];
  const h = clientHarness({
    update: "models",
    loading: false,
    fetch: async () => Response.json({ ok: true, accounts: [], models: [] }),
  });
  const render = (lang = "zh") => {
    const t = (key) => h[lang][key] ?? key;
    const tree = h.rerender("AccountPanel", {
      t, account, global: {}, rev: 0, busy: null, notice: null,
      actions: { refresh() {}, patch() {}, remove() {}, save: (id, payload) => { saved.push({ id, payload }); }, test() {}, adopt() {}, discard() {} },
      onDirtyChange() {},
    });
    h.flushEffects();
    return tree;
  };
  // Settle mount effects that load selectedModels and saved modelOverrides.
  render();
  const tree = render();
  h.timers.clear();
  return { h, render, tree, saved };
}

const modelRow = (tree, id) =>
  nodes(tree, (n) => n.props?.className === "dcpa-model-row")
    .find((row) => nodes(row, (n) => n.props?.className === "dcpa-model-id").some((el) => content(el) === id));

function openEditor(h, render, lang, id) {
  let tree = render(lang);
  let row = modelRow(tree, id);
  assert.ok(row, `model row ${id}`);
  const edit = nodes(row, (n) => n.props?.className === "dcpa-edit-btn")[0];
  if (!edit) throw new Error(`model ${id} must be checked to edit`);
  edit.props.onClick();
  tree = render(lang);
  row = modelRow(tree, id);
  const editor = nodes(row, (n) => n.props?.className === "dcpa-editor")[0];
  assert.ok(editor, `editor open for ${id}`);
  return { row, editor };
}

function fields(row) {
  const editor = nodes(row, (n) => n.props?.className === "dcpa-editor")[0];
  assert.ok(editor, "editor is open");
  const inputs = nodes(editor, (n) => n.type === "input" && n.props.type === "number").map((n) => n.props);
  const hints = nodes(editor, (n) => n.props?.className?.includes("dcpa-limit-source"));
  const ceilings = nodes(editor, (n) => n.props?.className?.includes("dcpa-context-ceiling"));
  const buttons = nodes(editor, (n) => n.type === "button");
  return { editor, inputs, hints, ceilings, buttons };
}

describe("model limit source and CPA ceiling", () => {
  it("labels contextWindow and maxTokens sources independently in zh and en", () => {
    const models = [
      fixtureModel("alpha-model", { contextWindow: 500_000, contextSource: "catalog", maxTokens: 32_000, outputSource: "listing" }),
      fixtureModel("beta-model", { contextWindow: 200_000, contextSource: "listing", maxTokens: 64_000, outputSource: "default" }),
      fixtureModel("gamma-model", { contextWindow: 400_000, contextSource: "online", maxTokens: 16_000, outputSource: "online", onlineLimits: ["contextWindow", "maxTokens"] }),
      fixtureModel("delta-model", { contextWindow: 262_144, contextSource: "default", maxTokens: 8000, outputSource: "catalog" }),
    ];
    for (const lang of ["zh", "en"]) {
      const { h, render } = panelHarness(models);
      const dict = h[lang];
      for (const [id, ctxSrc, srcKey, outSrc, outKey, ctxVal, outVal] of [
        ["alpha-model", "catalog", "limitSourceCatalog", "listing", "limitSourceListing", "500K", "32K"],
        ["beta-model", "listing", "limitSourceListing", "default", "limitSourceDefault", "200K", "64K"],
        ["gamma-model", "online", "limitSourceOnline", "online", "limitSourceOnline", "400K", "16K"],
        ["delta-model", "default", "limitSourceDefault", "catalog", "limitSourceCatalog", "262K", "8K"],
      ]) {
        openEditor(h, render, lang, id);
        const { hints } = fields(modelRow(render(lang), id));
        assert.equal(hints.length, 2);
        assert.equal(hints[0].props["data-source"], ctxSrc);
        assert.equal(hints[1].props["data-source"], outSrc);
        assert.ok(content(hints[0]).includes(`${dict.discoveredValue}: ${ctxVal}`), `${lang} ${id} ctx value`);
        assert.ok(content(hints[0]).includes(`${dict.limitSourceLabel}: ${dict[srcKey]}`), `${lang} ${id} ctx source`);
        assert.ok(content(hints[1]).includes(`${dict.discoveredValue}: ${outVal}`), `${lang} ${id} out value`);
        assert.ok(content(hints[1]).includes(`${dict.limitSourceLabel}: ${dict[outKey]}`), `${lang} ${id} out source`);
        assert.ok(!content(hints[0]).includes(dict.manualLimitNote));
        if (ctxSrc === "online") assert.ok(!content(hints[0]).includes(dict.onlineLimitsNote.trim()));
      }
      h.unmount();
    }
  });

  it("supports legacy onlineLimits without misreporting missing or unknown sources", () => {
    const models = [
      fixtureModel("legacy-online", { contextWindow: 400_000, maxTokens: 8000, onlineLimits: ["contextWindow"] }),
      fixtureModel("legacy-plain", { contextWindow: 128_000, maxTokens: 8192 }),
      fixtureModel("weird-source", { contextWindow: 96_000, contextSource: "proxy-secret", maxTokens: 4096, outputSource: 42 }),
    ];
    const { h, render } = panelHarness(models);
    for (const lang of ["zh", "en"]) {
      const dict = h[lang];
      openEditor(h, render, lang, "legacy-online");
      let f = fields(modelRow(render(lang), "legacy-online"));
      assert.equal(f.hints[0].props["data-source"], "online");
      assert.ok(content(f.hints[0]).includes(dict.limitSourceOnline));
      assert.equal(f.hints[1].props["data-source"], undefined);
      assert.ok(content(f.hints[1]).includes(`${dict.discoveredValue}: 8K`));
      assert.ok(!content(f.hints[1]).includes(dict.limitSourceLabel));

      for (const id of ["legacy-plain", "weird-source"]) {
        openEditor(h, render, lang, id);
        f = fields(modelRow(render(lang), id));
        for (const hint of f.hints) {
          assert.equal(hint.props["data-source"], undefined);
          assert.ok(!content(hint).includes(dict.limitSourceLabel), "never guesses a source");
          assert.ok(!content(hint).includes(dict.limitSourceCatalog));
          assert.ok(!content(hint).includes(dict.limitSourceListing));
          assert.ok(!content(hint).includes(dict.limitSourceDefault));
          assert.ok(!content(hint).includes("proxy-secret"));
        }
      }
    }
    h.unmount();
  });

  it("shows maxContextWindow only as a non-applied CPA ceiling when strictly above probed contextWindow", () => {
    const models = [
      fixtureModel("claude-small", { contextWindow: 272000, maxContextWindow: 272000, referenceContextWindow: 1000000 }),
      fixtureModel("extended", { contextWindow: 872000, maxContextWindow: 872000, catalogDefaultWindow: 272000 }),
      fixtureModel("ceiling-ok", { contextWindow: 272_000, maxContextWindow: 1_000_000, contextSource: "catalog", maxTokens: 128_000, outputSource: "catalog" }),
      fixtureModel("ceiling-equal", { contextWindow: 500_000, maxContextWindow: 500_000 }),
      fixtureModel("ceiling-smaller", { contextWindow: 500_000, maxContextWindow: 400_000 }),
      fixtureModel("ceiling-string", { contextWindow: 500_000, maxContextWindow: "1000000" }),
      fixtureModel("ceiling-nan", { contextWindow: 500_000, maxContextWindow: Number.NaN }),
      fixtureModel("ceiling-zero", { contextWindow: 500_000, maxContextWindow: 0 }),
      fixtureModel("ceiling-inf", { contextWindow: 500_000, maxContextWindow: Number.POSITIVE_INFINITY }),
    ];
    for (const lang of ["zh", "en"]) {
      const { h, render } = panelHarness(models);
      const dict = h[lang];
      const small = modelRow(render(lang), "claude-small");
      assert.ok(content(small).includes(`272K · ${dict.onlineWindowLabel} 1M`));
      openEditor(h, render, lang, "claude-small");
      const reference = fields(modelRow(render(lang), "claude-small"));
      assert.equal(reference.inputs[0].value, 272000);
      assert.equal(content(reference.ceilings[0]), dict.onlineWindowNote.replace("{value}", "1M"));
      openEditor(h, render, lang, "extended");
      const extended = fields(modelRow(render(lang), "extended"));
      assert.equal(extended.inputs[0].value, 872000);
      assert.equal(content(extended.ceilings[0]), dict.extendedWindowNote.replace("{value}", "272K"));
      openEditor(h, render, lang, "ceiling-ok");
      let row = modelRow(render(lang), "ceiling-ok");
      let f = fields(row);
      assert.equal(f.ceilings.length, 1);
      assert.equal(content(f.ceilings[0]), dict.contextCeilingNote.replace("{value}", "1M"));
      assert.equal(f.inputs[0].value, 272000, "ceiling never changes draft context value");
      assert.equal(f.inputs[1].value, 128000);
      // Ceiling note is only on context, never on max output.
      assert.ok(!content(f.hints[1]).includes("1M"));
      assert.equal(nodes(row, (n) => n.props?.className?.includes("dcpa-context-ceiling")).length, 1);
      assert.equal(nodes(row, (n) => n.type === "button" && content(n) === dict.resetParamsBtn).length, 0, "no override auto-created");
      assert.ok(!content(row).includes(dict.customParamsBadge));

      for (const id of ["ceiling-equal", "ceiling-smaller", "ceiling-string", "ceiling-nan", "ceiling-zero", "ceiling-inf"]) {
        openEditor(h, render, lang, id);
        f = fields(modelRow(render(lang), id));
        assert.equal(f.ceilings.length, 0, `${id} must not show ceiling`);
        assert.equal(f.inputs[0].value, 500000);
      }

      // Comparison is against the probed contextWindow, not a manual draft override.
      openEditor(h, render, lang, "ceiling-equal");
      f = fields(modelRow(render(lang), "ceiling-equal"));
      f.inputs[0].onChange({ target: { value: "100000" } });
      f = fields(modelRow(render(lang), "ceiling-equal"));
      assert.equal(f.inputs[0].value, 100000);
      assert.equal(f.ceilings.length, 0);
      h.unmount();
    }
  });

  it("compares ceiling against probed contextWindow even when a manual override is lower", () => {
    const model = fixtureModel("lowered-draft", { contextWindow: 500_000, maxContextWindow: 400_000, contextSource: "catalog" });
    const { h, render } = panelHarness([model]);
    openEditor(h, render, "zh", "lowered-draft");
    fields(modelRow(render("zh"), "lowered-draft")).inputs[0].onChange({ target: { value: "200000" } });
    const f = fields(modelRow(render("zh"), "lowered-draft"));
    assert.equal(f.inputs[0].value, 200000);
    assert.equal(f.ceilings.length, 0, "400K is not above the probed 500K");
    h.unmount();
  });

  it("distinguishes manual overrides from probed values and preserves reset-to-auto and save", () => {
    const model = fixtureModel("pinned-model", { contextWindow: 500_000, maxContextWindow: 1_000_000, contextSource: "listing", maxTokens: 64_000, outputSource: "catalog" });
    for (const lang of ["zh", "en"]) {
      const { h, render, saved } = panelHarness([model], { overrides: { "pinned-model": { contextWindow: 640_000 } } });
      const dict = h[lang];
      openEditor(h, render, lang, "pinned-model");
      let row = modelRow(render(lang), "pinned-model");
      let f = fields(row);
      assert.equal(f.inputs[0].value, 640000, "manual value in input");
      assert.ok(content(f.hints[0]).includes(`${dict.discoveredValue}: 500K`), "hint still shows probed value, not manual value");
      assert.ok(content(f.hints[0]).includes(dict.manualLimitNote), "manual override is marked");
      assert.ok(!content(f.hints[1]).includes(dict.manualLimitNote), "unmodified output is not marked manual");
      assert.equal(f.ceilings.length, 1, "ceiling compares to probed 500K, still shown");
      assert.ok(content(row).includes(dict.customParamsBadge));

      // Reset restores auto/probed values and removes manual markers.
      const reset = f.buttons.find((b) => content(b) === dict.resetParamsBtn);
      assert.ok(reset, "restore-auto button present");
      reset.props.onClick();
      row = modelRow(render(lang), "pinned-model");
      f = fields(row);
      assert.equal(f.inputs[0].value, 500000);
      assert.ok(!content(f.hints[0]).includes(dict.manualLimitNote));
      assert.ok(!content(row).includes(dict.customParamsBadge));
      assert.ok(!f.buttons.some((b) => content(b) === dict.resetParamsBtn));

      // New manual override saves only the override field, never source or ceiling metadata.
      f.inputs[0].onChange({ target: { value: "700000" } });
      render(lang);
      const saveButton = nodes(render(lang), (n) => n.type === "button" && n.props["data-variant"] === "primary" && content(n) === dict.saveBtn)[0];
      assert.ok(saveButton, "save bar appears when dirty");
      saveButton.props.onClick();
      const last = saved.at(-1);
      assert.equal(last.id, "acc-ctx");
      assert.deepEqual(JSON.parse(JSON.stringify(last.payload.modelOverrides)), { "pinned-model": { contextWindow: 700000 } });
      h.unmount();
    }
  });
});
