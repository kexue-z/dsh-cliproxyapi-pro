[中文](../zh/pi-sync.md) | English · [Back to README](../../README.en.md)

# CPA catalog sync for Pi

This separate Pi extension shares catalog parsing with DSH CPA Pro. It was checked with Pi 1.12.0's in-memory model registry and the API of `@router-for-me/pi-cliproxyapi-provider` 1.5.3. Configure that provider in Pi first. Keep it enabled for authentication, Fast and transport.

## Enable and disable

1. Let Pi finish any running tasks and close the sessions you intend to update. Extract the full `pi-cpa-sync` directory into `~/.pi/agent/extensions/`. Check that `~/.pi/agent/extensions/pi-cpa-sync/index.js` exists. The entry file needs the other files in the directory.
2. If you pinned limits, back up `~/.pi/agent/models.json`. Under `providers.<provider>.modelOverrides`, remove only the `contextWindow`, `maxTokens` or `thinkingLevelMap` fields you want to follow CPA. Remove any model entries, override maps and provider sections this leaves empty. Keep unrelated settings. If the file contains only those overrides, renaming it as a backup suffices. The extension never edits the file.
3. Start Pi normally. The first check runs about three seconds after session start and repeats every five minutes. Busy sessions defer checks by 15 seconds. To disable it, move this directory out of `extensions` while Pi is closed. DSH needs no changes.

## Catalog and precedence

The extension reads Pi's registered `cliproxyapi-codex-responses` providers and uses their own credentials and endpoints. It only requests `/v1/models?client_version=pi` and `/v1/models` on the same CPA, without following redirects. The plain listing fills gaps by exact ID. Local overrides take precedence in both clients.

- Unprefixed GPT models with Codex capabilities and confirmed ownership and Anthropic-owned Claude models use a larger `max_context_window` from the same enriched record. Other models prefer `context_window`. Check both fields when lowering a ceiling.
- Set `max_tokens`, `supported_reasoning_levels`, `default_reasoning_level` and `input_modalities` in CPA. Missing limits use the Pi provider's defaults of 128000 context and 16384 output tokens, with output kept below context. DSH may fill gaps from exact online matches and has different defaults.
- Pi 1.12.0 offers ordinary levels through `max`. With both `max` and `ultra`, keep `max`. With only `ultra` at the top, selecting `max` sends `ultra`. The current session keeps its effort when supported. When that level disappears the extension prefers a valid catalog default.
- Only the in-memory chat catalog and the same active model are updated. The extension never selects a different model. Empty catalogs, failed requests or an incomplete plain listing leave the last catalog in place. Check CPA channels and aliases for missing models. The original provider owns disk caches, pricing and Fast eligibility. Use its `/cliproxyapi-refresh` to refresh pricing and Fast for new models.

To build from source, run `node scripts/build-pi-sync.mjs <new-output-directory>` at the repository root and archive that directory. The DSH npm package does not install this extension.
