<img src="assets/icon.svg" width="64" height="64" alt="Flow Studio icon">

# Google Flow Bridge & Flow Studio

Call [Google Flow](https://flow.google.com/) directly from a standalone Windows desktop app, MCP agents (T3 Code, Antigravity, Claude Code, Codex), the command line, Web Studio, or the Chrome/Edge companion extension. Legacy Flow project links from `labs.google` and `flow.google` also remain supported.

**[Download Windows Installer (Releases)](https://github.com/wangjin114/google-flow-bridge/releases/latest)** | **[中文快速说明](#中文说明)** | **[Changelog](CHANGELOG.md)** | **[API Contract](CONTRACT.md)**

![Flow Studio Desktop Preview](assets/flow-studio-preview.png)

## What Is Included

- **Desktop App (`packages/desktop`)**: Standalone Windows software (`Flow Studio.exe`) built on Electron 45 with dark native window, system tray status & quick controls, Windows desktop notifications, Launch at Login option, GitHub Release update checker, built-in daemon log viewer, Reveal in Explorer, and attach-first local service supervision.
- **Local Daemon (`packages/backend`)**: Single-owner HTTP + SSE service on `127.0.0.1:9345` powered by Node.js 24 built-in `node:sqlite`, isolated Edge/Chrome CDP management (default port `9344`), 3-tier media downloader with SHA-256 & magic-byte checks, optional local visible Gemini logo removal (always keeping the original file), multi-profile management, and live selector overrides.
- **MCP Server (`packages/backend/dist/mcp.js`)**: Stdio MCP server exposing 10 tools (`flow_status`, `flow_launch`, `flow_create_task`, `flow_get_task`, `flow_list_tasks`, `flow_control_task`, `flow_list_assets`, `flow_remove_logo`, `flow_inspect_dom`, `flow_patch_selectors`). Auto-starts the local daemon on demand.
- **CLI (`packages/backend/dist/cli.js`)**: Direct terminal commands for launching Flow, generating videos/images, resuming paused jobs, and inspecting selectors.
- **Web Studio (`packages/web`)**: Dark cinema control deck served at `http://127.0.0.1:9345` with incremental SSE updates, multi-output switcher, workflow-filtered image/video models, prompt reuse & task retry, searchable local asset library, multi-account profile manager, DOM inspector with JSON import/export, and one-click MCP setup snippets.
- **Chrome / Edge Companion Extension (`packages/extension`)**: Unpacked MV3 popup and side panel with `flow.google.com` support, model selection, and active project URL sync.
- **Agent Skill (`skills/google-flow/SKILL.md`)**: Ready-to-use workflow guide for AI agents calling the MCP server.

## Quick Start

### Option 1: Install Flow Studio on Windows (No Node.js Required)

1. Download `Flow.Studio-Setup-<version>-x64.exe` (installer) or `Flow.Studio-<version>-win-x64.zip` (portable) from [GitHub Releases](https://github.com/wangjin114/google-flow-bridge/releases/latest).
2. Run the installer or extract the ZIP and open `Flow Studio.exe`.
   - Note: Open-source builds are currently unsigned, so Windows SmartScreen may show a first-run warning. Verify the download against `SHA256SUMS.txt` on the Release page before continuing.
3. Click **Launch Flow browser** and sign into your Google account manually in the visible browser window.
4. Generate images or videos from Studio, or open the **Connect** tab to copy ready-to-use MCP config snippets for T3 Code, Claude, or Codex.

### Option 2: Run from Source (Node.js 24+)

```powershell
npm install
npm run dev:desktop     # Build and launch Flow Studio desktop app from source
npm run dist:desktop    # Package Windows NSIS installer and portable ZIP into dist-desktop/
```

To run only the local daemon + Web Studio without Electron:

```powershell
npm install
npm run build
npm run daemon
```

Then open `http://127.0.0.1:9345` (local token is injected automatically).

The desktop app, MCP server, CLI, and browser extension all share the same `~/.google-flow-bridge` data directory, SQLite task database, and logged-in isolated Flow browser. If the local service is already running on `127.0.0.1:9345`, Flow Studio attaches to it automatically without interrupting active jobs.

## CLI Usage

```powershell
npm run cli -- status
npm run cli -- launch --browser edge
npm run cli -- video "Slow dolly shot through a sunlit architectural atrium" --ratio 16:9 --wait
npm run cli -- image "Minimalist bronze watch on wet slate, studio macro" --ratio 1:1 --wait
npm run cli -- tasks
npm run cli -- inspect
```

Installed Windows desktop builds also bundle `resources/bin/gflow.cmd` and `resources/bin/gflow-mcp.cmd` (shown directly inside the **Connect** tab).

## Chrome / Edge Extension Setup

1. Open `edge://extensions` or `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `packages/extension` (or click **Open extension folder** inside Flow Studio's **Connect** tab).
3. Open `http://127.0.0.1:9345`, go to **Connect**, copy the extension bearer token, and paste it into the extension's **Config** panel.
4. Reload the unpacked extension after updating to a new version.

## Safety & Compliance

This bridge never steals cookies from other browser profiles and never attempts to bypass login, 2FA, CAPTCHA, or anti-bot verification. Whenever Google Flow asks for sign-in or human verification, the active task pauses cleanly in `needs_user_action` with a diagnostic screenshot until you complete the prompt directly in the visible browser window and click **Resume**.

Optional local logo removal uses the MIT-licensed `@pilio/gemini-watermark-remover` engine in a network-less headless sandbox. It removes only the visible Gemini logo, always preserves the untouched original file on disk, and leaves Google's invisible AI markers intact. You remain responsible for how you label and use generated media.

## 中文说明

Google Flow Bridge 提供独立的 Windows 桌面软件 Flow Studio、本地守护服务、MCP 服务、命令行工具以及 Chrome/Edge 扩展，用于直接调用 Google Flow 生成视频与图片并自动下载到本地。

1. **直接安装使用**：前往 [GitHub Releases](https://github.com/wangjin114/google-flow-bridge/releases/latest) 下载 Windows 安装程序或便携压缩包，双击运行 Flow Studio 即可，无需预先安装 Node.js。
2. **首次登录**：点击顶部 **Launch Flow browser** 打开独立隔离浏览器，在可见窗口中手动登录 Google 账号即可开始生成，登录态与 MCP 插件和命令行完全共享。
3. **多账号与扩展**：支持在顶部账号管理弹窗创建多个隔离 Google 账号配置；如需接入 T3 Code、Claude Code 或 Codex，直接在软件 **Connect** 标签页一键复制 MCP 配置。
4. **合规说明**：本工具只管理独立隔离浏览器配置，不提取现有浏览器 Cookie，也不绕过登录、两步验证或人机验证。遇到验证时会自动暂停并保留现场，等待你在浏览器窗口手动完成后恢复。

## License

Released under the [MIT License](LICENSE).
