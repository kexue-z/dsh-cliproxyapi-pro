// @client-source Codex speed and endpoint for the exact selected route and model.
    const codexPresence = createBadgePresence();
    function CodexBadge({ t, placement, sessionId, directory = null, resolveDirectory, resolvePicker, quotaStore = sharedQuota }) {
      const hidden = useBadgePlacement(placement, sessionId, codexPresence);
      const store = useDirectory(directory, hidden ? null : resolveDirectory);
      const current = useSelection(hidden ? null : store);
      // The shared status already lists synchronized models even without a
      // management key. A route suffix or a matching model name is not enough.
      const status = useQuota(current ? quotaStore : null);
      if (!current) return null;
      const { provider, model } = current;
      const account = status.data?.accounts?.find((a) => a.enabled && a.routes?.includes(provider));
      const matched = account?.pickerModels?.find((m) => m.route === provider && m.id === model);
      if (!matched && !provider.endsWith("-responses")) return null;
      return h(CodexControl, { key: JSON.stringify([sessionId, provider, model]), t, sessionId, provider, model, store, resolvePicker,
        managed: Boolean(matched), catalogDefault: matched?.defaultEffort });
    }

    // Use the session's actual catalog and selection, not a second provider preference.
    function effortState(store, provider, model, t, catalogDefault) {
      const state = store?.getSnapshot?.();
      const current = state?.current;
      if (!current || current.provider !== provider || current.model !== model || state.routable === false) return null;
      const entry = state.groups?.find((g) => g.id === provider)?.models?.find((m) => m.id === model);
      const reasoning = entry?.reasoning;
      if (!reasoning?.efforts?.length) return null;
      const levels = reasoning.efforts.filter((item) => item.id !== "persistent");
      const fallback = levels.find((item) => item.id === catalogDefault)?.id;
      const defaultEffort = reasoning.defaultEffort ?? fallback;
      if (defaultEffort === undefined) levels.unshift({ id: undefined, name: t("codexDefault") });
      const selected = current.reasoningEffort ?? defaultEffort;
      const index = levels.findIndex((item) => item.id === selected);
      const reset = levels.findIndex((item) => item.id === defaultEffort);
      return { levels, index, reset, pending: Boolean(state.pending), selected, resetValue: reasoning.defaultEffort };
    }

    // Pointer motion is a local preview. Only a release (or one keyboard step)
    // submits a complete selection to the same controller used by /model.
    function useCodexEffort({ store, resolvePicker, provider, model, t, open, data, busy, save, catalogDefault }) {
      const [hold, setHold] = useState("");
      const persistent = data?.persistent === true;
      const [preview, setPreview] = useState(null);
      const [target, setTarget] = useState(null);
      const [error, setError] = useState(false);
      const drag = useRef(null), alive = useRef(false), writing = useRef(false);
      useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; };
      }, []);
      const readEffort = () => effortState(store, provider, model, t, data?.defaultEffort ?? catalogDefault);
      const info = readEffort();
      const levels = info?.levels ?? [];
      const last = levels.length - 1;
      const signature = JSON.stringify([data?.scope, data?.supportsPersistent, persistent, busy, info?.selected, info?.reset, info?.pending, levels.map((item) => item.id)]);
      useEffect(() => {
        setPreview(null);
        setHold("");
        return () => {
          clearTimeout(drag.current?.timer);
          drag.current = null;
        };
      }, [open, signature]);
      const locked = persistent || busy || !resolvePicker || target !== null || info?.pending || last < 1;
      // DSH may acknowledge select() before the session projection arrives.
      // Keep the submitted value until the directory changes, never indefinitely.
      useEffect(() => {
        if (!target?.acknowledged) return;
        if (!info || info.selected !== target.previous || levels[target.index]?.id !== target.id) {
          setTarget(null);
          return;
        }
        const timer = setTimeout(() => { setTarget(null); setError(true); }, 2500);
        return () => clearTimeout(timer);
      }, [target, signature]);
      const position = preview ?? (target !== null && levels[target.index]?.id === target.id ? target.index : info?.index ?? -1);
      const index = Math.round(position);
      const level = levels[index];
      const label = REASONING_LEVELS.includes(level?.id) ? t(`codexLevel_${level.id}`) : level?.name ?? info?.selected ?? t("codexUnavailable");
      const commit = async (next, reset = false) => {
        if (locked || writing.current || next === info.index || !levels[next]) return;
        const fresh = readEffort();
        if (reset && fresh?.reset !== next) return;
        if (!fresh || fresh.pending || fresh.selected !== info.selected || !fresh.levels[next] || fresh.levels[next].id !== levels[next].id) return;
        writing.current = true;
        setTarget({ index: next, id: levels[next].id });
        setError(false);
        try {
          const picker = resolvePicker();
          if (picker?.store !== store) throw new Error();
          // The catalog locates the default stop; reset still delegates to DSH, not a pinned effort.
          const id = reset ? fresh.resetValue : levels[next].id;
          const result = await picker.select({ provider, model, ...(id === undefined ? {} : { reasoningEffort: id }) });
          if (!result?.ok) throw new Error();
          if (alive.current) {
            const current = readEffort();
            setTarget(current && current.selected === info.selected
              ? { index: next, id: levels[next].id, previous: info.selected, acknowledged: true } : null);
          }
        } catch {
          if (alive.current) { setError(true); setTarget(null); }
        } finally {
          writing.current = false;
        }
      };
      const at = (event) => {
        const box = event.currentTarget.getBoundingClientRect();
        return last * Math.max(0, Math.min(1, (event.clientX - box.left - 14) / Math.max(1, box.width - 28)));
      };
      const owns = (e) => drag.current && drag.current.id === e.pointerId && drag.current.signature === signature;
      const overInfinity = (e) => {
        if (!data?.supportsPersistent) return false;
        // Capture already belongs to this rail. Extend the ∞ zone past the
        // panel in both axes; pull back onto the rail to disarm it.
        const edge = e.currentTarget.getBoundingClientRect().right;
        return e.clientX >= edge + (drag.current?.timer === undefined ? 3 : -4);
      };
      const cancel = (e) => {
        if (!owns(e)) return;
        clearTimeout(drag.current.timer);
        drag.current = null;
        setHold("");
        setPreview(null);
      };
      const keys = { ArrowRight: index + 1, ArrowUp: index + 1, ArrowLeft: index - 1, ArrowDown: index - 1, Home: 0, End: last };
      const fraction = last > 0 ? Math.max(0, position / last) : 0;
      const rail = last > 0 && info.index >= 0 ? h("div", {
        className: "dcpa-effort", role: "slider", tabIndex: 0, "aria-disabled": locked, "aria-busy": target !== null,
        "aria-label": t("codexEffort"), "aria-valuemin": 0, "aria-valuemax": last, "aria-valuenow": index, "aria-valuetext": label,
        "data-drag": preview !== null, "data-max": index === last,
        style: { "--at": `${fraction * 100}%`, "--glow": Math.max(0, fraction * 2 - 1) },
        onPointerDown(e) {
          if (locked || drag.current || e.button !== 0 || e.isPrimary === false) return;
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, signature };
          setPreview(at(e));
        },
        onPointerMove(e) {
          if (!owns(e)) return;
          setPreview(at(e));
          const gesture = drag.current;
          if (!overInfinity(e)) {
            clearTimeout(gesture.timer);
            gesture.timer = undefined;
            gesture.ready = false;
            setHold("");
          } else if (gesture.timer === undefined) {
            setHold("waiting");
            gesture.timer = setTimeout(() => {
              if (drag.current !== gesture) return;
              gesture.ready = true;
              setHold("ready");
            }, 650);
          }
        },
        onPointerUp(e) {
          if (!owns(e)) return;
          const ready = drag.current.ready;
          const infinity = overInfinity(e);
          cancel(e);
          if (infinity) return ready && !locked ? save({ persistent: true }) : undefined;
          return commit(Math.round(at(e)));
        },
        onPointerCancel: cancel, onLostPointerCapture: cancel,
        onKeyDown(e) {
          if (!Object.hasOwn(keys, e.key) || drag.current) return;
          e.preventDefault();
          e.stopPropagation();
          return commit(keys[e.key]);
        },
      }, h("div", { className: "dcpa-effort-line", "aria-hidden": true },
        h("div", { className: "dcpa-effort-fill" }, h("i"), h("i")),
        levels.map((item, i) => h("span", { key: i, style: { left: `${100 * i / last}%` } })),
        h("b"))) : null;
      return { label: persistent || hold ? t("codexPersistent") : label, rail, error, hold, selecting: target !== null || info?.pending,
        reset: () => commit(info?.reset, true), canReset: !locked && info.reset >= 0 && info.index !== info.reset };
    }

    const CODEX_TRANSPORTS = ["auto", "websocket", "websocket-cached", "sse"];
    const CODEX_TRANSPORT_LABELS = {
      auto: "codexTransportAuto", websocket: "codexTransportWebsocket",
      "websocket-cached": "codexTransportWebsocketCached", sse: "codexTransportSse",
    };
    const CODEX_TRANSPORT_HINTS = {
      auto: "codexTransportHintAuto", websocket: "codexTransportHintWebsocket",
      "websocket-cached": "codexTransportHintWebsocketCached", sse: "codexTransportHintSse",
    };
    const CODEX_FALLBACK_LABELS = {
      unsupported: "codexFallbackUnsupported", network: "codexFallbackNetwork",
      timeout: "codexFallbackTimeout", unavailable: "codexFallbackUnavailable",
    };

    function codexTransportOf(data) {
      return CODEX_TRANSPORTS.includes(data?.transport) ? data.transport : "auto";
    }

    // Read only allowlisted diagnostic fields; never echo raw/unknown values.
    function codexLastTransportSummary(last, t) {
      if (!last || typeof last !== "object" || (last.protocol !== "websocket" && last.protocol !== "sse")) return null;
      const retries = Number.isInteger(last.retries) && last.retries > 0 ? last.retries : 0;
      const fallback = typeof last.fallback === "string" && Object.hasOwn(CODEX_FALLBACK_LABELS, last.fallback) ? last.fallback : null;
      const reused = last.reused === true;
      const incremental = last.incremental === true;
      const requested = ["priority", "ultrafast"].includes(last.requestedTier);
      const reported = ["default", "standard", "auto", "priority", "ultrafast", "flex", "scale"].includes(last.reportedTier);
      const effort = (key, value) => ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(value)
        ? t(key).replace("{effort}", value) : null;
      return {
        protocol: last.protocol === "websocket" ? t("codexProtocolWebsocket") : t("codexProtocolSse"),
        protocolKind: last.protocol,
        reused: reused ? t("codexLinkReused") : t("codexLinkNew"), reusedValue: reused,
        incremental: incremental ? t("codexLinkIncremental") : t("codexLinkFull"), incrementalValue: incremental,
        retries: t("codexRetries").replace("{n}", String(retries)), retriesValue: retries,
        fallback: fallback ? t(CODEX_FALLBACK_LABELS[fallback]) : null, fallbackKind: fallback,
        recovered: last.recovered === true ? t("codexRecovered") : null,
        items: Number.isSafeInteger(last.sentItems) && last.sentItems >= 0 &&
          Number.isSafeInteger(last.totalItems) && last.totalItems >= last.sentItems
          ? t("codexInputItems").replace("{sent}", String(last.sentItems)).replace("{total}", String(last.totalItems)) : null,
        requestedEffort: effort("codexRequestedEffort", last.requestedEffort),
        reportedEffort: effort("codexReportedEffort", last.reportedEffort),
        requestedTier: requested ? t("codexRequestedTier").replace("{tier}", last.requestedTier) : null,
        mismatch: requested && reported && last.requestedTier !== last.reportedTier ? t("codexTierMismatch") : null,
        tier: reported
          ? t("codexReportedTier").replace("{tier}", last.reportedTier) : null,
        reasoning: Number.isSafeInteger(last.reasoningTokens) && last.reasoningTokens >= 0
          ? t("codexReasoningTokens").replace("{n}", String(last.reasoningTokens)) : null,
      };
    }

    function codexLastTransportNode(last, t) {
      const summary = codexLastTransportSummary(last, t);
      return h("div", { className: "dcpa-codex-last" },
        h("div", { className: "dcpa-codex-last-title" }, t("codexLastTransport")),
        summary ? h("div", { className: "dcpa-codex-last-items" },
          h("span", { className: "dcpa-codex-chip", "data-kind": "protocol", "data-protocol": summary.protocolKind }, summary.protocol),
          h("span", { className: "dcpa-codex-chip", "data-kind": "reused", "data-value": summary.reusedValue }, summary.reused),
          h("span", { className: "dcpa-codex-chip", "data-kind": "incremental", "data-value": summary.incrementalValue }, summary.incremental),
          h("span", { className: "dcpa-codex-chip", "data-kind": "retries", "data-value": summary.retriesValue }, summary.retries),
          summary.fallback ? h("span", { className: "dcpa-codex-chip", "data-kind": "fallback", "data-value": summary.fallbackKind }, summary.fallback) : null,
          summary.recovered ? h("span", { className: "dcpa-codex-chip", "data-kind": "recovered" }, summary.recovered) : null,
          summary.items ? h("span", { className: "dcpa-codex-chip", "data-kind": "items" }, summary.items) : null,
          summary.requestedTier ? h("span", { className: "dcpa-codex-chip", "data-kind": "requested-tier" }, summary.requestedTier) : null,
          summary.tier ? h("span", { className: "dcpa-codex-chip", "data-kind": "tier" }, summary.tier) : null,
          summary.mismatch ? h("span", { className: "dcpa-codex-chip", "data-kind": "mismatch" }, summary.mismatch) : null,
          summary.requestedEffort ? h("span", { className: "dcpa-codex-chip", "data-kind": "requested-effort" }, summary.requestedEffort) : null,
          summary.reportedEffort ? h("span", { className: "dcpa-codex-chip", "data-kind": "reported-effort" }, summary.reportedEffort) : null,
          summary.requestedEffort && summary.reportedEffort && last.requestedEffort !== last.reportedEffort
            ? h("span", { className: "dcpa-codex-chip", "data-kind": "mismatch" }, t("codexEffortMismatch")) : null,
          summary.reasoning ? h("span", { className: "dcpa-codex-chip", "data-kind": "reasoning" }, summary.reasoning) : null)
          : h("div", { className: "dcpa-q-pop-sub" }, t("codexLastNone")));
    }

    function CodexControl({ t, sessionId, provider, model, store, resolvePicker, managed, catalogDefault }) {
      const responses = provider.endsWith("-responses");
      const [data, setData] = useState(null);
      const [open, setOpen] = useState(false);
      const [busy, setBusy] = useState(false);
      const [failed, setFailed] = useState(false);
      const wrap = useRef(null), button = useRef(null), pop = useRef(null);
      const request = useRef(null);
      const style = useAnchoredPeek(open, button, pop);
      useDismissPeek(open, wrap, button, () => setOpen(false));

      const load = useCallback(async (patch) => {
        if (request.current && (!patch || request.current.saving)) return;
        request.current?.abort();
        const controller = new AbortController();
        request.current = { abort: () => controller.abort(), saving: Boolean(patch) };
        if (patch) setBusy(true);
        try {
          const url = patch ? API.codexSave : `${API.codex}?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}&sessionId=${encodeURIComponent(sessionId ?? "")}`;
          const response = await fetch(url, {
            cache: "no-store", signal: controller.signal,
            ...(patch ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, model, sessionId, ...patch }) } : {}),
          });
          const result = await response.json();
          if (controller.signal.aborted) return;
          if (!response.ok || !result.ok) throw new Error();
          setData((prev) => {
            const next = result.codex ?? { effortOnly: true };
            return patch && next.lastTransport === undefined && prev?.lastTransport !== undefined
              ? { ...next, lastTransport: prev.lastTransport } : next;
          });
          if (patch) setFailed(false);
        } catch {
          if (controller.signal.aborted) return;
          if (patch) { setFailed(true); setOpen(true); }
          else { setData(null); setOpen(false); }
        } finally {
          if (!controller.signal.aborted) {
            request.current = null;
            if (patch) setBusy(false);
          }
        }
      }, [provider, model, sessionId]);
      useEffect(() => {
        if (!responses) return;
        void load();
        // Commands and other tabs can change the same account/model preference.
        const timer = setInterval(() => { if (typeof document === "undefined" || !document.hidden) void load(); }, 3000);
        const refresh = () => void load();
        window.addEventListener?.("focus", refresh);
        return () => {
          clearInterval(timer);
          window.removeEventListener?.("focus", refresh);
          request.current?.abort();
          request.current = null;
        };
      }, [load, responses]);
      const save = (change) => load({ scope: data.scope, ...change });
      const effort = useCodexEffort({ store, resolvePicker, provider, model, t, open, data, busy, save, catalogDefault });
      const [chooseSpeed, setChooseSpeed] = useState(false);
      const ordinary = !responses || data?.effortOnly === true;
      if (responses && !data) return null;
      if (ordinary && (!managed || !effort.rail)) return null;
      const persistent = !ordinary && data.persistent === true;
      const holdHint = effort.hold === "ready" ? t("codexRelease") : t("codexHold");
      const labels = { standard: t("codexStandard"), priority: t("codexFast"), ultrafast: t("codexUltra") };
      const active = !ordinary && data.tier !== "standard";
      const title = ordinary ? `${t("codexEffort")} · ${effort.label} · ${model}` : `${t("codexSpeed")} · ${labels[data.tier]} · ${effort.label} · ${data.displayName} · ${model}\n${t("codexScope")} ${t("codexCost")}`;
      const transport = codexTransportOf(data);
      const toggle = () => {
        if (!open) {
          if (responses) void load();
          setChooseSpeed(false);
          try { Promise.resolve(resolvePicker?.()?.load?.()).catch(() => {}); } catch { /* Session was detached. */ }
        }
        setOpen(!open);
      };
      const bolt = h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: active ? "currentColor" : "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinejoin: "round", "aria-hidden": true },
        h("path", { d: "M13.5 2 4 13h7l-.5 9L20 10h-7z" }));
      const multiple = !ordinary && data.tiers.length > 1;
      return h("div", { className: "dcpa-q-wrap dcpa-codex", ref: wrap },
        h("button", { type: "button", ref: button, className: "dcpa-q-badge", title, "aria-label": title,
          "data-active": active, "aria-expanded": open, "aria-haspopup": "dialog", onClick: toggle }, ordinary
            ? h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", "aria-hidden": true },
              h("path", { d: "M3 7h5m5 0h8M3 17h9m5 0h4" }), h("circle", { cx: 10.5, cy: 7, r: 2.5 }), h("circle", { cx: 14.5, cy: 17, r: 2.5 })) : bolt,
          active ? h("span", { className: "dcpa-mode-name" }, labels[data.tier]) : null,
          persistent ? h("span", { className: "dcpa-infinity-label" }, "∞", h("span", { className: "dcpa-mode-name" }, " ", t("codexPersistent"))) : null),
        open ? h("div", { className: "dcpa-q-pop dcpa-codex-pop", ref: pop, style, role: "dialog", "aria-label": t(ordinary ? "codexEffort" : "codexSpeed") },
          h("div", { className: "dcpa-codex-head" },
            ordinary ? h("span", { className: "dcpa-q-pop-sub" }, t("codexEffort")) : h("button", { type: "button", className: "dcpa-q-badge dcpa-speed", "data-active": active, disabled: busy || !data.tiers.length,
              title: t("codexCost"), "aria-label": `${t("codexTier")} · ${labels[data.tier]}`,
              ...(multiple ? { "aria-expanded": chooseSpeed, onClick: () => setChooseSpeed(!chooseSpeed) }
                : { role: "switch", "aria-checked": active, onClick: () => save({ tier: active ? "standard" : data.tiers[0] }) }) }, bolt, labels[data.tier]),
            h("div", { className: "dcpa-effort-caption" }, h("strong", null, effort.label),
              h("div", { className: "dcpa-q-pop-sub", title: ordinary ? model : `${data.displayName} · ${model}`, "aria-live": "polite" }, effort.hold ? holdHint : model)),
            h("button", { type: "button", className: "dcpa-q-badge dcpa-reset", title: t("codexReset"), "aria-label": t("codexReset"),
              disabled: !effort.canReset, onClick: effort.reset },
              h("svg", { width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", "aria-hidden": true },
                h("path", { d: "M3 4v6h6M3 10a9 9 0 1 1 1.8 8" })))),
          multiple && chooseSpeed ? h("div", { className: "dcpa-tiers" }, ["standard", ...data.tiers].map((tier) =>
            h("button", { type: "button", className: "dcpa-q-badge", key: tier, disabled: busy, "aria-pressed": tier === data.tier,
              onClick: () => save({ tier }) }, labels[tier]))) : null,
          h("div", { className: "dcpa-track", "data-persistent": persistent, "data-hold": effort.hold },
            persistent ? h("div", { className: "dcpa-effort dcpa-orbit", "aria-hidden": true },
              h("div", { className: "dcpa-effort-line" }, h("div", { className: "dcpa-effort-fill" }, h("i"), h("i")))) : effort.rail,
            !ordinary && data.supportsPersistent ? h("button", { type: "button", className: "dcpa-infinity", role: "switch", "aria-checked": persistent,
              "aria-label": t("codexPersistent"), title: t("codexPersistentHint"), disabled: busy || effort.selecting,
              onClick: () => save({ persistent: !persistent }) },
              h("svg", { width: 20, height: 18, viewBox: "0 0 24 18", fill: "none", stroke: "currentColor", strokeWidth: 1.9, "aria-hidden": true },
                h("path", { d: "M12 9C9 5 8 4 6 4a5 5 0 0 0 0 10c4 0 8-10 12-10a5 5 0 0 1 0 10c-2 0-3-1-6-5Z" }))) : null),
          !ordinary && h("div", { className: "dcpa-q-pop-sub dcpa-cost" }, t(persistent || effort.hold ? "codexPersistentHint" : "codexCost")),
          !ordinary && h("details", { className: "dcpa-codex-settings" },
            h("summary", null, t("codexRoute"), h("code", null, data.backend ? "/backend-api/codex/responses" : "/v1/responses")),
            h("button", { type: "button", className: "dcpa-q-badge dcpa-codex-route", role: "switch", "aria-checked": data.backend,
              disabled: busy, onClick: () => save({ backend: !data.backend }) }, t("codexBackend"), h("span", { "aria-hidden": true })),
            h("label", { className: "dcpa-codex-transport" },
              h("span", { className: "dcpa-codex-transport-label" }, t("codexTransport")),
              h("select", { className: "dcpa-codex-transport-select", "aria-label": t("codexTransport"), value: transport, disabled: busy,
                onChange: (event) => {
                  const next = (event.target ?? event.currentTarget)?.value;
                  if (CODEX_TRANSPORTS.includes(next) && next !== transport) return save({ transport: next });
                } },
                CODEX_TRANSPORTS.map((value) => h("option", { key: value, value }, t(CODEX_TRANSPORT_LABELS[value]))))),
            h("div", { className: "dcpa-q-pop-sub dcpa-codex-transport-hint" }, t(CODEX_TRANSPORT_HINTS[transport])),
            codexLastTransportNode(data.lastTransport, t),
            h("div", { className: "dcpa-q-pop-sub" }, `${data.displayName} · ${t("codexScope")}`)),
          failed || effort.error ? h("p", { className: "dcpa-q-pop-text", "data-tone": "error", role: "alert" }, t("codexFailed")) : null) : null);
    }
