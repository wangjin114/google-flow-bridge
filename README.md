<img src="assets/icon.svg" width="64" height="64" alt="">

# Google Flow Bridge

Call [Google Flow](https://flow.google.com/) through MCP, the command line, Web Studio, or the Chrome/Edge extension. Legacy Flow project links from `labs.google` and `flow.google` still work.

## What Is Included

- **Desktop App (`packages/desktop`)**: Standalone Windows desktop software (`Flow Studio.exe`) built with Electron 45, dark native window, system tray status & quick actions, Windows desktop notifications, Reveal in Explorer for downloaded assets, and attach-first local service supervision.
- **Local Daemon (`packages/backend`)**: Single-owner HTTP + SSE service on `127.0.0.1:9345` with Node.js 24 built-in `node:sqlite`, isolated Edge/Chrome CDP management (default port `9344`), 3-tier media downloader with SHA-256 & magic-byte checks, and live selector overrides.
- **MCP Server (`packages/backend/dist/mcp.js`)**: Stdio MCP server exposing 9 tools (`flow_status`, `flow_launch`, `flow_create_task`, `flow_get_task`, `flow_list_tasks`, `flow_control_task`, `flow_list_assets`, `flow_inspect_dom`, `flow_patch_selectors`). Auto-starts the local daemon on demand.
- **CLI (`packages/backend/dist/cli.js`)**: Direct terminal commands for launching Flow, generating videos/images, resuming paused jobs, and inspecting selectors.
- **Web Studio (`packages/web`)**: Dark cinema control deck served directly at `http://127.0.0.1:9345` with real-time SSE updates, frame/ingredient uploads, Range-streaming MP4 playback, DOM inspector, and one-click MCP setup snippets.
- **Chrome / Edge Companion Extension (`packages/extension`)**: Unpacked MV3 popup and side panel for triggering Flow jobs and syncing the active Flow project tab.
- **Agent Skill (`skills/google-flow/SKILL.md`)**: Ready-to-use workflow guide for AI agents calling the MCP server.

## Quick Start

### Desktop Software (Windows)

```powershell
npm install
npm run dev:desktop     # Run Flow Studio desktop app from source
npm run dist:desktop    # Build Windows NSIS installer and portable ZIP into dist-desktop/
```

The desktop app shares the same `~/.google-flow-bridge` data directory, SQLite state, and logged-in isolated Flow browser with MCP, CLI, and the browser extension. If the local service is already running on `127.0.0.1:9345`, Flow Studio attaches to it automatically without interrupting active tasks; otherwise it starts its bundled service automatically.

### Local Daemon Only

```powershell
npm install
npm run build
npm run daemon
```

1. Open `http://127.0.0.1:9345` in your browser to use Flow Studio (local token is injected automatically).
2. Click **Launch Flow browser** to open the isolated Edge/Chrome profile on CDP port `9344` and sign into your Google account manually in the visible window.
3. Open a project and check `flow_status` or `npm run cli -- status`. Wait for `ready`. Use `flow_inspect_dom` to check for the prompt and model button without submitting a job.
4. Submit a **Text to video**, **Frames to video**, **Ingredients to video**, or **Create image** job from Studio, CLI, or MCP. Generation may use account credits.

The driver supports the classic workflow picker and the model menu with Image and Video tabs. In the model menu it stops before submission if it cannot find the requested output count or aspect ratio. The available controls depend on the account and model.

## CLI Usage

```powershell
npm run cli -- status
npm run cli -- launch --browser edge
npm run cli -- video "Slow dolly shot through a sunlit architectural atrium" --ratio 16:9 --wait
npm run cli -- image "Minimalist bronze watch on wet slate, studio macro" --ratio 1:1 --wait
npm run cli -- tasks
npm run cli -- inspect
```

## Chrome / Edge Extension Setup

1. Open `edge://extensions` or `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `packages/extension`.
3. Open `http://127.0.0.1:9345`, go to the **Connect** tab, copy the extension bearer token, and paste it into the extension's **Config** panel.
4. Click the extension while viewing a Flow project. On `flow.google.com` it reads the project URL through `activeTab`. The isolated browser opens the same project using its own login. Background heartbeats are limited to the legacy sites. Reload an existing unpacked extension after updating the files.

## Safety & Compliance

This bridge never steals cookies from other profiles and never attempts to bypass login, 2FA, CAPTCHA, or anti-bot verification. Whenever Google Flow asks for sign-in or human verification, the active task pauses in `needs_user_action` with a diagnostic screenshot until you complete the prompt directly in the visible browser window and click **Resume**.
