/**
 * Browser-only demo bridge.
 *
 * Loaded lazily by `main.tsx` when Vite is running in dev mode outside Tauri, so the complete
 * UI (palette, streaming, editing, settings) can be previewed and tested with a normal browser
 * or Playwright. It is never activated inside the Tauri WebView.
 */
import { setMockBridge, type Bridge } from "./bridge";
import {
  EVENT_ASK_ACTIVITY,
  EVENT_ASK_CHUNK,
  EVENT_ASK_ENGINE,
  EVENT_AUTOSTART_CHANGED,
  EVENT_PALETTE_SUMMON,
  EVENT_SHOW_ANSWER,
  EVENT_THEME_CHANGED,
  EVENT_VIEW_CHANGED,
  EVENT_WINDOW_HIDDEN,
  DEFAULT_SYSTEM_PROMPT,
  MAX_HISTORY_ENTRIES,
  type AskActivity,
  type AskChunk,
  type AskEngine,
  type AskError,
  type AskResult,
  type AutostartChanged,
  type HistoryEntry,
  type Provider,
  type Settings,
  type SettingsInfo,
  type ThemeChangedPayload,
  type TokenUsageSummary,
  type UsageProvider,
  type ViewMode,
} from "./types";

type Handler = (payload: unknown) => void;

const listeners = new Map<string, Set<Handler>>();

function emit(event: string, payload: unknown): void {
  const handlers = listeners.get(event);
  if (!handlers) return;
  for (const handler of Array.from(handlers)) handler(payload);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

let view: ViewMode = "palette";
let settings: Settings = {
  provider: "openai",
  model: "gpt-4.1-mini",
  baseUrl: "http://localhost:11434/v1",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  verbosity: "balanced",
  effort: "auto",
  backgroundAnswers: false,
  useOpencode: true,
  opencodeModel: "",
  temperature: 0.4,
  theme: "light",
  hotkey: "Ctrl+Shift+Space",
  copyShortcut: "Ctrl+C",
  editShortcut: "Ctrl+E",
  saveShortcut: "Ctrl+Enter",
  settingsShortcut: "Ctrl+,",
  newlineShortcut: "Shift+Enter",
  launchAtLogin: false,
};

const opencodeInfo = {
  available: true,
  path: "C:\\Users\\you\\.opencode\\bin\\opencode.exe",
};

const keys: Record<Provider, boolean> = {
  openai: true,
  anthropic: false,
  openai_compatible: true,
};

let history: HistoryEntry[] = [];
let activeAsk: { id: string; cancelled: boolean } | null = null;

interface MockUsage {
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

function emptyUsage(): Record<UsageProvider, MockUsage> {
  return {
    openai: { requests: 0, inputTokens: 0, outputTokens: 0 },
    anthropic: { requests: 0, inputTokens: 0, outputTokens: 0 },
    openai_compatible: { requests: 0, inputTokens: 0, outputTokens: 0 },
    opencode: { requests: 0, inputTokens: 0, outputTokens: 0 },
  };
}

let usageCounters = emptyUsage();
let usageLastUpdatedAt: number | null = null;

function usageSummary(): TokenUsageSummary {
  const providers = (Object.keys(usageCounters) as UsageProvider[])
    .map((provider) => {
      const row = usageCounters[provider];
      return {
        provider,
        requests: row.requests,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        totalTokens: row.inputTokens + row.outputTokens,
      };
    })
    .filter((row) => row.requests > 0 || row.inputTokens > 0 || row.outputTokens > 0);
  const inputTokens = providers.reduce((sum, row) => sum + row.inputTokens, 0);
  const outputTokens = providers.reduce((sum, row) => sum + row.outputTokens, 0);
  return {
    requests: providers.reduce((sum, row) => sum + row.requests, 0),
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    providers,
    lastUpdatedAt: usageLastUpdatedAt,
  };
}

function recordMockUsage(provider: UsageProvider, prompt: string, answer: string): void {
  const row = usageCounters[provider];
  row.requests += 1;
  row.inputTokens += Math.max(1, Math.ceil(prompt.length / 4)) + 12;
  row.outputTokens += Math.max(1, Math.ceil(answer.length / 4));
  usageLastUpdatedAt = Date.now();
}

function info(): SettingsInfo {
  return {
    settings: { ...settings },
    keysConfigured: { ...keys },
    opencode: { ...opencodeInfo },
    keyringAvailable: true,
    hotkeyError: null,
    version: "0.9.0",
  };
}

function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-.!>|])/g, "\\$1");
}

function buildMockAnswer(prompt: string): string {
  const compact = prompt.replace(/\s+/g, " ").trim();
  const topic = compact.length > 72 ? `${compact.slice(0, 69)}…` : compact || "your question";

  if (/\b(https|ssl|tls|encrypt\w*|padlock)\b/i.test(compact)) {
    return [
      "HTTPS keeps your data safe with two layers of protection: **encryption** and **identity**.",
      "",
      "### What happens when you visit a site",
      "",
      "1. **The handshake.** Your browser asks the server for its TLS certificate. A trusted authority has signed it, so the browser can confirm it's really `example.com`.",
      "2. **Key exchange.** Both sides agree on a temporary session key using public-key cryptography. That key exists only for this visit.",
      "3. **Encrypted traffic.** Every request and response is locked with that session key, so anyone in between only sees ciphertext.",
      "",
      "```text",
      "Browser  ── encrypted request  ──▶  Server",
      "         ◀── encrypted response ──",
      "```",
      "",
      "- **Confidentiality** — passwords, messages, and page content can't be read on the network.",
      "- **Integrity** — tampering with a packet breaks the encryption, so it gets rejected.",
      "- **Authenticity** — the certificate proves you're talking to the site named in the address bar.",
      "",
      "> Look for the padlock and, more importantly, the exact domain name before you type anything sensitive.",
      "",
      "It isn't a force field around your device — malware or a hacked server can still expose data — but on an open Wi-Fi network, HTTPS is what makes snooping impractical. [Learn more](https://www.cloudflare.com/learning/ssl/what-is-https/)",
    ].join("\n");
  }

  return [
    `Here's a clear way to think about **${escapeMarkdown(topic)}**.`,
    "",
    "### The short version",
    "",
    "Start with the outcome you want, then work backwards. Most questions get easier once the **first useful step** is obvious.",
    "",
    "1. **Name the goal.** Write down what \"done\" looks like in one sentence.",
    "2. **Find the constraint.** Time, context, and reliability usually matter more than cleverness.",
    "3. **Take the smallest useful step.** You can refine a real result faster than a perfect plan.",
    "",
    "### A small example",
    "",
    "```ts",
    "// A tiny helper you can adapt",
    "function summarize(input: string, maxWords = 24): string {",
    "  const words = input.trim().split(/\\s+/);",
    "  const clipped = words.slice(0, maxWords).join(\" \");",
    "  return words.length > maxWords ? clipped + \"…\" : clipped;",
    "}",
    "```",
    "",
    "- Use `inline code` for names, commands, and values.",
    "- Keep the first sentence direct — people skim before they read.",
    "- Prefer a concrete example over an abstract description when you're explaining something new.",
    "",
    "> A good answer removes work from the person reading it.",
    "",
    "If you'd like, tell me more about your specific situation and I can tailor this. [Learn more](https://example.com)",
  ].join("\n");
}

async function mockAsk(
  prompt: string,
  requestId: string,
  parentId: string | null = null,
): Promise<AskResult> {
  if (activeAsk) activeAsk.cancelled = true;
  const state = { id: requestId, cancelled: false };
  const useOpencode = settings.useOpencode && opencodeInfo.available;
  const provider: UsageProvider = useOpencode ? "opencode" : settings.provider;
  const model = useOpencode
    ? settings.opencodeModel.trim() || "opencode/deepseek-v4.1-flash-free"
    : settings.model.trim();
  (
    window as unknown as { __wiriLastAskEngine?: string }
  ).__wiriLastAskEngine = useOpencode ? "opencode" : "api";
  activeAsk = state;
  if (useOpencode) {
    emit(EVENT_ASK_ENGINE, { requestId, engine: "opencode" } satisfies AskEngine);
  }

  // Simulate a short "thinking" phase with a couple of tool-activity entries.
  for (let waited = 0; waited < 1200; waited += 50) {
    if (state.cancelled) {
      return { requestId, text: "", cancelled: true, model: null };
    }
    if (useOpencode && waited === 250) {
      emit(EVENT_ASK_ACTIVITY, {
        requestId,
        id: "mock-websearch",
        tool: "websearch",
        label: "Searching the web",
        detail: "pour-over coffee grind size and water ratio",
        status: "completed",
        durationMs: 1340,
        error: null,
      } satisfies AskActivity);
    }
    if (useOpencode && waited === 700) {
      emit(EVENT_ASK_ACTIVITY, {
        requestId,
        id: "mock-execute",
        tool: "execute",
        label: "Running code",
        detail: "const r = await fetch(\"https://example.com\"); …",
        status: "completed",
        durationMs: 420,
        error: null,
      } satisfies AskActivity);
    }
    await sleep(50);
  }

  const lowered = prompt.toLowerCase();
  if (lowered.includes("nokey")) {
    activeAsk = null;
    const error: AskError = {
      code: "missing_key",
      message: "No API key is saved for OpenAI. Open Settings to add one.",
      retryable: false,
    };
    throw error;
  }
  if (lowered.includes("fail")) {
    activeAsk = null;
    const error: AskError = {
      code: "rate_limit",
      message:
        "OpenAI is rate-limiting requests right now (HTTP 429). Wait a moment and try again.",
      retryable: true,
    };
    throw error;
  }

  const full = buildMockAnswer(prompt);
  let index = 0;
  while (index < full.length) {
    if (state.cancelled) {
      if (activeAsk === state) activeAsk = null;
      return { requestId, text: full.slice(0, index), cancelled: true, model: null };
    }
    const step = 5 + Math.floor(Math.random() * 9);
    const delta = full.slice(index, index + step);
    index += step;
    emit(EVENT_ASK_CHUNK, { requestId, delta } satisfies AskChunk);
    await sleep(22);
  }
  if (state.cancelled) {
    if (activeAsk === state) activeAsk = null;
    return { requestId, text: full, cancelled: true, model: null };
  }
  if (activeAsk === state) activeAsk = null;
  const validParent =
    parentId && history.some((entry) => entry.id === parentId) ? parentId : null;
  history = [
    {
      id: requestId,
      parentId: validParent,
      query: prompt.trim(),
      answer: full,
      model,
      createdAt: Date.now(),
      updatedAt: null,
    },
    ...history.filter((entry) => entry.id !== requestId),
  ].slice(0, MAX_HISTORY_ENTRIES);
  recordMockUsage(provider, prompt, full);
  return { requestId, text: full, cancelled: false, model };
}

function mockCopy(text: string): void {
  const target = window as unknown as { __wiriLastCopied?: string };
  target.__wiriLastCopied = text;
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  } catch {
    // Clipboard access is best-effort in browser previews.
  }
}

const mock: Bridge = {
  async invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    const respond = <R>(value: R): Promise<T> => Promise.resolve(value as unknown as T);
    switch (command) {
      case "frontend_ready":
        return respond({ view, theme: settings.theme });
      case "get_settings":
        return respond(info());
      case "save_settings": {
        const incoming = args.settings as Settings;
        if (!incoming.model.trim()) throw "Model name can't be empty.";
        if (
          incoming.provider === "openai_compatible" &&
          !/^https?:\/\//i.test(incoming.baseUrl.trim())
        ) {
          throw "Base URL must start with https:// or http://.";
        }
        if (
          incoming.opencodeModel.trim() &&
          !/^[A-Za-z0-9._/#~:@+-]+$/.test(incoming.opencodeModel.trim())
        ) {
          throw "OpenCode model contains invalid characters.";
        }
        if (incoming.hotkey === "Ctrl+Alt+X") {
          throw "Couldn't register Ctrl+Alt+X. It may already be in use by Windows or another app. Your previous shortcut (Ctrl+Shift+Space) is still active.";
        }
        const autostartChanged = incoming.launchAtLogin !== settings.launchAtLogin;
        const themeChanged = incoming.theme !== settings.theme;
        settings = {
          ...incoming,
          model: incoming.model.trim(),
          baseUrl: incoming.baseUrl.trim().replace(/\/+$/, ""),
          systemPrompt: incoming.systemPrompt.trim(),
          opencodeModel: incoming.opencodeModel.trim(),
        };
        if (themeChanged) {
          emit(EVENT_THEME_CHANGED, {
            theme: settings.theme,
          } satisfies ThemeChangedPayload);
        }
        if (autostartChanged) {
          emit(EVENT_AUTOSTART_CHANGED, {
            enabled: settings.launchAtLogin,
            error: null,
          } satisfies AutostartChanged);
        }
        return respond(info());
      }
      case "set_api_key": {
        const provider = args.provider as Provider;
        const key = String(args.apiKey ?? "").trim();
        if (!key) throw "API key can't be empty.";
        keys[provider] = true;
        return respond(info());
      }
      case "clear_api_key": {
        const provider = args.provider as Provider;
        keys[provider] = false;
        return respond(info());
      }
      case "get_history":
        return respond(history.map((entry) => ({ ...entry })));
      case "update_history_answer": {
        const id = String(args.id ?? "");
        const answer = String(args.answer ?? "").trim();
        if (!answer) throw "Answer can't be empty.";
        const entry = history.find((item) => item.id === id);
        if (!entry) throw "That history entry no longer exists.";
        entry.answer = answer;
        entry.updatedAt = Date.now();
        return respond({ ...entry });
      }
      case "delete_history_entry": {
        const id = String(args.id ?? "");
        history = history.filter((entry) => entry.id !== id);
        return respond(history.map((entry) => ({ ...entry })));
      }
      case "clear_history":
        history = [];
        return respond(undefined);
      case "get_usage":
        return respond(usageSummary());
      case "reset_usage":
        usageCounters = emptyUsage();
        usageLastUpdatedAt = null;
        return respond(usageSummary());
      case "ask": {
        const parentId = typeof args.parentId === "string" ? args.parentId : null;
        const prompt = String(args.prompt ?? "");
        (
          window as unknown as { __wiriLastAskRequest?: { prompt: string; parentId: string | null } }
        ).__wiriLastAskRequest = { prompt, parentId };
        return respond(
          await mockAsk(prompt, String(args.requestId ?? ""), parentId),
        );
      }
      case "ask_in_background": {
        const requestId = String(args.requestId ?? "");
        const prompt = String(args.prompt ?? "");
        const parentId = typeof args.parentId === "string" ? args.parentId : null;
        (
          window as unknown as { __wiriLastAskRequest?: { prompt: string; parentId: string | null } }
        ).__wiriLastAskRequest = { prompt, parentId };
        const target = window as unknown as {
          __wiriLastNotification?: { title: string; body: string };
          __wiriMockNotificationClick?: () => void;
        };
        void mockAsk(prompt, requestId, parentId)
          .then((result) => {
            if (result.cancelled) return;
            target.__wiriLastNotification = {
              title: "Wiri · Answer ready",
              body: result.text
                .replace(/```[a-z]*/g, " ")
                .replace(/[#*`>]/g, "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 220),
            };
            // Simulates clicking the native answer notification: opens its History entry.
            target.__wiriMockNotificationClick = () => {
              const latest = history.find((entry) => entry.id === requestId) ?? history[0];
              if (latest) emit(EVENT_SHOW_ANSWER, { ...latest });
            };
          })
          .catch((error: unknown) => {
            const message =
              typeof error === "string"
                ? error
                : error && typeof error === "object" && "message" in error
                  ? String((error as { message: unknown }).message)
                  : "Wiri couldn't complete that request.";
            target.__wiriLastNotification = {
              title: "Wiri · Couldn't answer",
              body: message,
            };
            // Error notifications are informational; clicking one does not open an answer.
            target.__wiriMockNotificationClick = () => {};
          });
        return respond(undefined);
      }
      case "cancel_request": {
        const id = String(args.requestId ?? "");
        if (activeAsk && activeAsk.id === id) {
          activeAsk.cancelled = true;
          return respond(true);
        }
        return respond(false);
      }
      case "hide_window":
        // Hiding the palette never cancels a background answer request.
        emit(EVENT_WINDOW_HIDDEN, null);
        return respond(undefined);
      case "open_settings":
        view = "settings";
        emit(EVENT_VIEW_CHANGED, { view });
        return respond(undefined);
      case "close_settings":
        view = "palette";
        emit(EVENT_PALETTE_SUMMON, null);
        return respond(undefined);
      case "open_chat_window":
        return respond(undefined);
      case "set_palette_height":
        document.documentElement.dataset.paletteHeight = String(Math.ceil(Number(args.height)));
        return respond(undefined);
      case "set_answer_open":
        (
          window as unknown as { __wiriLastSetAnswerOpen?: boolean }
        ).__wiriLastSetAnswerOpen = Boolean(args.open);
        return respond(undefined);
      case "copy_text":
        mockCopy(String(args.text ?? ""));
        return respond(undefined);
      case "open_external": {
        const url = String(args.url ?? "");
        if (!/^https?:\/\//i.test(url)) throw "Only http and https links can be opened.";
        (window as unknown as { __wiriLastOpened?: string }).__wiriLastOpened = url;
        return respond(undefined);
      }
      case "start_dragging":
        return respond(undefined);
      default:
        throw new Error(`Mock bridge has no handler for command "${command}".`);
    }
  },

  async listen<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
    const wrapped: Handler = (payload) => handler(payload as T);
    const set = listeners.get(event) ?? new Set<Handler>();
    set.add(wrapped);
    listeners.set(event, set);
    return () => {
      set.delete(wrapped);
    };
  },
};

export function installMockBridge(): void {
  setMockBridge(mock);
  // Handy for manual QA in the browser console.
  (window as unknown as { __wiriMockEmit?: typeof emit }).__wiriMockEmit = emit;
  (
    window as unknown as { __wiriMockHistory?: () => HistoryEntry[] }
  ).__wiriMockHistory = () => history.map((entry) => ({ ...entry }));
}
