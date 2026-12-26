# Wiri

**Ask, don't hunt.** Wiri is a fast, private, keyboard-first desktop AI assistant for Windows. Press a global shortcut, type a question into a compact command capsule, and get a clean, editable answer card in the same theme — Light or Dark — then press Esc and get back to what you were doing.

Built with **Tauri 2** (Rust backend) and **React 19 + TypeScript + Vite**. API keys stay in **Windows Credential Manager**; settings stay in a plain JSON file on your PC.

---

## What Wiri does

- **Global hotkey palette** — `Ctrl+Shift+Space` by default (configurable in Settings). Summons a compact, frameless, transparent, always-on-top HUD centered near the top of the monitor containing the cursor. It does not appear in the taskbar or Alt+Tab while in palette mode.
- **Ask anything** — `Enter` submits, `Shift+Enter` adds a new line, empty input never submits. Responses stream into an answer card below the HUD. While thinking, an inline **Stop** control cancels the request and returns to the ask palette with your question prefilled; `Esc` or clicking away cancels and hides the palette.
- **Consistent Light and Dark themes** — One **Theme** choice in **Settings → Appearance** drives the whole app: the command capsule, thinking state, answer card, and Settings window all switch together. **Light** uses warm paper with an ink rim; **Dark** uses a quiet charcoal capsule and answer card with soft light text. Defaults to Light; the choice is persisted in settings.
- **Readable answers** — Markdown with headings, lists, tables, blockquotes, inline code, safely rendered links, and fenced code blocks with per-block **Copy**. Remote images are never loaded.
- **Friendly thinking state** — While a request is in flight the HUD wears Wiri's only gradient rim; it disappears the moment the answer is complete. Short answers keep the card compact; long answers scroll inside the answer card and auto-size the window up to a safe maximum.
- **Edit in place** — Single-click the answer text (or `Ctrl+E`, or **Edit**) to edit it. `Ctrl+Enter` or **Done** saves, `Esc` or **Cancel** discards. **Copy** and `Ctrl/Cmd+C` copy the edited text. **Regenerate** re-asks the original question; **Ask another** starts fresh.
- **History in Settings** — Every completed question/answer pair is saved automatically, newest first, in **Settings → History**. Expand an entry to read its full Markdown answer, search across questions and answers, copy an answer, delete single entries, or clear everything with an inline confirmation. Saving an edit in the answer card updates its history entry; cancelled requests and errors are not saved. Up to 100 recent entries stay on this PC.
- **Copy feedback** — Copy buttons change to a pine-green **Copied** state for ~1.8 s and announce it via a live region. Selected text copies normally; `Ctrl/Cmd+C` with nothing selected copies the whole answer (or edited draft).
- **System tray** — **Ask Wiri**, **Settings…**, **Start with Windows** (check item), **Quit Wiri**. Left-click toggles/summons the palette. Closing or hiding the window never quits; only **Quit Wiri** exits. Wiri starts hidden in the tray.
- **Settings** — OpenAI, Anthropic, and OpenAI-compatible providers with native Rust implementations; secure per-provider API keys; model; custom base URL; theme (Light/Dark); optional system prompt; verbosity; temperature; searchable history with copy/delete/clear; shortcut recorder; launch-at-login toggle. Changes to non-secret settings persist to JSON atomically.
- **Resilient requests** — Human-readable errors for missing keys, rejected keys, rate limits, timeouts, network failures, bad base URLs/models, and malformed responses, with **Try again**, **Open settings**, or **Edit question** actions as appropriate.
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

- `src-tauri/target/release/bundle/nsis/Wiri_0.2.0_x64-setup.exe` — per-user NSIS installer, no admin prompt.
- `src-tauri/target/release/bundle/msi/Wiri_0.2.0_x64_en-US.msi` — WiX MSI installer.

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
| Global hotkey (default `Ctrl+Shift+Space`) | Hidden → summons the palette. Palette in front → hides it. Settings in front → focuses Settings (protects unsaved edits). |
| Tray left-click | Palette hidden → summons it. Palette in front → hides it (including the focus-loss caused by the click itself). Settings in front → focuses Settings. |
| Tray → **Ask Wiri** | Always summons the palette, including from Settings. |
| Tray → **Settings…** | Opens Settings, or focuses it if already open. |
| Tray → **Start with Windows** | Toggles launch-at-login immediately and syncs the Settings toggle. |
| Tray → **Quit Wiri** | Cancels any in-flight request and exits. Only way to quit besides ending the process. |
| `Esc` in palette | If editing: cancels the edit and keeps the palette open. Otherwise: hides the palette and cancels any in-flight request immediately. |
| `Esc` in Settings | Hides Settings (while recording a shortcut, `Esc` only cancels recording). |
| Click outside / focus loss (palette only) | Hides the palette and cancels any in-flight request. Settings never hide on blur. |
| Close button / `Alt+F4` | Hides the window; the process keeps running in the tray. |
| Back to Wiri (Settings) | Switches the window back into a fresh, focused palette. |

- The palette takes focus intentionally so you can type immediately. On Windows, Wiri uses `ShowWindow`/`BringWindowToTop`/`SetForegroundWindow` plus a brief Alt-tap foreground-lock workaround so it reliably comes to the front from a global hotkey.
- Window **focus loss** is how click-outside dismissal works: Tauri's `WindowEvent::Focused(false)` triggers `hide_window` only when the state is `Palette`, outside a 280 ms activation grace period. Settings mode is exempt.
- Hiding **hides, never destroys**, the single WebView. Re-summoning is instant; the frontend remounts the palette view so state (query, streaming answer, edits, errors, timers) is fully reset, and the hidden event resets it immediately so stale answers cannot flash.
- **Palette geometry:** 720 logical px window width with a 680 px HUD/card, anchored top-center of the cursor's monitor (7% from the top, minimum 22 px). Resizing follows the same stored monitor anchor, so moving the mouse to another display mid-answer does not teleport the card. Multi-monitor DPI scaling is handled with physical pixels.
- **Settings geometry:** switches the same window to 1000×760 logical px (minimum 760×600), centered on the active monitor, resizable, always-on-top disabled, and shown in the taskbar. Custom frameless titlebar provides dragging and close. Palette mode restores always-on-top, hides from the taskbar, clears the minimum size, and disables resizing.
- On Windows the transparent window uses `noRedirectionBitmap: true` plus an opaque dark/cream CSS surface and transparent margins so no white flash appears.
- If another application already owns the saved shortcut, Wiri still starts in the tray and shows a warning in Settings; saving a different shortcut re-registers it and rolls back to the old one if registration fails.

### Keyboard shortcuts

| Context | Shortcut | Action |
| --- | --- | --- |
| Ask palette | `Enter` | Submit the question (ignored when empty or while an IME is composing). |
| Ask palette | `Shift+Enter` | Insert a new line; the HUD grows up to ~128 px and then scrolls. |
| Thinking | **Stop** | Cancel the request and return to the ask palette with the question prefilled. |
| Any palette state | `Esc` | In edit mode: discard the edit and stay open. Otherwise: hide the palette and cancel any in-flight request. |
| Any palette state | `Ctrl+,` | Open Settings (cancels any active request). |
| Answer | `Ctrl/Cmd+C` | Copy the whole answer when nothing is selected; selected text copies normally. |
| Answer | `Ctrl/Cmd+Enter` | Copy the whole answer. |
| Answer | `Ctrl/Cmd+E` or click answer text or **Edit** | Enter edit mode. `Ctrl+E`/Edit selects all text; clicking places the caret at the end. |
| Editing | `Ctrl/Cmd+Enter` or **Done** | Save the edit (re-renders Markdown; shows **Edited** and a brief **Saved** chip). |
| Editing | `Esc` or **Cancel** | Discard the edit and return to the last saved answer. |
| Editing | `Ctrl/Cmd+C` | With a selection: native copy. With no selection: copy the entire current draft and show **Copied**. |
| Code block | **Copy** button | Copy that block's source; shows **Copied** for ~1.7 s. Never triggers edit mode. |
| Links in answers | Click | Open in the default browser through the opener plugin after `http(s)` validation. Never triggers edit mode. |
| Settings | `Esc` | Hide Settings unless the shortcut recorder is capturing keys. |

Clicking inside links or buttons inside an answer never enters edit mode, and a click that completes a text selection is ignored so you can select/copy passages normally.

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

- **Theme** — choose **Light** (warm paper surfaces with ink text) or **Dark** (quiet charcoal surfaces with soft light text). The command capsule, thinking state, answer card, and Settings window always use the same theme. Light is the default, and older settings files without `theme` also default to Light. Choosing a theme marks Settings as having unsaved changes; press **Save changes** to apply and persist it.

### Answers

- **System prompt** — optional, up to 8,000 characters; **Use default** restores Wiri's default prompt. Blank is allowed.
- **Answer verbosity** — `Concise`, `Balanced`, or `Detailed`. Wiri appends a short formatting instruction to the system prompt; Anthropic's `max_tokens` is 2,048 (4,096 for Detailed).
- **Temperature** — slider from `0.00` (Precise) to `1.00` (Creative), step `0.05`, default `0.40` (kept within the range accepted by all three providers).

### Shortcut & startup

- **Global shortcut** — click the field, hold at least one modifier (`Ctrl`, `Alt`, `Shift`, or `Super`/`Win`) and press a key. Supported keys: `A–Z`, `0–9`, `F1–F24`, `Space`, `Enter`, `Tab`, `Backspace`, `Delete`, `Insert`, `Home`, `End`, `PageUp`, `PageDown`, and arrow keys. `Esc` cancels recording; plain `Tab` leaves the field. The backend normalizes modifiers into `Ctrl+Alt+Shift+Super+Key` order and rejects combos Windows reserves (`Win+L/D/E/I/R/S/X/Tab/Space`, `Alt+Tab/F4`, `Ctrl+Esc/Delete`). Saving registers the new shortcut first and rolls back on failure.
- **Start with Windows** — enabled through `tauri-plugin-autostart` (per-user Run registration). Toggling here applies on **Save changes**; toggling from the tray applies immediately. Both stay in sync. Wiri starts hidden in the tray either way.

### History

- Completed answers are recorded automatically in `%APPDATA%\com.wiri.app\history.json` together with the exact question, full Markdown answer, and creation timestamp. Cancelled requests, failed requests, and `Stop` are never saved.
- **Settings → History** lists entries newest first. Click an entry to expand its rendered answer, use the search box to match text in either the question or the answer, copy an answer with one click, delete a single entry, or choose **Clear all** and confirm inline. Expanded answers reuse the same safe Markdown rendering and copyable code blocks as the palette.
- Editing an answer in the palette (Done / `Ctrl+Enter`) updates the matching history entry and marks it **Edited** with the updated time. **Regenerate** and asking the same question again create separate entries.
- Up to 100 recent entries are kept; older entries drop off the end of the list. The file is written via temp file + rename. History is plain local JSON like settings (never synced), so clear it from Settings if a question or answer is sensitive. Corrupt or missing history starts empty and recovers on the next completed answer; a history write failure is logged and never discards an answer.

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
  "temperature": 0.4,
  "theme": "light",
  "hotkey": "Ctrl+Shift+Space",
  "launchAtLogin": false
}
```

The file is written via a temp file + rename. Missing fields fall back to defaults, unknown fields are ignored, and a missing/corrupt/unreadable file falls back to defaults instead of blocking startup. `theme` accepts `"light"` or `"dark"`. `baseUrl` is only used by the OpenAI-compatible provider (it is kept populated for convenience when switching providers).

---

## Architecture

```
wiri/
├── index.html                      # Transparent pre-paint root, data-URL favicon, no remote assets
├── package.json / vite.config.ts / vitest.config.ts / tsconfig.json
├── src/
│   ├── main.tsx                    # Bundled fonts, CSS, dev-only mock bridge bootstrap
│   ├── App.tsx                     # View + theme orchestration, palette ↔ settings, session remounts
│   ├── components/
│   │   ├── PaletteView.tsx         # HUD state machine, streaming, edit/copy, history sync, shortcuts, auto-height
│   │   ├── SettingsView.tsx        # Provider/key/appearance/answers/history/shortcut/startup UI + save bar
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
│       ├── main.rs / lib.rs        # Tauri builder, plugins, setup, window events
│       ├── commands.rs             # All IPC commands, settings save orchestration & rollback
│       ├── settings.rs             # Settings model (including Theme), validation, merge/load/atomic save
│       ├── history.rs              # HistoryEntry model, capped local history store, atomic save, tests
│       ├── secrets.rs              # Windows Credential Manager (keyring) + dev env fallback
│       ├── llm.rs                  # Provider requests, SSE parser, streaming, errors, tests
│       ├── hotkey.rs               # Shortcut parsing/validation, register/swap/rollback, tests
│       ├── tray.rs                 # Tray icon, menu items, autostart check item
│       ├── windows.rs              # Summon/hide/settings geometry, focus workaround, blur logic
│       └── state.rs                # AppState, active request cancellation, monitor anchor
├── docs/
│   ├── wispr-flow-research.md      # Internal visual-language research (not product copy)
│   ├── references/                 # Internal third-party research images (not shipped)
│   └── screenshots/                # Previews of Wiri's own UI from the mock bridge
└── .github/workflows/build-windows.yml
```

### Backend modules

- **`lib.rs`** registers, in order: single-instance, global-shortcut (handler toggles the palette on press), autostart (`--hidden` argument), opener (with injected JS link handling disabled), and clipboard manager. Setup loads settings, builds one `reqwest::Client`, manages `AppState`, registers the hotkey, refreshes autostart if enabled, creates the tray, and handles `--show`/`--settings`. `on_window_event` maps `CloseRequested` → hide (unless quitting) and `Focused(false)` → palette blur logic.
- **`commands.rs`** exposes only purpose-built commands to the webview:
  `get_settings`, `save_settings`, `set_api_key`, `clear_api_key`, `get_history`, `update_history_answer`, `delete_history_entry`, `clear_history`, `frontend_ready`, `ask`, `cancel_request`, `hide_window`, `open_settings`, `close_settings`, `set_palette_height`, `copy_text`, `open_external`, `start_dragging`.
  `save_settings` validates/normalizes, swaps the global hotkey, applies launch-at-login, persists JSON, emits `theme-changed` when the theme changed, and rolls back prior external changes if any later step fails. `frontend_ready` returns both the starting view and the saved theme so the UI paints in the right palette before it is shown. `SettingsInfo` also carries the app version from `Cargo.toml` for the Settings footer.
- **`history.rs`** owns the newest-first, capped (100-entry) `HistoryStore` persisted to `%APPDATA%\com.wiri.app\history.json`. It validates IDs/answers, rejects empty or oversized entries, drops malformed entries when loading, recovers from missing/corrupt files, and uses the same temp-file + rename write pattern as settings. `get_history`, `update_history_answer`, `delete_history_entry`, and `clear_history` expose it to Settings; `record` is called from `llm::ask` for every non-cancelled completion using the request ID as the entry ID.
- **`llm.rs`** builds provider-specific requests (system prompt + verbosity directive), sends with `reqwest` (`native-tls`/schannel on Windows; 15 s connect timeout, 180 s total timeout, redirects disabled, Wiri user agent), handles provider errors, and streams SSE. An incremental `SseParser` handles arbitrary chunk splits, CRLF, comments, multi-line `data:` fields, and UTF-8 split across chunks. OpenAI-compatible servers that ignore `stream: true` and return plain JSON are detected and parsed. Anthropic `thinking_delta` blocks are ignored. Each new ask cancels a previous active request; `cancel_request` cancels by request ID through a `tokio_util::sync::CancellationToken`. Chunks are emitted as `ask-chunk` events (`{ requestId, delta }`); the command resolves with `{ requestId, text, cancelled }` or a structured error `{ code, message, retryable }`. Successful non-cancelled answers are recorded in `HistoryStore` before the command resolves; a history write failure is logged without discarding the answer.
- **`secrets.rs`** uses `keyring` 4.2 (`windows-native-keyring-store` via default `v1` feature) only for Windows targets. API key validation rejects whitespace/control/non-ASCII characters and oversized keys without echoing the value.
- **`windows.rs`** handles monitor selection by cursor, physical-pixel frames, palette resize anchor, settings centering, focus loss/blur, tray/hotkey toggles, Windows foreground workaround, and the tray click/blur double-toggle guard.
- **`state.rs`** holds settings, view mode, active request token, monitor anchor, hotkey error, focus grace timestamp, blur-hide marker, quitting flag, and the shared HTTP client.

### Events (Rust → frontend)

| Event | Payload | Meaning |
| --- | --- | --- |
| `ask-chunk` | `{ requestId, delta }` | Streamed text delta. |
| `palette-summon` | none | Show/reset the palette to idle; remounts the view. |
| `view-changed` | `{ view: "settings" }` | Switch to Settings and reload settings. |
| `window-hidden` | none | Immediately reset the palette while hidden. |
| `autostart-changed` | `{ enabled, error }` | Sync Settings toggle and tray state after a tray toggle. |
| `theme-changed` | `{ theme: "light" \| "dark" }` | Apply the newly saved theme to every surface (`data-theme` on `<html>`). |

### Frontend notes

- A single `App` component owns the current view, the active theme, and session keys. Each summon/hide increments a `key`, remounting `PaletteView` so no query/answer/edit state leaks across sessions. On unmount, active requests are cancelled (in addition to Rust-side cancellation on hide). `theme` is applied as `data-theme="light" | "dark"` on the root element and updated from `frontend_ready` or the `theme-changed` event.
- Theme tokens in `src/styles/tokens.css` cover both complete palettes (surfaces, text, borders, controls, shadows, focus rings, HUD, scrollbars, and code-safe ink slabs), so the command capsule, answer card, and Settings window cannot drift into different themes.
- The palette measures its outer `.palette-stage` with `ResizeObserver` and calls `set_palette_height(height)` (throttled to animation frames and deduplicated). Rust converts logical height to physical pixels for the stored monitor anchor.
- Streamed markdown is fed directly into `react-markdown` + `remark-gfm` (no raw HTML plugin). Code blocks are transformed into a custom `CodeBlock` with a header and copy control; `img` renders only an alt placeholder so markdown can never trigger remote image loads. Links are validated client-side and opened by the Rust `open_external` command.
- The answer editor is an in-place `<textarea>` with the same typography as the rendered body inside the answer card (no boxy frame); while editing, the card uses a stronger ink border (light text in Dark) and a 3 px iris-soft ring.
- Fonts (**Figtree**, **EB Garamond**, **JetBrains Mono**) are bundled locally from `@fontsource` packages and emitted into `dist/assets`; there are no remote font requests. EB Garamond is used for editorial titles, the HUD query, error titles, and pull quotes; Figtree for all UI/body; JetBrains Mono for key hints, labels, and code.

---

## Security

- **Minimal capabilities:** `src-tauri/capabilities/default.json` grants the `main` window only `core:default` (events + basic core access needed by `invoke`/`listen`). Clipboard, opener, autostart, tray, global shortcuts, window sizing, dragging, and process exit are **not** exposed to the webview; they are only reachable through the specific Rust commands above.
- **CSP:** The production CSP restricts scripts/styles/fonts/images/connections to self (plus `data:` for images, `'unsafe-inline'` styles because React uses inline CSS variables, and `ipc: http://ipc.localhost` for Tauri IPC). `devCsp` adds only the local Vite dev server and HMR WebSocket. `object-src`, `frame-src`, and `base-uri` are locked down.
- **No remote content:** no CDNs, no remote fonts, no iframes, no markdown raw HTML, no automatic remote images. External links open only through the opener plugin after requiring `http`/`https`, a hostname, and no embedded credentials.
- **Secrets:** API keys are read/written only in Rust via Windows Credential Manager; they are never serialized to the frontend, included in errors, or logged. Settings JSON contains no secrets.
- **Local history:** completed queries and answers are stored unencrypted in `%APPDATA%\com.wiri.app\history.json` so they can be shown in Settings. Nothing is sent anywhere except the configured LLM provider. Entries can be deleted individually or cleared entirely from **Settings → History**; history IDs and answer sizes are validated in Rust, and history data never goes through a webview-to-disk path (only purpose-built commands).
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
  - `src/lib/settings.test.ts` — dirty comparison (including theme changes), provider switch defaults, key placeholder.
- **Rust unit tests** live beside the code (`#[cfg(test)]`): settings merge/validation/round-trip, theme default/round-trip/legacy compatibility, history persistence/update/delete/clear round-trip, 100-entry cap, invalid-input rejection, corrupt-file recovery, API-key validation and account names, prompt/request building, endpoints, non-stream response extraction, SSE parser chunk boundaries/CRLF/UTF-8 splits, OpenAI/Anthropic delta interpretation, HTTP error mapping, shortcut parsing/validation and `global-hotkey` acceptance, request cancellation state, monitor palette geometry, external URL validation.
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
- Browser preview QA with Playwright/Chromium against the dev mock bridge: empty-submit guard, focus, thinking/stop/prefilled idle, streaming, answer/HUD docking, answer copy + **Copied**, code copy, external link without edit hijack, `Ctrl+E`, selection, edit/save (Edited + Saved), `Ctrl+Enter`, copy-edited, click-to-edit, Esc-cancel edit then Esc-hide/reset, `Ctrl+C`/`Ctrl+Enter` copy, regenerate, retryable and missing-key errors, settings routing, provider switching, base URL validation, API key save/remove/reveal, hotkey capture/warnings/Esc-cancel/conflict, reset/save/discard/autostart, nav scrolling, persistence across reopen, and narrow resize with no horizontal overflow.
- Theme QA in the same browser harness: default Light, theme dirty/discard behavior, saving Dark recolors Settings + ask HUD + answer card together, Dark survives Settings/palette reopen, switching back to Light restores matching light surfaces, narrow Settings with Appearance open has no overflow, and no console/page errors. Visual snapshots of both themes were reviewed.
- History QA in the same browser harness: Settings starts with an empty History state and dynamic version, completed answers are recorded, cancelled and failed requests are skipped, edits update their entry and show **Edited**, entries expand to rendered Markdown, copy copies the saved source, search matches questions and answers, single delete works, **Clear all** requires inline confirmation, and History renders correctly in Dark. Snapshots were reviewed.

Verified natively on Windows 11 (Rust 1.101 `stable-x86_64-pc-windows-msvc`, Visual Studio 2022 Build Tools, Node 24):

- `npm install` and `npm run build` succeed.
- `npm test` — **38 passed** (5 files).
- `cargo test --locked` — **45 passed, 0 failed**, including history persistence/cap/corruption tests, Windows Credential Manager-adjacent account naming, settings/theme tests, hotkey parsing, SSE parsing, request state, and geometry tests.
- `npm run tauri build -- --debug --no-bundle` succeeds and produces `src-tauri/target/debug/wiri.exe`.

**Not verified:**

- **Live LLM requests** — no live OpenAI/Anthropic/OpenAI-compatible calls were made; provider logic is covered by unit tests and the mock bridge.
- **Interactive Windows smoke tests** — transparent WebView2 window behavior, foreground activation, blur dismissal, tray icon/menu clicks, global hotkey registration, Credential Manager, autostart registry entry, single-instance focus, and mixed-DPI multi-monitor placement are implemented and the native binary builds, but were not covered by automated Windows UI tests.
- **Release installers / GitHub Actions** — the NSIS/MSI bundle and `.github/workflows/build-windows.yml` have not been executed yet.

---

## Design notes

The visual direction channels the Wispr Flow language studied in [`docs/wispr-flow-research.md`](docs/wispr-flow-research.md) while keeping Wiri's own identity:

- **Theme-consistent surfaces:** one **Theme** choice drives every surface. **Light** pairs a warm paper capsule (`#FCFBF7`, ink rim, iris send button) with a matching warm paper answer card (`#FCFBF7`, hairline border); **Dark** pairs an opaque ink capsule (`#191918`, warm hairline rim, iris mark/send) with a quiet charcoal answer card (`#1F1F1E`, soft light text `#F3F2ED`). Settings follows the same shell/canvas/well tokens. A dark ask box never opens onto a light answer card.
- **One accent at a time:** iris/lavender marks primary actions, selected provider tiles, active sliders, and text selection; deep pine grounds trust/links, the saving/“copied” confirmation, sidebar note, and brand icon (softened to mint for text on Dark); apricot/coral/rose appear only as punctuation (state dot, waveform, recording dot, unsaved dot, error edge).
- **Gradient rim only while thinking:** the HUD's conic iris → rose → apricot → coral → violet rim is Wiri's signature decorative gradient and is applied only to the working HUD in both themes. It is absent when Wiri is idle; the lavender temperature fill is the only other linear fill and exists purely to show slider progress.
- **Type pairing:** EB Garamond (regular/italic) carries editorial moments (HUD query, Settings title, error title, sidebar note); Figtree is every control and answer body; JetBrains Mono is reserved for keycaps, technical labels, and code. All are bundled local fonts, not remote.
- **Quiet motion:** 120–180 ms hover/press transitions, 180 ms HUD entrance, 240 ms answer card reveal, a 1 s center-weighted seven-bar waveform, and a 3.8 s rim rotation. `prefers-reduced-motion` reduces motion to near-instant and freezes the waveform/rim animation while leaving the static gradient visible.
- **Wiri's own mark:** the looped "whirl" stroke with a warm dot is original to Wiri and is used consistently in the HUD, answer card, titlebar, and generated app icon (`src-tauri/icons/app-icon.svg` → PNG/ICO/ICNS via `npx tauri icon`). It is deliberately not a waveform or a five-bar glyph.
- **Accessibility:** visible 2 px ink focus rings on Light surfaces and iris focus rings on Dark/HUD/code; semantic buttons, labels, `role="switch"`, `role="radiogroup"`, `aria-live` announcements for copy/save state, screen-reader-only helper hints, and full keyboard operation of every overlay control.

`docs/references/` contains third-party screenshots collected solely for internal design study, and the research report documents their sources. They are not bundled into Wiri and are not product assets; the Wiri mark, icon, interface, and copy are original.

---

## Known limitations and next steps

- **No voice input** — Wiri is currently a typed command palette. Microphone/voice capture, push-to-talk, and hands-free modes are not implemented.
- **One-shot answers** — no follow-up input thread or multi-turn context. **History** in Settings keeps completed query/answer pairs and lets you search, copy, delete, or clear them, but answers do not use earlier entries as context. **Regenerate** re-asks the original question; **Ask another** starts over.
- **Streaming nuances** — reasoning/thinking content from reasoning models is ignored (only visible answer text streams). Anthropic tool-use blocks are not supported. OpenAI-compatible servers that require non-standard request fields may need an adapter.
- **Text-only prompts** — no image/file attachments or screen-context capture.
- **No syntax highlighting** in code blocks (clean monospace display, copy affordance only). No LaTeX/math rendering.
- **Windows integration not yet runtime-verified** (see the verification notes above); expect small focus/DPI quirks to be the first things to validate on real Windows 10/11 hardware, especially multi-monitor mixed-DPI setups and focus-stealing apps.
- **No code signing** — installers are unsigned; SmartScreen warnings are expected until a certificate is configured. Auto-update is not wired up.
- **Hotkey coverage** — letters, digits, F1–F24, Space, Enter, Tab, navigation keys, and arrows are supported; punctuation keys are intentionally not supported because `+` is the accelerator separator.
- **Esc layering** — while editing, the first `Esc` cancels the edit and a second `Esc` closes the palette; the global hotkey or clicking outside always hides immediately. Other apps may behave differently; this is documented above.
- **Provider configuration** — custom proxy settings and Azure-style query-string endpoints are not exposed; Azure OpenAI can be used via an OpenAI-compatible gateway path that accepts Bearer auth. Default model names are examples and may need updating for your account.
- **Tray left-click while Settings is open** focuses Settings rather than hiding it; use the close button, Esc, or the hotkey to leave Settings without losing unsaved edits.
- **Suggested next steps:** run the Windows CI workflow and do a manual Windows smoke test (hotkey, blur, tray, Credential Manager, autostart, multi-monitor); add an end-to-end Windows test or scripted WebDriver check; optional follow-up input with limited conversation context; mic/voice input; code signing + auto-update; syntax highlighting via a lightweight highlighter with local-only CSS.

---

## License

Wiri's source is available under the [MIT License](LICENSE). Bundled fonts are distributed under the SIL Open Font License through their `@fontsource` packages. Third-party research material under `docs/references/` is included for internal design reference only and is not part of the application or covered by Wiri's license.
