// @client-source Codex speed and endpoint for the exact selected route and model.
    const codexPresence = createBadgePresence();
    function CodexBadge({ t, placement, sessionId, directory = null, resolveDirectory }) {
      const hidden = useBadgePlacement(placement, sessionId, codexPresence);
      const store = useDirectory(directory, hidden ? null : resolveDirectory);
      const current = useSelection(hidden ? null : store);
      if (!current?.provider.endsWith("-responses")) return null;
      const { provider, model } = current;
      return h(CodexControl, { key: JSON.stringify([provider, model]), t, provider, model });
    }

    function CodexControl({ t, provider, model }) {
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
          const url = patch ? API.codexSave : `${API.codex}?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}`;
          const response = await fetch(url, {
            cache: "no-store", signal: controller.signal,
            ...(patch ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, model, ...patch }) } : {}),
          });
          const result = await response.json();
          if (controller.signal.aborted) return;
          if (!response.ok || !result.ok) throw new Error();
          setData(result.codex);
          if (!result.codex) setOpen(false);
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
      }, [provider, model]);
      useEffect(() => {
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
      }, [load]);
      if (!data) return null;
      const save = (change) => load({ scope: data.scope, ...change });
      const labels = { standard: t("codexStandard"), priority: t("codexFast"), ultrafast: t("codexUltra") };
      const active = data.tier !== "standard";
      const direct = data.tiers.length === 1 && data.tiers[0] === "priority";
      const title = `${t("codexSpeed")} · ${labels[data.tier]} · ${data.displayName} · ${model}\n${t("codexScope")} ${t("codexCost")}`;
      const toggle = () => { if (!open) void load(); setOpen(!open); };
      const menu = { "aria-expanded": open, "aria-haspopup": "dialog", onClick: toggle };
      return h("div", { className: "dcpa-q-wrap dcpa-codex", ref: wrap },
        h("button", { type: "button", ref: button, className: "dcpa-q-badge", title, "aria-label": title, disabled: busy,
          "data-active": active, ...(direct ? { role: "switch", "aria-checked": active, onClick: () => save({ tier: active ? "standard" : "priority" }) } : menu) },
          h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: active ? "currentColor" : "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinejoin: "round", "aria-hidden": true },
            h("path", { d: "M13.5 2 4 13h7l-.5 9L20 10h-7z" })),
          active ? labels[data.tier] : null),
        direct ? h("button", { type: "button", className: "dcpa-q-badge dcpa-codex-more", "aria-label": t("codexSpeed"), ...menu },
          h("svg", { width: 12, height: 12, viewBox: "0 0 12 12", "aria-hidden": true }, h("path", { d: "M2 4l4 4 4-4", stroke: "currentColor", fill: "none", strokeWidth: 1.5 }))) : null,
        open ? h("div", { className: "dcpa-q-pop dcpa-codex-pop", ref: pop, style, role: "dialog", "aria-label": t("codexSpeed") },
          h("div", { className: "dcpa-q-pop-head" }, h("strong", null, t("codexSpeed")),
            h("div", { className: "dcpa-q-pop-sub" }, `${data.displayName} · ${model}`)),
          ["standard", ...data.tiers].map((tier) => h("button", { type: "button", className: "dcpa-q-badge", key: tier, disabled: busy,
            "aria-pressed": tier === data.tier, onClick: () => save({ tier }) }, labels[tier], tier === data.tier ? h("span", { "aria-hidden": true }, "✓") : null)),
          h("div", { className: "dcpa-q-pop-head dcpa-q-pop-sub" }, t("codexCost")),
          h("button", { type: "button", className: "dcpa-q-badge dcpa-codex-route", role: "switch", "aria-checked": data.backend,
            disabled: busy, onClick: () => save({ backend: !data.backend }) }, t("codexBackend"), h("span", { "aria-hidden": true })),
          h("div", { className: "dcpa-q-pop-head dcpa-q-pop-sub" }, h("code", null, data.backend ? "/backend-api/codex/responses" : "/v1/responses"), h("div", null, t("codexScope"))),
          failed ? h("p", { className: "dcpa-q-pop-text", "data-tone": "error", role: "alert" }, t("codexFailed")) : null) : null);
    }
