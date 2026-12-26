# Wiri

**Ask, don't hunt.** Wiri is a fast, private, keyboard-first desktop AI assistant for Windows. Press a global shortcut, type a question, and get a clean answer in a compact palette — by default Wiri waits and streams the answer inline. Optionally enable **Background answers** in Settings to close the input immediately and get a Windows notification when the answer is ready; clicking that notification reopens the full answer card. History, token usage, and appearance live in Settings.

Built with **Tauri 2** (Rust backend) and **React 19 + TypeScript + Vite**. API keys stay in **Windows Credential Manager**; settings, history, and usage stats stay in plain JSON files on your PC.

---

## What Wiri does

- **Global hotkey palette** — `Ctrl+Shift+Space` by default (configurable in Settings). Summons a compact, frameless, transparent, always-on-top HUD centered near the top of the monitor containing the cursor. It does not appear in the taskbar or Alt+Tab while in palette mode.
- **Inline answers (default)** — `Enter` submits, `Shift+Enter` adds a new line, empty input never submits. The HUD shows the thinking gradient rim and a **Stop** button, the answer streams into the paper card, and the final card supports Copy, Regenerate, Edit, Ask another, and an explicit **X** close button. To avoid accidental dismissal, clicking away from the answer card does not close it — use the rightmost **X**, `Esc`, or the hotkey/tray toggle.
- **Background answers (optional)** — Turn on **Settings → Answers → Background answers** to close the palette immediately after `Enter`. Rust finishes the request in the background and posts a native notification; clicking an answer notification reopens that exact answer in the full answer card (Copy, Edit, ask again, Ask another, **X**). Pressing the hotkey while an answer is pending lets you ask again; the newer question supersedes the older request.
- **Native notifications** — In background mode, successful answers show a clean plain-text preview ("Wiri · Answer ready"); clicking the notification opens the answer card. Failures show a short explanation ("Wiri · Couldn't answer"); error notifications are informational. On Windows, toasts use Wiri's identity once installed; development builds may show PowerShell's name and icon.
- **Consistent Light and Dark themes** — One **Theme** choice in **Settings → Appearance** drives the command capsule, inline/reopened answer card, Settings window, and History answers together. **Light** uses warm paper with an ink rim; **Dark** uses a quiet charcoal capsule and answer card with soft light text. Defaults to Light; the choice is persisted in settings.
- **History in Settings** — Every completed answer is saved automatically, newest first. Expand an entry to read its full Markdown answer (with copyable code blocks and safely rendered links), search across questions and answers, copy an answer, delete single entries, or clear everything with inline confirmation. Edits in the inline or reopened answer card update the saved entry. Cancelled and failed requests are never saved. Up to 100 recent entries stay on this PC.
- **Token usage** — **Settings → Token usage** shows total tokens, input tokens, output tokens, and completed requests, plus a per-provider breakdown that **lists only providers with non-zero usage**. Counts come from provider usage metadata, persist in `usage.json`, and can be reset with inline confirmation.
- **Model effort** — **Settings → Answers** offers Auto, Low, Medium, and High effort. Auto sends no effort parameter so any model keeps working; Low/Medium/High send `reasoning_effort` for OpenAI/OpenAI-compatible requests and `output_config.effort` for Anthropic.
- **System tray** — **Ask Wiri**, **Settings…**, **Start with Windows** (check item), **Quit Wiri**. Left-click toggles/summons the palette. Closing or hiding the window never quits; only **Quit Wiri** exits. Wiri starts hidden in the tray.
- **Settings** — OpenAI, Anthropic, and OpenAI-compatible providers with native Rust implementations; secure per-provider API keys; model; custom base URL; theme (Light/Dark); optional system prompt; verbosity; model effort; background-answers toggle (off by default); temperature; searchable history with copy/delete/clear; token usage statistics; shortcut recorder; launch-at-login toggle. Changes to non-secret settings persist to JSON atomically.
- **Resilient requests** — Human-readable failures for missing keys, rejected keys, rate limits, timeouts, network issues, bad base URLs/models, and malformed responses are shown inline in the default mode or delivered as error notifications in background mode, and are never saved to history.
- **Single instance** — Launching Wiri again focuses the running palette (or opens Settings with `--settings`).
- **Quiet, local UI** — Bundled local fonts, no remote code or content, reduced-motion support, keyboard-first focus rings, original Wiri mark and icon.

---

## Prerequisites (Windows)

- **Windows 10/11 (x64)** with **Microsoft Edge WebView2 Runtime** (preinstalled on Windows 11; install the Evergreen runtime on Windows 10 if missing).
- **Rust (stable) with the MSVC toolchain** — install via [rustup](https://rustup.rs/):
  ```powershell
  winget install Rustlang.Rustup
  rustup default stable-msvc
  ```
- **Visual Studio 2022 Build Tools** with the **Desktop development with C++** workload (MSVC linker + Windows SDK). The lightweight alternative is:
  ```powershell
  winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
  ```
- **Node.js 22.12+ or 24** and npm (developed and built with Node 24).
- The Tauri CLI comes from the project's devDependencies (`npm run tauri …`); no global install is required.

Linux/macOS are not the target platform. The Rust code compiles for Windows and has non-Windows fallbacks, but a native host build would also require Tauri's Linux/macOS system dependencies and is not maintained here.

---

## Run and build

```powershell
# from the repository root
npm install

# Development: launches Wiri hidden in the tray (find the Wiri tray icon)
npm run tauri dev

# Development with the palette visible immediately (PowerShell):
$env:WIRI_SHOW_ON_START = "1"; npm run tauri dev

# Or pass app arguments. Tauri's runner needs the extra "--" separator
# (npm consumes the first one; Tauri then sees: tauri dev -- -- --show):
npm run tauri dev -- -- -- --show

# Open Settings directly on launch:
npm run tauri dev -- -- -- --settings
```

`WIRI_SHOW_ON_START` / `--show` and `--settings` are convenience flags for development. Normal launches (including autostart) always begin hidden in the tray; use the hotkey or the tray icon.

### Production build (Windows)

```powershell
npm run tauri build
# or explicitly:
npm run tauri build -- --bundles nsis,msi
```

Outputs (names may vary slightly by version):

- `src-tauri/target/release/bundle/nsis/Wiri_0.4.0_x64-setup.exe` — per-user NSIS installer, no admin prompt.
- `src-tauri/target/release/bundle/msi/Wiri_0.4.0_x64_en-US.msi` — WiX MSI installer.

The Standalone executable is also at `src-tauri/target/release/wiri.exe`. Installers are **not code-signed** yet, so SmartScreen may warn on first run. Add a code-signing certificate to `bundle.windows` (or the Tauri signing environment) before distributing publicly.

### Frontend-only commands

```powershell
npm run dev        # Vite dev server (browser preview with the mock bridge)
npm run build      # tsc --noEmit && vite build -> dist/
npm test           # Vitest unit tests
npm run preview    # preview the production frontend build (no mock bridge)
```

### UI preview (browser only)

Running `npm run dev` and opening `http://localhost:1420` outside Tauri loads a **development-only mock bridge** (`src/lib/mock.ts`). It simulates streaming answers, errors, clipboard, settings persistence, hotkey capture, and settings routing so the full interface can be reviewed or UI-tested without Rust. It is loaded lazily only when `import.meta.env.DEV` is true and the Tauri runtime is absent; production builds never include or activate it, and real API calls are never faked inside Tauri.

Mock triggers that are useful for reviewing error states: ask a question containing `fail` (rate limit) or `nokey` (missing key). Saving a hotkey of `Ctrl+Alt+X` simulates a registration conflict.

---

## Using Wiri

### Hotkey and window lifecycle

| Action | Behaviour |
| --- | --- |
| Global hotkey (default `Ctrl+Shift+Space`) | Hidden → summons the palette. Palette or answer card in front → hides it. Settings in front → focuses Settings (protects unsaved edits). |
| Tray left-click | Hidden → summons the palette. Palette or answer card in front → hides it (including the focus-loss caused by the click itself). Settings in front → focuses Settings. |
| Tray → **Ask Wiri** | Always summons the palette, including from Settings. |
| Tray → **Settings…** | Opens Settings, or focuses it if already open. |
| Tray → **Start with Windows** | Toggles launch-at-login immediately and syncs the Settings toggle. |
| Tray → **Quit Wiri** | Cancels any in-flight request and exits. Only way to quit besides ending the process. |
| `Enter` in palette | Default: waits in the palette (thinking → streaming → answer card). With **Background answers** on: starts the request, closes the palette immediately, and notifies when the answer arrives. |
| **Stop** while thinking (default mode) | Cancels the inline request and returns to the ask palette with the question prefilled. |
| Click an answer notification (background mode) | Reopens that exact answer in the answer card (full Markdown, Copy, Edit, ask again, Ask another, **X**). |
| **X** in an answer card | Rightmost header button (after Copy and Regenerate/ask-again). Closes the inline or reopened answer card. |
| `Esc` in palette / answer | In edit mode: cancels the edit and stays open. Otherwise: hides the palette/card (in background mode pending requests keep running; in default mode an inline request is cancelled). |
| `Esc` in Settings | Hides Settings (while recording a shortcut, `Esc` only cancels recording). |
| Click outside / focus loss | Hides the idle/thinking/error palette (cancelling an inline request; background answers keep running). **Answer cards ignore outside clicks and window blur** and stay open until dismissed with **X**, `Esc`, the hotkey, or the tray. Settings never hide on blur. |
| Close button / `Alt+F4` | Hides the window; the process keeps running in the tray. |
| Back to Wiri (Settings) | Switches the window back into a fresh, focused palette. |

- The palette takes focus intentionally so you can type immediately. On Windows, Wiri uses `ShowWindow`/`BringWindowToTop`/`SetForegroundWindow` plus a brief Alt-tap foreground-lock workaround so it reliably comes to the front from a global hotkey.
- Window **focus loss** hides the palette only in `Palette` mode (outside a 280 ms activation grace period). Answer cards run in `Answer` mode, so losing focus never closes them; Settings mode is also exempt. Clicking the transparent backdrop of an answer card is ignored for the same reason.
- Hiding **hides, never destroys**, the single WebView. Re-summoning is instant; the frontend remounts the view so state (query, streaming answer, edits, errors, timers) is fully reset, and the hidden event resets it immediately so stale content cannot flash.
- **Default inline mode:** the frontend calls `ask`, receives streamed `ask-chunk` events, and cancels an in-flight request via `cancel_request` when the palette is dismissed or Settings opens. **Background mode (opt-in):** `ask_in_background` spawns a Rust task that owns the request, saves history and usage on completion, and posts the notification. Hiding, blurring, or opening Settings does not cancel it; only **Quit** or submitting a newer question (which supersedes the older in-flight request) stops it.
- **Palette geometry:** 720 logical px window width with a 680 px HUD, anchored top-center of the cursor's monitor (7% from the top, minimum 22 px). Resizing follows the same stored monitor anchor, so moving the mouse to another display while the palette is open does not teleport it. Multi-monitor DPI scaling is handled with physical pixels.
- **Settings geometry:** switches the same window to 1000×760 logical px (minimum 760×600), centered on the active monitor, resizable, always-on-top disabled, and shown in the taskbar. Custom frameless titlebar provides dragging and close. Palette mode restores always-on-top, hides from the taskbar, clears the minimum size, and disables resizing.
- On Windows the transparent window uses `noRedirectionBitmap: true` plus an opaque dark/cream CSS surface and transparent margins so no white flash appears.
- If another application already owns the saved shortcut, Wiri still starts in the tray and shows a warning in Settings; saving a different shortcut re-registers it and rolls back to the old one if registration fails.

### Keyboard shortcuts

| Context | Shortcut | Action |
| --- | --- | --- |
| Ask palette | `Enter` | Submit the question (ignored when empty or while an IME is composing). Default: wait inline; background mode: close palette + notify. |
| Ask palette | `Shift+Enter` | Insert a new line; the HUD grows up to ~128 px and then scrolls. |
| Thinking (default mode) | **Stop** | Cancel the inline request and return to the ask palette with the question prefilled. |
| Ask palette / answer | `Esc` | Cancel editing if editing; otherwise hide the palette/answer card (inline requests cancel; background answers keep running). |
| Ask palette | `Ctrl+,` | Open Settings (cancels an inline request; background answers keep running). |
| Settings | `Esc` | Hide Settings unless the shortcut recorder is capturing keys. |
| Answer card | **X** (click) | Close the inline or reopened answer card. Clicking outside the card does not close it. |
| Answer card | `Esc` | In edit mode: discard the edit and stay open. Otherwise: hide the answer card. |
| Answer card | `Ctrl/Cmd+C` | Copy the whole answer when nothing is selected; selected text copies normally. |
| Answer card | `Ctrl/Cmd+E`, click answer text, or **Edit** | Enter edit mode. `Ctrl+E`/Edit selects all text; clicking places the caret at the end. |
| Editing answer | `Ctrl/Cmd+Enter` or **Done** | Save the edit (re-renders Markdown, shows **Edited** + a brief **Saved** chip, and updates the history entry). |
| Editing answer | `Esc` or **Cancel** | Discard the edit and return to the saved answer. |
| Editing answer | `Ctrl/Cmd+C` | With a selection: native copy. With no selection: copy the entire current draft and show **Copied**. |
| Answer card | **Ask another** | Hide the answer card and return to a fresh, focused input palette. |
| Inline answer card | **Regenerate** | Re-ask the same question inline (returns to the thinking state). |
| Reopened answer card | **Ask this question again** | Re-run the same question in the background (the card hides; a new notification arrives later). |
| Answer card | Code block **Copy** / links | Copy that block's source, or open validated `http(s)` links in the browser, without triggering edit mode. |
| History | Click entry / **Copy** | Expand or collapse an answer; **Copy** copies its saved Markdown source (code blocks have their own **Copy**). |

Text in the answer card and expanded history answers can be selected and copied normally. With the default settings, a submitted question stays in the palette and streams into the answer card; with **Background answers** enabled, the palette closes immediately and the answer card appears when its notification is clicked. In both modes the answer card stays open when it loses focus — close it with the rightmost **X** (or `Esc`/hotkey/tray).

---

## Configuration

Open **Settings** from the tray, the sliders button in the HUD, the error card's **Open settings**, or `Ctrl+,`.

### AI provider

| Provider | Endpoint | Default model | API key |
| --- | --- | --- | --- |
| OpenAI | `https://api.openai.com/v1/chat/completions` (Chat Completions, SSE) | `gpt-4.1-mini` | Required |
| Anthropic | `https://api.anthropic.com/v1/messages` (Messages API, SSE, `anthropic-version: 2023-06-01`) | `claude-sonnet-4-5` | Required |
| OpenAI-compatible | `<base URL>/chat/completions` (appended automatically unless already present) | `llama3.2` | Optional (send `Authorization: Bearer` when saved; omit for local servers like Ollama) |

Default model names are starting points and will age; model names are validated only for presence/characters, so any model your account or server accepts can be typed in. Switching provider resets Model and Base URL to that provider's defaults so a model from one API is never accidentally sent to another.

- **Base URL** — shown for OpenAI-compatible providers. Must be `http://` or `https://`, have a host, contain no credentials, query string, or fragment. The backend appends `/chat/completions` unless the URL already ends with it.
- **API keys** — stored per provider in **Windows Credential Manager** via the `keyring` crate (service `com.wiri.app`, account `api-key:openai`, `api-key:anthropic`, `api-key:openai_compatible`). Keys are only retrieved and used inside Rust. They are never returned to the frontend, never written to settings JSON, and never logged. Saving trims and validates the key, clears the input, and only reports success/errors.
- **Non-Windows development** — secure storage is unavailable there; Settings disables key entry and explains the fallback. The backend reads `WIRI_API_KEY` from the environment if set (used for all providers for local development only). This fallback is compiled out on Windows.

### Appearance

- **Theme** — choose **Light** (warm paper surfaces with ink text) or **Dark** (quiet charcoal surfaces with soft light text). The command capsule, inline/reopened answer card, Settings window, and rendered History answers always use the same theme. Light is the default, and older settings files without `theme` also default to Light. Choosing a theme marks Settings as having unsaved changes; press **Save changes** to apply and persist it.

### Answers

- **System prompt** — optional, up to 8,000 characters; **Use default** restores Wiri's default prompt. Blank is allowed.
- **Answer verbosity** — `Concise`, `Balanced`, or `Detailed`. Wiri appends a short formatting instruction to the system prompt; Anthropic's `max_tokens` is 2,048 (4,096 for Detailed).
- **Model effort** — `Auto`, `Low`, `Medium`, or `High`. `Auto` (default, and used for older settings files) sends no effort parameter so non-reasoning models keep working. `Low`/`Medium`/`High` send `reasoning_effort` for OpenAI and OpenAI-compatible requests, and `output_config: { effort }` for Anthropic; if a model or compatible server rejects the parameter, the failure is shown inline (default mode) or arrives as an error notification (background mode).
- **Background answers** — toggle switch, **off by default**. Off keeps the classic inline flow: stay in the palette, show the thinking state, stream into the answer card, and close the card with the explicit **X** / `Esc` / hotkey instead of click-away. On enables the notification flow: `Enter` closes the palette immediately, Rust keeps the request running and notifies on completion/failure, and clicking an answer notification reopens that answer card. Applies to new questions after saving; older settings files default to off.
- **Temperature** — slider from `0.00` (Precise) to `1.00` (Creative), step `0.05`, default `0.40` (kept within the range accepted by all three providers).

### Shortcut & startup

- **Global shortcut** — click the field, hold at least one modifier (`Ctrl`, `Alt`, `Shift`, or `Super`/`Win`) and press a key. Supported keys: `A–Z`, `0–9`, `F1–F24`, `Space`, `Enter`, `Tab`, `Backspace`, `Delete`, `Insert`, `Home`, `End`, `PageUp`, `PageDown`, and arrow keys. `Esc` cancels recording; plain `Tab` leaves the field. The backend normalizes modifiers into `Ctrl+Alt+Shift+Super+Key` order and rejects combos Windows reserves (`Win+L/D/E/I/R/S/X/Tab/Space`, `Alt+Tab/F4`, `Ctrl+Esc/Delete`). Saving registers the new shortcut first and rolls back on failure.
- **Start with Windows** — enabled through `tauri-plugin-autostart` (per-user Run registration). Toggling here applies on **Save changes**; toggling from the tray applies immediately. Both stay in sync. Wiri starts hidden in the tray either way.

### History

- Completed answers are recorded automatically in `%APPDATA%\com.wiri.app\history.json` together with the exact question, full Markdown answer, and creation timestamp. Cancelled requests, failed requests, and superseded requests are never saved.
- **Settings → History** lists entries newest first. Click an entry to expand its rendered Markdown answer, use the search box to match text in either the question or the answer, copy an answer with one click, delete a single entry, or choose **Clear all** and confirm inline. Expanded answers use the safe Markdown renderer with copyable code blocks and links opened through the opener plugin.
- Editing and saving an answer — either inline in default mode or after opening it from a background-mode notification — updates the matching history entry and marks it **Edited** with the updated time. **Regenerate** / **Ask this question again** and asking the same question again create new entries.
- Up to 100 recent entries are kept, and older entries drop off the end of the list.
- History is written via temp file + rename. It is plain local JSON like settings (never synced), so clear it from Settings if a question or answer is sensitive. Corrupt or missing history starts empty and recovers on the next completed answer; a history write failure is logged and never discards an answer.

### Token usage

- **Settings → Token usage** shows four summary cards (total, input, output, completed requests) and a provider table containing **only providers with non-zero stats** (in OpenAI, Anthropic, OpenAI-compatible order). Counts accumulate across completed answers and persist in `%APPDATA%\com.wiri.app\usage.json`; **Reset usage** asks for inline confirmation and zeroes all counters, returning to the empty state.
- Usage comes from provider metadata: OpenAI/OpenAI-compatible streaming requests ask for a final usage chunk via `stream_options: { include_usage: true }` (with a one-time fallback without it if a compatible server rejects that field); Anthropic uses `message_start` + `message_delta` usage (including prompt-cache tokens in input). Non-stream fallbacks are parsed too.
- Some OpenAI-compatible servers don't report token counts; those completed answers still increment **Requests** but contribute zero tokens. Cancelled and failed requests never increment any usage counter. A usage write failure is logged and never discards an answer.
- Reset usage or delete history independently; usage totals are stored separately from history and are never sent anywhere.

### Settings file

Non-secret settings are stored by Rust in the app config directory:

```
%APPDATA%\com.wiri.app\settings.json
```

```json
{
  "provider": "openai",
  "model": "gpt-4.1-mini",
  "baseUrl": "http://localhost:11434/v1",
  "systemPrompt": "You are Wiri, a thoughtful desktop assistant. Answer directly and helpfully.",
  "verbosity": "balanced",
  "effort": "auto",
  "backgroundAnswers": false,
  "temperature": 0.4,
  "theme": "light",
  "hotkey": "Ctrl+Shift+Space",
  "launchAtLogin": false
}
```

The file is written via a temp file + rename. Missing fields fall back to defaults, unknown fields are ignored, and a missing/corrupt/unreadable file falls back to defaults instead of blocking startup. `theme` accepts `"light"` or `"dark"`; `effort` accepts `"auto"`, `"low"`, `"medium"`, or `"high"`; `backgroundAnswers` is a boolean (default `false`). `baseUrl` is only used by the OpenAI-compatible provider (it is kept populated for convenience when switching providers).

---

## Architecture

```
wiri/
├── index.html                      # Transparent pre-paint root, data-URL favicon, no remote assets
├── package.json / vite.config.ts / vitest.config.ts / tsconfig.json
├── src/
│   ├── main.tsx                    # Bundled fonts, CSS, dev-only mock bridge bootstrap
│   ├── App.tsx                     # View + theme orchestration: palette ↔ answer ↔ settings, session remounts
│   ├── components/
│   │   ├── PaletteView.tsx         # Dual-mode capsule: inline thinking/streaming/answer/edit (default) + opt-in background submit
│   │   ├── AnswerView.tsx          # Reopened answer card: Markdown, Copy, Edit/Done/Cancel, ask again, Ask another, X close
│   │   ├── SettingsView.tsx        # Provider/key/appearance/answers/history/usage/shortcut/startup UI + save bar
│   │   ├── MarkdownView.tsx        # Safe react-markdown rendering + copyable CodeBlock
│   │   ├── HotkeyRecorder.tsx      # Keyboard capture field
│   │   └── WiriMark.tsx            # Original Wiri "whirl" mark + seven-bar Waveform
│   ├── lib/
│   │   ├── bridge.ts               # Typed invoke/listen wrappers + clipboard fallback
│   │   ├── mock.ts                 # Dev-only browser mock bridge (never used in Tauri)
│   │   ├── types.ts                # Shared frontend types, provider metadata
│   │   ├── hotkey.ts               # Key capture/format helpers, copy shortcut detection
│   │   ├── markdown.ts             # Code block extraction, external URL checks
│   │   ├── errors.ts               # Ask error normalization, titles, settings/retry policy
│   │   ├── history.ts              # History search filter + local timestamp formatting
│   │   └── settings.ts             # Settings equality, provider switching, key placeholders
│   ├── styles/                     # Light/Dark tokens, base, palette/HUD, Markdown, settings
│   └── lib/*.test.ts               # Vitest unit tests (hotkeys, markdown, errors, history, settings)
├── src-tauri/
│   ├── Cargo.toml / Cargo.lock / build.rs
│   ├── tauri.conf.json             # Window config, CSP, bundle metadata
│   ├── capabilities/default.json   # Minimal capability set: core:default only
│   ├── icons/                      # Original SVG icon + generated PNG/ICO/ICNS assets
│   └── src/
│       ├── main.rs / lib.rs        # Tauri builder, plugins (incl. notifications), setup, window events
│       ├── commands.rs             # IPC commands, background ask task, answer-mode flag, settings save & rollback
│       ├── settings.rs             # Settings model (Theme, Effort, BackgroundAnswers), validation, merge/load/save
│       ├── history.rs              # HistoryEntry model, capped local history store, atomic save, tests
│       ├── usage.rs                # TokenUsage, per-provider UsageStore + summary, usage.json, tests
│       ├── notifications.rs        # Answer/error notifications, click handler, Markdown preview, tests
│       ├── secrets.rs              # Windows Credential Manager (keyring) + dev env fallback
│       ├── llm.rs                  # Provider requests, effort params, SSE/usage parsing, errors, tests
│       ├── hotkey.rs               # Shortcut parsing/validation, register/swap/rollback, tests
│       ├── tray.rs                 # Tray icon, menu items, autostart check item
│       ├── windows.rs              # Summon/hide/open-answer/settings geometry, focus workaround, blur logic
│       └── state.rs                # AppState: settings, history, usage, active request token, anchor
├── docs/
│   ├── wispr-flow-research.md      # Internal visual-language research (not product copy)
│   ├── references/                 # Internal third-party research images (not shipped)
│   └── screenshots/                # Previews of Wiri's own UI from the mock bridge
└── .github/workflows/build-windows.yml
```

### Backend modules

- **`lib.rs`** registers, in order: single-instance, global-shortcut (handler toggles the palette on press), autostart (`--hidden` argument), opener (with injected JS link handling disabled), clipboard manager, and notification plugin. Setup loads settings, history, and usage, builds one `reqwest::Client`, manages `AppState`, registers the hotkey, refreshes autostart if enabled, creates the tray, registers the Rust-only notification click handler, and handles `--show`/`--settings`. `on_window_event` maps `CloseRequested` → hide (unless quitting) and `Focused(false)` → palette/answer blur logic.
- **`commands.rs`** exposes only purpose-built commands to the webview:
  `get_settings`, `save_settings`, `set_api_key`, `clear_api_key`, `get_history`, `update_history_answer`, `delete_history_entry`, `clear_history`, `get_usage`, `reset_usage`, `frontend_ready`, `ask`, `ask_in_background`, `cancel_request`, `set_answer_open`, `hide_window`, `open_settings`, `close_settings`, `set_palette_height`, `copy_text`, `open_external`, `start_dragging`.
  `save_settings` validates/normalizes, swaps the global hotkey, applies launch-at-login, persists JSON, emits `theme-changed` when the theme changed, and rolls back prior external changes if any later step fails. `frontend_ready` returns both the starting view and the saved theme so the UI paints in the right palette before it is shown. `SettingsInfo` also carries the app version from `Cargo.toml` for the Settings footer. `ask` and `ask_in_background` share `llm::ask`: the default inline palette awaits `ask` and consumes streamed chunks, while background mode (opt-in) spawns `ask_in_background`, which sends an answer notification carrying the history entry id on success (ignores cancelled requests) and an error notification on failure. `set_answer_open(true)` switches Rust into `Answer` mode while an inline answer is displayed; `false` only reverts `Answer` back to `Palette` (never overriding Settings).
- **`history.rs`** owns the newest-first, capped (100-entry) `HistoryStore` persisted to `%APPDATA%\com.wiri.app\history.json`. It validates IDs/answers, rejects empty or oversized entries, drops malformed entries when loading, recovers from missing/corrupt files, and uses the same temp-file + rename write pattern as settings. `get_history`, `update_history_answer`, `delete_history_entry`, and `clear_history` expose it to Settings; `record` is called from `llm::ask` for every non-cancelled completion using the request ID as the entry ID.
- **`usage.rs`** owns `TokenUsage` and the local per-provider `UsageStore` persisted to `%APPDATA%\com.wiri.app\usage.json`. Each completed answer increments that provider's `requests` and adds reported input/output tokens with saturating arithmetic; `summary()` produces totals and only includes provider rows that have non-zero usage, in OpenAI, Anthropic, OpenAI-compatible order. `get_usage` / `reset_usage` expose it to Settings; metadata is stored separately from history and never leaves the machine.
- **`notifications.rs`** uses `tauri-plugin-notification` from Rust (never exposed to the webview) to show "Wiri · Answer ready" with a plain-text Markdown preview, or "Wiri · Couldn't answer" with the error message. Answer notifications carry `extra.historyId`; `register_click_handler()` listens for desktop taps, ignores error notifications, and opens the matching entry in the answer card (falling back to the latest entry when the payload lacks an id). Notification failures are logged and never affect the answer.
- **`llm.rs`** builds provider-specific requests (system prompt + verbosity directive + optional effort parameter), sends with `reqwest` (`native-tls`/schannel on Windows; 15 s connect timeout, 180 s total timeout, redirects disabled, Wiri user agent), handles provider errors, and streams SSE. Streaming OpenAI/compatible requests ask for a final usage chunk via `stream_options.include_usage`; if a compatible server rejects that field, Wiri retries once without it. An incremental `SseParser` handles arbitrary chunk splits, CRLF, comments, multi-line `data:` fields, and UTF-8 split across chunks. Usage is parsed from OpenAI `usage` chunks, Anthropic `message_start` + `message_delta` usage (including cache tokens), and non-stream JSON fallbacks. OpenAI-compatible servers that ignore `stream: true` and return plain JSON are detected and parsed. Anthropic `thinking_delta` blocks are ignored. Each new ask cancels a previous active request; `cancel_request` cancels by request ID through a `tokio_util::sync::CancellationToken`. Chunks are still emitted as `ask-chunk` events for compatibility; the command resolves with `{ requestId, text, cancelled }` or a structured error `{ code, message, retryable }`. Successful non-cancelled answers are recorded in `HistoryStore` and `UsageStore` before the command resolves; disk failures are logged without discarding the answer.
- **`secrets.rs`** uses `keyring` 4.2 (`windows-native-keyring-store` via default `v1` feature) only for Windows targets. API key validation rejects whitespace/control/non-ASCII characters and oversized keys without echoing the value.
- **`windows.rs`** handles monitor selection by cursor, physical-pixel frames, resize while in `Palette` or `Answer` mode, settings centering, opening the answer card from a notification click, focus loss/blur, tray/hotkey toggles, Windows foreground workaround, and the tray click/blur double-toggle guard. `on_window_blur` only auto-hides in `Palette` mode, so answer cards stay open when focus moves away; closing them requires the X button, Esc, the hotkey, or the tray toggle. Hiding/blurring/opening Settings never cancels a background answer request; inline requests are cancelled by the frontend on unmount.
- **`state.rs`** holds settings, history, usage, view mode, active request token, monitor anchor, hotkey error, focus grace timestamp, blur-hide marker, quitting flag, and the shared HTTP client.

### Events (Rust → frontend)

| Event | Payload | Meaning |
| --- | --- | --- |
| `ask-chunk` | `{ requestId, delta }` | Streamed text delta emitted by `llm::ask`; kept for compatibility, not consumed by the background-answer palette. |
| `show-answer` | `HistoryEntry` | Emitted by `windows::open_answer` when an answer notification is clicked; App shows `AnswerView` for that entry. |
| `palette-summon` | none | Show/reset the palette to idle; remounts the view. |
| `view-changed` | `{ view: "settings" }` | Switch to Settings and reload settings. |
| `window-hidden` | none | Immediately reset the palette while hidden. |
| `autostart-changed` | `{ enabled, error }` | Sync Settings toggle and tray state after a tray toggle. |
| `theme-changed` | `{ theme: "light" \| "dark" }` | Apply the newly saved theme to every surface (`data-theme` on `<html>`). |

### Frontend notes

- A single `App` component owns the current view (`palette`, `answer`, or `settings`), the active theme, and session keys. Each summon/hide increments a key and remounts the active view, so no query or inline error state leaks across sessions. Unmounting the palette does not cancel background answers; those live entirely in Rust. `theme` is applied as `data-theme="light" | "dark"` on the root element and updated from `frontend_ready` or the `theme-changed` event.
- Theme tokens in `src/styles/tokens.css` cover both complete palettes (surfaces, text, borders, controls, shadows, focus rings, HUD, scrollbars, and code-safe ink slabs), so the command capsule, answer card, Settings window, and rendered History answers cannot drift into different themes.
- `PaletteView` reads `get_settings` on every summon to decide its mode. With `backgroundAnswers: false` (default) it is the full classic palette: idle HUD → thinking/Stop → streamed paper card → answer with Copy, Regenerate, X, Edit/Done/Cancel, and Ask another; the answer header always ends with the X close button, and backdrop clicks are ignored while an answer is showing. With `backgroundAnswers: true` it submits through `ask_in_background`, clears the input, and hides immediately; only a failure to start IPC (or close the window) appears as an inline error pill. In both modes it measures `.palette-stage` with `ResizeObserver` and calls `set_palette_height(height)`.
- `AnswerView` is mounted when App receives `show-answer` (from a notification click in background mode). It renders the HUD + paper answer card with saved question, full Markdown (copyable code blocks/links), Copy, click/Ctrl+E/Edit, Done/Cancel with history sync, ask-this-question-again via `ask_in_background`, Ask another, and the rightmost X close button. Clicking away does nothing (no backdrop handler; Rust is in `Answer` mode so blur is ignored); Esc cancels editing first and then hides. It also reports its height with `set_palette_height(height)`.
- History answers (and other Markdown) are fed into `react-markdown` + `remark-gfm` (no raw HTML plugin). Code blocks are transformed into a custom `CodeBlock` with a header and copy control; `img` renders only an alt placeholder so markdown can never trigger remote image loads. Links are validated client-side and opened by the Rust `open_external` command.
- Settings loads its own data independently: settings form, history (`get_history`), and token usage (`get_usage`) each have their own loading/error state. Answers contains the four-option effort radio group (Auto/Low/Medium/High) and the **Background answers** switch (off by default) with hints that change with its state; Token usage renders four summary cards plus a non-zero provider table and inline reset confirmation.
- Fonts (**Figtree**, **EB Garamond**, **JetBrains Mono**) are bundled locally from `@fontsource` packages and emitted into `dist/assets`; there are no remote font requests. EB Garamond is used for editorial titles, the HUD query, usage numbers, and error titles; Figtree for all UI/body; JetBrains Mono for key hints, labels, and code.

---

## Security

- **Minimal capabilities:** `src-tauri/capabilities/default.json` grants the `main` window only `core:default` (events + basic core access needed by `invoke`/`listen`). Clipboard, opener, autostart, tray, global shortcuts, window sizing, dragging, and process exit are **not** exposed to the webview; they are only reachable through the specific Rust commands above. Notifications are sent only from Rust via `tauri-plugin-notification`, so no JS notification permission or command is granted to the webview.
- **CSP:** The production CSP restricts scripts/styles/fonts/images/connections to self (plus `data:` for images, `'unsafe-inline'` styles because React uses inline CSS variables, and `ipc: http://ipc.localhost` for Tauri IPC). `devCsp` adds only the local Vite dev server and HMR WebSocket. `object-src`, `frame-src`, and `base-uri` are locked down.
- **No remote content:** no CDNs, no remote fonts, no iframes, no markdown raw HTML, no automatic remote images. External links open only through the opener plugin after requiring `http`/`https`, a hostname, and no embedded credentials.
- **Secrets:** API keys are read/written only in Rust via Windows Credential Manager; they are never serialized to the frontend, included in errors, or logged. Settings JSON contains no secrets.
- **Local history and usage:** completed queries and answers are stored unencrypted in `%APPDATA%\com.wiri.app\history.json`; token counters are stored in `%APPDATA%\com.wiri.app\usage.json`. Nothing is sent anywhere except the configured LLM provider. History entries can be deleted individually or cleared entirely, and usage counters can be reset, from Settings. IDs, answers, counters, and provider keys are validated in Rust, and neither file goes through a webview-to-disk path (only purpose-built commands).
- **Network:** HTTPS verification is handled by the OS trust store via native TLS (schannel on Windows); redirects are disabled so authorization headers cannot follow a redirect; request bodies are limited to validated prompts (≤12,000 characters) and connect/total timeouts are enforced.
- **Webview hardening:** `dragDropEnabled: false`; opener's automatic JS link interception is disabled; single-instance arguments only route to palette/settings actions.

---

## Testing and CI

### Automated tests

- **Frontend (Vitest, 38 tests in 5 files):**
  - `src/lib/hotkey.test.ts` — key mapping, modifier ordering, validation, display tokens, copy shortcut detection.
  - `src/lib/markdown.test.ts` — code-block extraction, language labels, URL safety, answer normalization.
  - `src/lib/errors.test.ts` — error normalization, titles, settings/retry policy, message extraction.
  - `src/lib/history.test.ts` — history search across questions and answers, timestamp formatting edge cases.
  - `src/lib/settings.test.ts` — dirty comparison (including theme, effort, and background-answers changes), provider switch defaults, key placeholder.
- **Rust unit tests (57)** live beside the code (`#[cfg(test)]`): settings merge/validation/round-trip, theme + effort + background-answers default/round-trip/legacy compatibility, history persistence/update/delete/clear round-trip + lookup/latest, 100-entry cap, invalid-input rejection, corrupt-file recovery, token usage store totals/reset/corruption/unknown-provider/non-zero-provider filtering/saturation handling, provider request bodies for effort/stream usage, non-stream + SSE usage extraction (OpenAI and Anthropic), Markdown notification previews, notification tap target resolution (history id, latest fallback, error toast ignored), API-key validation and account names, prompt/request building, endpoints, non-stream response extraction, SSE parser chunk boundaries/CRLF/UTF-8 splits, OpenAI/Anthropic delta interpretation, HTTP error mapping, shortcut parsing/validation and `global-hotkey` acceptance, request cancellation state, monitor palette geometry, external URL validation.
- **Windows CI** (`.github/workflows/build-windows.yml`) runs on `windows-latest` for pushes, PRs, tags (`v*`), and manual dispatch:
  1. `npm ci`, `npm test`, `npm run build`
  2. `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings`, `cargo test --locked`
  3. `npm run tauri build -- --bundles nsis,msi`
  4. Uploads `src-tauri/target/release/bundle/nsis/*.exe` and `.../msi/*.msi` as the `wiri-windows-installers` artifact (14-day retention) and lists them in the job summary.

### What was verified

Verified in WSL Ubuntu 24.04 (Node 24, Rust 1.101 with `x86_64-pc-windows-msvc` cross-target and `llvm-rc`):

- `npm test` — **38 passed** (5 files).
- `npm run build` — TypeScript type-check and Vite production build succeed; the dev mock chunk is not emitted in the production bundle.
- `cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check` — clean.
- `cargo check --manifest-path src-tauri/Cargo.toml --locked --tests --target x86_64-pc-windows-msvc` — passes.
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked --target x86_64-pc-windows-msvc -- -D warnings` — passes.
- v0.3 browser QA with Playwright/Chromium against the dev mock bridge: palette is a single focused idle capsule; empty submit ignored; `Shift+Enter` inserts a newline; `Enter` hides/resets the palette immediately with no inline thinking/answer state; the answer finishes in the background with a "Wiri · Answer ready" notification captured by the mock; failed requests produce "Wiri · Couldn't answer"; only successful answers appear in History; Token usage shows 4 summary cards, 3 provider rows, and matching totals; **Reset usage** requires inline confirmation and returns to the empty state; **Model effort** defaults to Auto, offers 4 options, saves High, and survives reopening Settings with dynamic `Wiri v0.3.0`; usage renders in Dark; and no console/page errors occur. Snapshots were reviewed.
- v0.3.1 browser QA with Playwright/Chromium against the dev mock bridge: clicking an answer notification reopens that exact answer card with saved question + rendered Markdown; Copy works; click-to-edit + `Ctrl+Enter` updates the card, shows **Edited/Saved**, and updates the History entry; **Ask another** returns to a fresh palette; a second notification opens its own (not stale) answer; an error toast click does nothing; Settings shows `Wiri v0.3.1`; Token usage lists only OpenAI (the only provider with non-zero stats) and no Anthropic/OpenAI-compatible rows; the answer card reopens correctly in Dark theme; **Ask this question again** hides the card and notifies for the new answer; no console/page errors. Snapshots were reviewed.
- v0.4 browser QA with Playwright/Chromium against the dev mock bridge: with **Background answers** off (default), Enter stays in the palette, shows thinking/streaming, and fills the inline answer card with header actions **Copy → Regenerate → X (rightmost)**; clicking the backdrop does not close the answer; Edit mode keeps **Copy → Done → Cancel → X**; X closes to a fresh palette; Regenerate reruns inline with no notification. Settings shows the toggle off by default with the "waits in the palette" hint, saves it on, and shows `Wiri v0.4.0`; with it on, Enter clears/hides immediately with no inline card, the answer notification opens the answer card with **Copy → Ask this question again → X**, backdrop clicks are ignored there too, and X closes; no console/page errors. Snapshots were reviewed.
- Earlier theme + history QA remains valid for shared Settings surfaces (default Light, Dark applied across Settings + palette, dirty/discard, persistence, narrow layout, history expansion/search/copy/delete/clear), and shared components were regression-tested via the v0.3, v0.3.1, and v0.4 QA.

Verified natively on Windows 11 (Rust 1.101 `stable-x86_64-pc-windows-msvc`, Visual Studio 2022 Build Tools, Node 24):

- `npm install` and `npm run build` succeed.
- `npm test` — **38 passed** (5 files).
- `cargo test --locked` — **57 passed, 0 failed**, including usage store/non-zero filtering, effort request parameters, OpenAI/Anthropic usage parsing, notification preview + tap target resolution, history lookup, settings/theme, hotkey, SSE, request state, and geometry tests.
- `npm run tauri build -- --debug --no-bundle` succeeds with `tauri-plugin-notification` and produces `src-tauri/target/debug/wiri.exe`.

**Not verified:**

- **Live LLM requests** — no live OpenAI/Anthropic/OpenAI-compatible calls were made; provider logic, effort parameters, and usage parsing are covered by unit tests and the mock bridge.
- **Interactive Windows smoke tests** — transparent WebView2 window behavior, foreground activation, blur dismissal, native toast delivery/identity + click activation, tray icon/menu clicks, global hotkey registration, Credential Manager, autostart registry entry, single-instance focus, and mixed-DPI multi-monitor placement are implemented and the native binary builds, but were not covered by automated Windows UI tests. Per the notification plugin, proper toast identity requires the installed app; development builds may show PowerShell's name/icon.
- **Release installers / GitHub Actions** — `.github/workflows/build-windows.yml` has not been executed; installers are built locally for the release handoff.

---

## Design notes

The visual direction channels the Wispr Flow language studied in [`docs/wispr-flow-research.md`](docs/wispr-flow-research.md) while keeping Wiri's own identity:

- **Theme-consistent surfaces:** one **Theme** choice drives every surface. **Light** pairs a warm paper capsule and matching warm paper answer card (`#FCFBF7`, 1.5 px ink rim on the HUD, iris send button, soft shadow); **Dark** pairs an opaque ink capsule (`#191918`, warm hairline rim, iris mark/send) with a quiet charcoal answer card (`#1F1F1E`, soft light text `#F3F2ED`). Settings follows the same shell/canvas/well tokens, and History cards reuse the answer-card surface.
- **One accent at a time:** iris/lavender marks primary actions, selected provider/theme cards, active sliders, the active effort segment, selected text, and the total-token card; deep pine grounds links, copy/save confirmations, the sidebar note, and the brand icon (softened to mint for text on Dark); apricot/coral/rose/violet appear only as punctuation (thinking rim, waveform, usage dots, mark dot, unsaved dot, error edges).
- **Two answer rhythms, one system:** the default flow stays in the palette — Wiri's gradient thinking rim and seven-bar waveform give way to the streaming paper card, ending in the answer card with **Copy**, **Regenerate**, and the rightmost **X**. Background mode keeps the palette perfectly calm (submit → hide → notification) and reopens the same answer card when the toast is clicked. Answer cards ignore outside clicks by design, so the explicit X is the single, predictable close affordance.
- **Type pairing:** EB Garamond (regular/italic) carries editorial moments (HUD query, Settings title, error title, token totals, sidebar note); Figtree is every control and answer body; JetBrains Mono is reserved for keycaps, technical labels, usage figures, and code. All are bundled local fonts, not remote.
- **Quiet motion:** 120–180 ms hover/press transitions, a 180 ms HUD entrance, a 240 ms paper-card reveal, a 1 s center-weighted waveform, and a 3.8 s thinking-rim rotation; `prefers-reduced-motion` collapses motion and freezes the waveform/rim.
- **Wiri's own mark:** the looped "whirl" stroke with a warm dot is original to Wiri and is used consistently in the HUD, answer card, History eyebrow, titlebar, and generated app icon (`src-tauri/icons/app-icon.svg` → PNG/ICO/ICNS via `npx tauri icon`). It is deliberately not a waveform or a five-bar glyph.
- **Accessibility:** visible 2 px ink focus rings on Light surfaces and iris focus rings on Dark/HUD/code; semantic buttons, labels, `role="switch"` (autostart, background answers), `role="radiogroup"` (providers, theme, verbosity, effort), expandable history rows with `aria-expanded`, scoped usage table headers, `aria-live` announcements for copy/save state, screen-reader-only helper hints, and full keyboard operation of the palette, answer card, and Settings.

`docs/references/` contains third-party screenshots collected solely for internal design study, and the research report documents their sources. They are not bundled into Wiri and are not product assets; the Wiri mark, icon, interface, and copy are original.

---

## Known limitations and next steps

- **No voice input** — Wiri is currently a typed command palette. Microphone/voice capture, push-to-talk, and hands-free modes are not implemented.
- **One-shot answers** — no follow-up input thread or multi-turn context; answers do not use earlier History entries as context. The default inline flow streams into the answer card; the optional **Background answers** mode instead closes the palette, notifies, and reopens the card when the notification is clicked. Asking the same question again creates a new entry. Only one answer request runs at a time, and in background mode submitting a newer question silently supersedes an older in-flight request.
- **Answer-card dismissal** — answer cards intentionally ignore outside clicks/window blur; close them with the rightmost **X**, `Esc`, the hotkey, or the tray toggle. In default inline mode, closing the palette while thinking/streaming cancels that request (same as the earlier behavior).
- **Notification click behaviour (background mode)** — on Windows, proper toast identity requires the installed app (development builds may show PowerShell's name/icon), and Focus Assist/system notification settings can suppress toasts. The notification plugin reports Windows toast clicks only while the toast is on screen, not after it has moved to Action Center; error notifications are informational and do not open an answer. If the entry for a clicked answer was deleted, Settings opens instead.
- **Token usage caveats** — counts depend on provider usage metadata; some OpenAI-compatible servers report none, so their requests increment **Requests** with zero token counts (the provider row still appears because its request count is non-zero). Providers with no usage at all are hidden. Prompt-cache pricing differs from raw token totals, and there are no cost estimates or budgets yet.
- **Model effort caveats** — effort parameter support varies by model and compatible server. **Auto** sends nothing and is always safe; selecting Low/Medium/High on a model that rejects the parameter produces an error notification.
- **History controls** — local plain-text JSON, capped at 100 entries, with no export/import. Editing happens in the reopened answer card (not inline in the History list); use delete/clear in History and reset in Token usage for privacy.
- **Response nuances** — reasoning/thinking content from reasoning models is ignored (only visible answer text is saved/notified). Anthropic tool-use blocks are not supported. OpenAI-compatible servers that require non-standard request fields may need an adapter.
- **Text-only prompts** — no image/file attachments or screen-context capture.
- **No syntax highlighting** in code blocks (clean monospace display, copy affordance only). No LaTeX/math rendering.
- **Windows integration** — the native binary builds and Rust tests pass on Windows 11, and the installed app is the recommended way to test toasts; interactive checks for toast delivery/identity, foreground activation, blur dismissal, tray clicks, Credential Manager, autostart, and mixed-DPI multi-monitor placement still belong in a manual Windows smoke test. Expect small focus/DPI quirks to surface there first.
- **No code signing** — installers are unsigned; SmartScreen warnings are expected until a certificate is configured. Auto-update is not wired up.
- **Hotkey coverage** — letters, digits, F1–F24, Space, Enter, Tab, navigation keys, and arrows are supported; punctuation keys are intentionally not supported because `+` is the accelerator separator.
- **Provider configuration** — custom proxy settings and Azure-style query-string endpoints are not exposed; Azure OpenAI can be used via an OpenAI-compatible gateway path that accepts Bearer auth. Default model names are examples and may need updating for your account.
- **Tray left-click while Settings is open** focuses Settings rather than hiding it; use the close button, Esc, or the hotkey to leave Settings without losing unsaved edits.
- **Suggested next steps:** handle toast activations from Action Center (custom Windows activation rather than the plugin's on-screen-only tap report); export history/usage; add cost estimates and token budgets; per-provider effort labels; optional follow-up input with limited conversation context; mic/voice input; code signing + auto-update; syntax highlighting via a lightweight local highlighter.

---

## License

Wiri's source is available under the [MIT License](LICENSE). Bundled fonts are distributed under the SIL Open Font License through their `@fontsource` packages. Third-party research material under `docs/references/` is included for internal design reference only and is not part of the application or covered by Wiri's license.
