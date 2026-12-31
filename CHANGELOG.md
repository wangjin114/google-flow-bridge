# Changelog

All notable changes to Google Flow Bridge and Flow Studio are documented in this file.

## [0.2.0] - 2026-12-31

### Added

- **Studio multi-output viewer & actions**: Switch between all outputs on multi-output tasks (`2` to `4` outputs), promote generated stills directly to Start frame or Ingredients from the monitor, retry failed or completed tasks in one click, reuse prompts/settings into the composer, and delete finished task records with their output folders.
- **Workflow-aware model filtering**: Image workflows now show image models (`Nano Banana 3`, `Nano Banana 2.1`, `Nano Banana 2 Lite`, `Imagen 4`, `Nano Banana`) while video workflows show video models (`Omni 1.2 Flash`, `Veo 3.1 - Lite`, `Veo 3.1`, `Veo 3`, `Veo 2`). Also allows end-frame-only `Frames to video` jobs to match the backend contract.
- **Library search, prompt titles, deletion & pagination**: Asset tiles now display their source prompt and workflow, support server-backed prompt/filename search, one-click prompt reuse, asset deletion (DB + disk), and Load More pagination.
- **Multi-account profile manager UI**: Create, switch, and delete isolated Google Flow browser profiles directly inside Flow Studio without manual API calls.
- **Backend REST endpoints & maintenance**: Added `GET /api/v1/assets/:id`, `DELETE /api/v1/assets/:id`, `DELETE /api/v1/tasks/:id`, `POST /api/v1/tasks/:id/retry`, `DELETE /api/v1/profiles/:id`, `?q=` / `?offset=` filtering, and automatic SQLite `events` table pruning.
- **Desktop app polish**: Added Launch at Windows login setting, Check for Updates against GitHub Releases, built-in daemon log viewer with 2 MB log rotation, interactive Retry / Open Logs actions on startup errors, bundled `gflow.cmd` examples in Connect, and direct single-asset lookup for Reveal in Explorer.
- **Inspector import/export**: Export and import `selector-overrides.json` files directly in Web Studio.
- **Extension 2026 update**: Added `https://flow.google.com/*` host permissions and content script matching, ProseMirror prompt detection, and a workflow-aware model selector in the popup.
- **Cross-platform backend foundations**: Added macOS and Linux Edge/Chrome path discovery in `browser.ts` and macOS-compatible file-based Unix domain socket mutex handling in `daemon.ts`.
- **Open-source & CI/CD**: Added MIT `LICENSE`, GitHub Actions CI (`ubuntu-latest` + `windows-latest`), tag-triggered Windows desktop Release workflow with `SHA256SUMS.txt`, and a selector bug report template.

### Changed

- Web Studio now applies incremental SSE updates for profiles, tasks, and deletions instead of refetching all lists on every progress event.

## [0.1.0] - 2026-12-31

- Initial release of Google Flow Bridge (local daemon, 9-tool MCP server, CLI, Web Studio, MV3 extension) and Flow Studio Windows desktop software.
