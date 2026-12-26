[Back to AGENTS.md](../../AGENTS.md)

# Commands and testing

```powershell
npm run build:client  # rebuild committed lib/client.js from src/client/
npm test              # node --test "tests/**/*.test.mjs"
npm run check         # node scripts/check.mjs: syntax + client freshness + tests
npm run pack:check    # list the files a packed bundle would contain
node --test "tests/updater/*.test.mjs" "tests/host/*.test.mjs" "tests/client/*.test.mjs"
```

Tests fake `fetch`, settings and credentials; they never touch the network or the real profile. Plugin mounts write `onlineModelInfo: false` unless a test asks for it, so the online model-info schedule cannot reach models.dev / OpenRouter. The fixtures in `tests/helpers/fixtures/` are two recorded CPA catalogs (only the fields the plugin reads; no keys, addresses or account names) and subsets of models.dev / OpenRouter; recommendation tests evaluate them at the fixed `RECORDED` date.
Add a test for every behavior change in `CpaRuntime` / `createCpaController` (see the `multi-account` suite and its `harness()` helper). `tests/updater/*.test.mjs` covers preferences, SemVer/channels, metadata racing, checksum/package validation and lifecycle;
Update-route tests in `tests/host/*.test.mjs` cover update HTTP admission/operations; `tests/client/*.test.mjs` uses a dependency-free VM/Hook harness for update rendering, localization, independent requests, confirmation and cleanup.
For client changes, run `npm run build:client`, then at least `node --check lib/client.js`; a quick server render with any locally available `react` + `react-dom/server` is optional (patch `React.useState` before evaluating the module, because the client destructures hooks at load time).
Do not install React just for validation.

Tests live under `tests/<area>/*.test.mjs`: `host`, `media`, `quota`, `updater`, `client`; shared fixtures belong in `tests/helpers/` and must not end in `.test.mjs`. `npm run check` syntax-checks every `lib/**/*.js` and `scripts/**` file and runs `node scripts/build-client.mjs --check` before tests.

## Test layout

`tests/host/catalog-sync.test.mjs` runs the same changing synthetic CPA catalog through the Pi companion and DSH controller. Verify shrinking windows, removed efforts, active-session changes, no-op refreshes and idle-only cleanup. The Pi artifact is built independently with `node scripts/build-pi-sync.mjs <new-directory>`. Import its `index.js` from the staged directory before archiving it.

`tests/host/unit.test.mjs` covers delayed credential readiness, cancellation and the no-retry rule for rejected keys.

`tests/host/codex-ws.test.mjs` mounts the real stream waterfall against `tests/helpers/codex-loopback.mjs` (ephemeral IPv4 loopback, synthetic credentials and catalogs). Check handshake/frame counts, ten-turn deltas, changes of effort with memory and runtime context injected around the prompt, effective vs reported fields and actual frame item counts, disconnect and cancellation, not just a successful finish. This proves the plugin-to-CPA hop only, not upstream cache hits. `tests/host/codex-choice.test.mjs` checks scope and serialized preferences. `tests/host/recommend-controller.test.mjs` compares actual route limits with their source after refresh; `tests/client/context-source.test.mjs` checks their labels, ceilings and override reset.

`tests/host/codex.test.mjs` mounts the plugin with fake catalogs and fragmented SSE, including Persistent clock, session isolation, tool continuations and scoped effort updates; `tests/client/codex.test.mjs` exercises the generated controls, delayed session projections, overshoot, pointer cancellation, keyboard selection, other CPA protocols, stale catalogs and failed saves. `tests/client/hot-reload.test.mjs` checks Cordis dependency access for the composer and hero pickers.

| Directory | Covers |
|---|---|
| `tests/host/` | Config/state units, multi-account controller (`harness()` in `tests/helpers/host-harness.mjs`), connection tests, media catalog/routes, image/video jobs, video edit, agent tool and consent, interpretation, recommendations and online model info, DSH-version compatibility fakes (`dsh-0-3-compat.test.mjs`: sanitizer context renaming, `subagents.rootOf()`, Host admission) (activation fakes in `tests/helpers/host-mount.mjs`, `host-catalog.mjs`, `host-consent.mjs`; recorded catalogs in `tests/helpers/fixtures/` via `model-fixtures.mjs`) |
| `tests/media/` | Media engine units (`tests/helpers/media-images.mjs`) |
| `tests/quota/` | Quota helpers and controller (`tests/helpers/quota-harness.mjs`, deterministic: no jitter, no manual cooldown unless `manualCooldownMs` is given); refresh schedule in `controller-schedule.test.mjs`, turn tracker in `turns.test.mjs` |
| `tests/updater/` | Updater preferences, SemVer, registries, package verification, downloads, update HTTP routes (`tests/helpers/updater-*.mjs`) |
| `tests/client/` | Client rendering through the VM/Hook harness `tests/helpers/client-harness.mjs` (fixtures in `client-fixtures.mjs`), always against the generated `lib/client.js`; its `view` option injects window layout facts (`innerWidth` / `innerHeight`, `getComputedStyle`, listeners) for placement tests such as `info-tip.test.mjs` |

Keep test files at about 600 lines or fewer; when a suite grows, add another file with the same `describe` title rather than growing one file.
