# Changelog

Version headings are read by `.github/workflows/release.yml`; bump
`release.json`, `package.json` and this file in one release commit.

## [0.2.1] - 2026-12-08

### Fixed

- P1: Treat only 401 and the vendor's `invalid_api_key` / `missing_api_key`
  codes as an expired sign-in. A Cloudflare 403 is an ordinary HTTP error.
- P2: Stop exporting OpenCode-only `capabilities.toolcall` / `attachment`.
  Magpie reads `reasoning`, input/output modalities and `temperature`, so the
  README and tests no longer present those flags as Magpie behavior.
- P3: `deepseek-v4.1-flash-free` is the 100M-token daily allowance itself,
  so its tokens count against the quota and it is not marked `free`.
- P4: Accept string `context_length` / `max_output_tokens` from `/v1/models`
  instead of silently falling back to the built-in limits.
- P5: Document that Magpie's `provider.models` hook replaces the provider's
  model table, which is the host's own behavior.
- P8: Add Chinese labels and prompt messages to the API-key sign-in flow.

### Added

- P6: Declare `decide: true` and list `jev-latest` as a decision model that
  aliases the vendor model, so Magpie can call `POST /v1/systemone`.
- P7: Add a GitHub CI release flow triggered by `release.json`, with a check
  that the release commit covers every version record file and npm publishing.
