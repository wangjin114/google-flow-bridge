# Google Flow Bridge Contract

This document defines the shared architecture and wire contract between the local backend (`packages/backend`), the shared protocol (`packages/protocol`), the Web Studio UI (`packages/web`), the Electron desktop app (`packages/desktop`), and the Chrome/Edge Manifest V3 companion extension (`packages/extension`).

## Architecture Rules

1. Single owner daemon:
   - `packages/backend` runs a local HTTP + SSE daemon bound strictly to `127.0.0.1:9345` (configurable via `FLOW_PORT`).
   - Only the daemon owns Playwright CDP connections, the browser process lifecycle, the task queue, media downloads, and the SQLite database (`node:sqlite` built into Node.js 24).
   - Both the MCP stdio server (`packages/backend/src/mcp.ts`) and CLI (`packages/backend/src/cli.ts`) are thin HTTP/SSE clients that auto-start the daemon via a PID/lockfile if it is not already running.
2. Isolated browser CDP & compliance:
   - Default profile CDP port is `9344` (never `9333`). Extra profiles increment from `9346`.
   - Profile data lives under `<dataDir>/profiles/<profileId>` (default `<HOME>/.google-flow-bridge`).
   - Launch Edge/Chrome with `--no-first-run --no-default-browser-check --disable-background-mode --disable-features=msEdgeStartupBoost --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`.
   - NEVER bypass login, 2FA, CAPTCHA, or anti-bot verification. Whenever sign-in or human verification is detected, transition the task cleanly to `needs_user_action`, capture a diagnostic screenshot, emit an SSE event, and wait for the user to finish in the visible browser window and trigger `/resume`.
3. Security & local auth:
   - Daemon generates a cryptographically random bearer token saved at `<dataDir>/daemon.token` (mode `0600` best-effort).
   - `GET /api/v1/health` is public and never leaks the token.
   - All other `/api/v1/*` routes require `Authorization: Bearer <token>` or query `?token=<token>` (for SSE, `<img>`, and `<video>`).
   - CORS reflects only `http://127.0.0.1:*`, `http://localhost:*`, and `chrome-extension://*`.
   - When serving the built Web Studio `index.html` at `GET /`, the daemon injects `<meta name="flow-bridge-token" content="<token>">` into `<head>` so local Studio usage needs zero manual token setup.
4. Storage & downloads:
   - Task records, logs, events, profiles, and asset index live in `<dataDir>/flow-bridge.db` via Node 24 built-in `node:sqlite` (`DatabaseSync`).
   - Downloaded media files live in `<dataDir>/outputs/<taskId>/` with atomic `<file>.tmp` -> rename, magic-byte validation (`ftyp` for MP4, PNG header, RIFF/WEBP), and `<assetId>.meta.json` sidecars.
   - Selector overrides live in `<dataDir>/selector-overrides.json`.
   - Uploaded frames/ingredients live in `<dataDir>/uploads/`.

## REST API (`http://127.0.0.1:9345/api/v1`)

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/v1/health` | Public health check: daemon version, uptime, port, profile summary, active task count |
| GET | `/api/v1/settings` | Read daemon settings (`{ removeLogo }`) and local capabilities (`{ logoRemovalAvailable }`) |
| PUT | `/api/v1/settings` | Update daemon settings (`{ removeLogo? }`) and emit `settings.updated` |
| GET | `/api/v1/profiles` | List configured profiles and live connection/login state |
| POST | `/api/v1/profiles` | Register a new isolated profile (`{ id, label, browserBrand?, cdpPort? }`) |
| GET | `/api/v1/profiles/:id/status` | Probe live browser/Flow login state for a profile |
| POST | `/api/v1/profiles/:id/launch` | Launch or attach Edge/Chrome CDP and open Google Flow |
| POST | `/api/v1/profiles/:id/stop` | Cleanly detach and close a daemon-managed browser |
| DELETE | `/api/v1/profiles/:id` | Delete a stopped non-default profile with no active tasks |
| POST | `/api/v1/uploads` | Upload reference image via `multipart/form-data` (`file`) or JSON `{ fileName, mimeType, base64 }` |
| GET | `/api/v1/uploads/:id/file` | Stream an uploaded reference image for preview |
| POST | `/api/v1/tasks` | Enqueue a Flow workflow task (`CreateTaskInput`, optional `Idempotency-Key` header) |
| GET | `/api/v1/tasks` | List tasks (optional `?status=&profileId=&q=&limit=&offset=`) |
| GET | `/api/v1/tasks/:id` | Fetch full `TaskRecord` including logs, assets, and `actionRequired` |
| POST | `/api/v1/tasks/:id/resume` | Re-verify browser state after manual login/verification and resume task |
| POST | `/api/v1/tasks/:id/cancel` | Cancel a queued or running task |
| POST | `/api/v1/tasks/:id/retry` | Clone and re-enqueue a completed, failed, or canceled task |
| DELETE | `/api/v1/tasks/:id` | Delete a non-active task record and its local output directory |
| GET | `/api/v1/assets` | List downloaded assets (`?kind=&taskId=&q=&limit=&offset=`) |
| GET | `/api/v1/assets/:id` | Fetch a single asset record enriched with source prompt and workflow |
| DELETE | `/api/v1/assets/:id` | Delete an asset record and its media/original/metadata files on disk |
| POST | `/api/v1/assets/:id/remove-logo` | Queue local visible Gemini logo removal (keeps untouched original) |
| POST | `/api/v1/assets/:id/restore-original` | Restore the preserved original file and remove the cleaned copy |
| GET | `/api/v1/assets/:id/file` | Stream MP4/PNG/WebP with HTTP Range (`206 Partial Content`) support |
| GET | `/api/v1/assets/:id/original` | Stream the preserved original MP4/PNG/WebP with HTTP Range support |
| GET | `/api/v1/assets/:id/meta` | Return asset sidecar metadata JSON |
| GET | `/api/v1/diagnostics/dom` | Probe live Google Flow DOM against selector registry (`?profileId=&selectorKey=`) |
| GET | `/api/v1/diagnostics/screenshot` | Return current viewport PNG (`?profileId=`) |
| GET | `/api/v1/selectors` | Return `{ defaults, overrides, effective }` selector registries |
| PUT | `/api/v1/selectors/overrides` | Validate & save selector overrides (`{ overrides, validate?, profileId? }`) |
| DELETE | `/api/v1/selectors/overrides` | Clear selector overrides back to defaults |
| POST | `/api/v1/extension/heartbeat` | Receive live page metadata from MV3 companion extension content script |
| GET | `/api/v1/mcp-config` | Return ready-to-paste MCP server configs for T3 Code, Claude, Codex, Antigravity |
| GET | `/api/v1/events` | SSE stream (`?token=`, supports `Last-Event-ID`, 15s `: ping` heartbeat) |

## MCP Tools (Stdio Server)

All MCP tools call the local daemon HTTP/SSE API (auto-starting the daemon if stopped):

1. `flow_status` (`profileId?`)
2. `flow_launch` (`profileId?`, `browserBrand?`, `projectUrl?`)
3. `flow_create_task` (`workflow`, `prompt`, `inputs?`, `options?`, `profileId?`, `wait?`, `timeoutSec?`)
4. `flow_get_task` (`taskId`)
5. `flow_list_tasks` (`status?`, `profileId?`, `limit?`)
6. `flow_control_task` (`taskId`, `action: 'resume' | 'cancel'`)
7. `flow_list_assets` (`kind?`, `taskId?`, `limit?`)
8. `flow_remove_logo` (`assetId`, `action?: 'remove' | 'restore'`, `wait?`, `timeoutSec?`)
9. `flow_inspect_dom` (`profileId?`, `selectorKey?`)
10. `flow_patch_selectors` (`overrides`, `validate?`, `profileId?`)

## CLI Commands (`gflow` / `npm run cli -- ...`)

- `gflow daemon start|stop|status`
- `gflow status [--profile default]`
- `gflow launch [--profile default] [--browser edge|chrome|auto] [--project-url <url>]`
- `gflow video "<prompt>" [--mode text|frames|ingredients] [--start <path>] [--end <path>] [--ingredient <path>...] [--ratio 16:9|9:16] [--model <model>] [--count 1] [--wait]`
- `gflow image "<prompt>" [--ratio 16:9|9:16|1:1] [--model <model>] [--count 1] [--wait]`
- `gflow tasks [--status <status>] [--limit 20]`
- `gflow task <taskId>`
- `gflow resume <taskId>` / `gflow cancel <taskId>`
- `gflow remove-logo <assetId> [--wait]` / `gflow restore-original <assetId>`
- `gflow settings [--remove-logo | --no-remove-logo]`
- `gflow inspect [--profile default]`
- `gflow mcp` (starts MCP stdio server)
