# Wiri

**Ask, don't hunt.** Wiri is a fast, private, keyboard-first desktop AI assistant for Windows, built with **Tauri 2 (Rust)** and **React 19 + TypeScript + Vite**. Press a global hotkey, ask a question, and get a clean answer without leaving your current app.

API keys stay in **Windows Credential Manager**. Settings, history, and token usage are local JSON files on your PC.

## Features

- **Global hotkey palette** — `Ctrl+Shift+Space` by default. Frameless, always-on-top, skipped from the taskbar; starts hidden in the system tray.
- **Editable shortcuts** — **Settings → Shortcuts & startup** lists Global shortcut, Open settings, Copy answer, Edit answer, Save edited answer, and New line in question with short descriptions. Record new combinations with conflict checks, or reset each row to its default.
- **Inline answers (default)** — `Enter` submits, the HUD shows a thinking state with **Stop**, and the answer streams into a paper card. With OpenCode, a small activity window below the input lists tool calls as they happen (Searching the web, Running code, Running a command, etc.) with details, duration, and status.
- **Background answers (optional)** — turn on **Settings → Answers → Background answers** to close the palette immediately after `Enter`. Rust finishes the request and sends a Windows notification ("Wiri · Answer ready" or "Wiri · Couldn't answer"); clicking the answer notification reopens that answer card.
- **Answer card** — Markdown rendering, Copy, Regenerate / Ask again, in-place Edit (Done/Cancel updates history), Ask another, and an explicit rightmost **X**. The model that generated the answer appears at the bottom of the card and is saved with reopened answers. Generating and displayed answers ignore outside clicks/window blur — close with **X**, `Esc`, the hotkey, or the tray toggle.
- **Continue conversation** — **Continue conversation** sits beside **Ask another** on every answer card. It returns to the input with a context chip showing the previous question and sends prior turns (up to 8 turns / 24k chars) as conversation context. Follow-ups stay linked in history; **Ask another**, closing the palette, or the chip's X starts a fresh session.
- **History as chat sessions** — completed turns are saved newest-first (up to 100) in `%APPDATA%\com.wiri.app\history.json` with `parentId` links. **Settings → History** groups each conversation under its initial prompt with **Continue** and **Delete** icons; **Continue** opens Wiri in a chat session with your questions, answers, and model used at the bottom of each response, and lets you keep chatting inline. Search across all turns.
- **Token usage in Settings** — total/input/output tokens and completed requests, plus a per-provider table showing **only providers with non-zero stats**. Stored in `usage.json`; reset with inline confirmation.
- **Model effort** — **Settings → Answers → Model effort**: `Auto` (default, sends no parameter), `Low`, `Medium`, or `High` (`reasoning_effort` for OpenAI/OpenAI-compatible, `output_config.effort` for Anthropic).
- **OpenCode CLI (agent mode)** — when `opencode` is installed and **Settings → AI provider → Use OpenCode CLI** is on (default), Wiri runs `opencode run --agent wiri` in its own OpenCode workspace. The custom `wiri` agent can use tools and web search but denies file-edit permissions and is instructed never to change files/folders. If the CLI isn't installed, answers fall back to the provider API below. `WIRI_OPENCODE_PATH` overrides auto-detection.
- **Providers** — OpenAI, Anthropic, and OpenAI-compatible endpoints (Ollama, LM Studio, OpenRouter, etc.) with streaming, cancellation, and usage parsing. Used directly when OpenCode is disabled or unavailable.
- **Themes** — Light (default) and Dark in **Settings → Appearance**; applies to the palette, answer cards, History, token usage, and Settings.
- **System tray** — Ask Wiri, Settings, Start with Windows, Quit Wiri. Left-click toggles/summons; only Quit exits.

## Run and build (Windows)

Prerequisites: Windows 10/11 x64 with WebView2, Rust stable MSVC, Visual Studio 2022 Build Tools (Desktop development with C++), Node.js 22.12+ or 24.

```powershell
npm install
npm run tauri dev                 # starts hidden in the tray
$env:WIRI_SHOW_ON_START = "1"; npm run tauri dev   # show the palette immediately

npm run tauri build               # release app + NSIS and MSI installers
```

Outputs:

- `src-tauri/target/release/bundle/nsis/Wiri_0.9.0_x64-setup.exe` (per-user installer)
- `src-tauri/target/release/bundle/msi/Wiri_0.9.0_x64_en-US.msi`
- `src-tauri/target/release/wiri.exe` (standalone)

Tagged `v*` releases publish the setup exe, MSI, and standalone `wiri.exe` on GitHub Releases.

On Windows, install the app for proper toast identity; development builds may show PowerShell's name/icon. Installers are unsigned, so SmartScreen may warn.

## Keyboard shortcuts

| Context | Shortcut | Action |
|---|---|---|
| Anywhere | `Ctrl+Shift+Space` | Summon/hide Wiri (or focus Settings if open) |
| Palette | `Enter` / `Shift+Enter` | Submit / new line |
| Palette / answer | `Esc` | Cancel edit, then hide; `Ctrl+,` opens Settings |
| Thinking | **Stop** | Cancel inline request and return with question prefilled |
| Answer card | **X** | Close (rightmost header button) |
| Answer card | `Ctrl/Cmd+C`, `Ctrl/Cmd+E` | Copy answer / edit |
| Editing | `Ctrl/Cmd+Enter`, `Esc` | Done / Cancel |
| Answer footer | **Continue conversation** / **Ask another** | Follow up with context / start fresh |

Defaults are shown above; edit them in **Settings → Shortcuts & startup** (`Enter` submits and `Esc` closes).

## Configuration

Settings are stored in `%APPDATA%\com.wiri.app\settings.json` (atomic writes; missing/corrupt files fall back to defaults):

```json
{
  "provider": "openai",
  "model": "gpt-4.1-mini",
  "baseUrl": "http://localhost:11434/v1",
  "systemPrompt": "You are Wiri, a thoughtful desktop assistant. Answer directly and helpfully.",
  "verbosity": "balanced",
  "effort": "auto",
  "backgroundAnswers": false,
  "useOpencode": true,
  "opencodeModel": "",
  "temperature": 0.4,
  "theme": "light",
  "hotkey": "Ctrl+Shift+Space",
  "copyShortcut": "Ctrl+C",
  "editShortcut": "Ctrl+E",
  "saveShortcut": "Ctrl+Enter",
  "settingsShortcut": "Ctrl+,",
  "newlineShortcut": "Shift+Enter",
  "launchAtLogin": false
}
```

- **API keys:** stored per provider in Windows Credential Manager (`com.wiri.app` / `api-key:<provider>`); never written to JSON or returned to the UI. For non-Windows local development, `WIRI_API_KEY` is used as a fallback.
- **OpenCode:** auto-detected on `PATH`, in `%USERPROFILE%\.opencode\bin`, npm/package-manager folders, or via `WIRI_OPENCODE_PATH`. `opencodeModel` is optional (`provider/model` passed as `--model`; blank uses OpenCode's default). Wiri writes its no-edit `wiri` agent and automatic `websearch.provider` selection to `%APPDATA%\com.wiri.app\opencode-workspace\opencode.json`; user auth/config still applies.
- **Verbosity** is `concise`, `balanced`, or `detailed`; **Base URL** applies only to OpenAI-compatible providers (`/chat/completions` is appended).
- **Storage files** (all under `%APPDATA%\com.wiri.app\`): `settings.json`, `history.json`, `usage.json`.

## Architecture

- `src-tauri/src/` — `lib.rs` (plugins/setup), `commands.rs` (IPC + background task), `llm.rs` (providers, SSE, effort, usage, conversation messages), `opencode.rs` (CLI detection, no-edit workspace/agent, JSONL activity/event parsing, process streaming/cancel), `history.rs` (flat parent-linked turns, context budget), `usage.rs`, `notifications.rs` (toasts + click handler), `settings.rs`, `secrets.rs`, `hotkey.rs`, `tray.rs`, `windows.rs` (`Palette` / `Answer` / `Settings` modes), `state.rs`.
- `src/` — `PaletteView.tsx` (inline or background input, thinking/activity window/streaming/answer/edit, Continue conversation), `AnswerView.tsx` (answer card reopened from notifications), `SettingsView.tsx` (provider, appearance, answers, history sessions, token usage, shortcuts/startup), `ChatView.tsx` (history chat session), `ActivityWindow.tsx`, `MarkdownView.tsx`, `lib/`, `styles/`.
- **Tests:** 45 Vitest frontend tests in 5 files; 76 Rust unit tests. Windows CI (`.github/workflows/build-windows.yml`) runs fmt, clippy, tests, frontend build, and NSIS/MSI bundles.

## Known limitations

- Typed palette only — no voice input, file attachments, or screen context.
- Background mode keeps one request in flight; a newer question supersedes an older one silently.
- Notification clicks are detected while the toast is on screen; clicks from Action Center are not reported by the notification plugin. Error notifications are informational.
- Token counts depend on provider metadata; some OpenAI-compatible servers report none (their requests still count, tokens stay zero). Effort support varies by model.
- OpenCode runs Wiri's custom no-edit `wiri` agent and shows the answer when the run finishes while the activity window lists completed tool calls. Answers use OpenCode's own provider/model/auth settings; OpenCode is a separate Token usage row.
- History and usage are unencrypted local JSON; no export/import or cost estimates. Installers are unsigned with no auto-update.

## License

MIT — see [LICENSE](LICENSE). Bundled fonts are SIL OFL via `@fontsource`. `docs/references/` (ignored by Git) contains third-party design research only and is not part of the app.
