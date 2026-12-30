export type Provider = "openai" | "anthropic" | "openai_compatible";
export type UsageProvider = Provider | "opencode";
export type Verbosity = "concise" | "balanced" | "detailed";
export type Effort = "auto" | "low" | "medium" | "high";
export type Theme = "light" | "dark";
export type ViewMode = "palette" | "answer" | "settings";

export interface Settings {
  provider: Provider;
  model: string;
  baseUrl: string;
  systemPrompt: string;
  verbosity: Verbosity;
  effort: Effort;
  backgroundAnswers: boolean;
  useOpencode: boolean;
  opencodeModel: string;
  temperature: number;
  theme: Theme;
  hotkey: string;
  copyShortcut: string;
  editShortcut: string;
  saveShortcut: string;
  settingsShortcut: string;
  newlineShortcut: string;
  launchAtLogin: boolean;
}

export interface AppShortcuts {
  copy: string;
  edit: string;
  save: string;
  settings: string;
  newline: string;
}

export type ShortcutSettingKey =
  | "hotkey"
  | "copyShortcut"
  | "editShortcut"
  | "saveShortcut"
  | "settingsShortcut"
  | "newlineShortcut";

export interface ShortcutDefinition {
  key: ShortcutSettingKey;
  label: string;
  description: string;
  defaultValue: string;
  allowPunctuation?: boolean;
}

export const DEFAULT_HOTKEY = "Ctrl+Shift+Space";
export const DEFAULT_COPY_SHORTCUT = "Ctrl+C";
export const DEFAULT_EDIT_SHORTCUT = "Ctrl+E";
export const DEFAULT_SAVE_SHORTCUT = "Ctrl+Enter";
export const DEFAULT_SETTINGS_SHORTCUT = "Ctrl+,";
export const DEFAULT_NEWLINE_SHORTCUT = "Shift+Enter";

export const DEFAULT_APP_SHORTCUTS: AppShortcuts = {
  copy: DEFAULT_COPY_SHORTCUT,
  edit: DEFAULT_EDIT_SHORTCUT,
  save: DEFAULT_SAVE_SHORTCUT,
  settings: DEFAULT_SETTINGS_SHORTCUT,
  newline: DEFAULT_NEWLINE_SHORTCUT,
};

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  {
    key: "hotkey",
    label: "Global shortcut",
    description: "Show or hide Wiri from any app.",
    defaultValue: DEFAULT_HOTKEY,
  },
  {
    key: "settingsShortcut",
    label: "Open settings",
    description: "Open Settings from the palette or answer card.",
    defaultValue: DEFAULT_SETTINGS_SHORTCUT,
    allowPunctuation: true,
  },
  {
    key: "copyShortcut",
    label: "Copy answer",
    description: "Copy the answer when no text is selected.",
    defaultValue: DEFAULT_COPY_SHORTCUT,
  },
  {
    key: "editShortcut",
    label: "Edit answer",
    description: "Edit the displayed answer in place.",
    defaultValue: DEFAULT_EDIT_SHORTCUT,
  },
  {
    key: "saveShortcut",
    label: "Save edited answer",
    description: "Save changes while editing an answer.",
    defaultValue: DEFAULT_SAVE_SHORTCUT,
  },
  {
    key: "newlineShortcut",
    label: "New line in question",
    description: "Add a new line without sending the question.",
    defaultValue: DEFAULT_NEWLINE_SHORTCUT,
    allowPunctuation: true,
  },
];

export function appShortcutsFromSettings(settings: Settings): AppShortcuts {
  return {
    copy: settings.copyShortcut?.trim() || DEFAULT_COPY_SHORTCUT,
    edit: settings.editShortcut?.trim() || DEFAULT_EDIT_SHORTCUT,
    save: settings.saveShortcut?.trim() || DEFAULT_SAVE_SHORTCUT,
    settings: settings.settingsShortcut?.trim() || DEFAULT_SETTINGS_SHORTCUT,
    newline: settings.newlineShortcut?.trim() || DEFAULT_NEWLINE_SHORTCUT,
  };
}

export interface KeysConfigured {
  openai: boolean;
  anthropic: boolean;
  openai_compatible: boolean;
}

export interface OpenCodeInfo {
  available: boolean;
  path: string | null;
}

export interface SettingsInfo {
  settings: Settings;
  keysConfigured: KeysConfigured;
  opencode: OpenCodeInfo;
  keyringAvailable: boolean;
  hotkeyError: string | null;
  version: string;
}

export interface HistoryEntry {
  id: string;
  parentId: string | null;
  query: string;
  answer: string;
  model: string | null;
  createdAt: number;
  updatedAt: number | null;
}

export interface ConversationSeed {
  parentId: string;
  question: string;
}

export interface ProviderUsage {
  provider: UsageProvider;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface TokenUsageSummary {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  providers: ProviderUsage[];
  lastUpdatedAt: number | null;
}

export interface FrontendInit {
  view: ViewMode;
  theme: Theme;
}

export interface ThemeChangedPayload {
  theme: Theme;
}

export interface AskChunk {
  requestId: string;
  delta: string;
}

export interface AskEngine {
  requestId: string;
  engine: string;
}

export interface AskActivity {
  requestId: string;
  id: string;
  tool: string;
  label: string;
  detail: string;
  status: "completed" | "error" | "running" | string;
  durationMs: number | null;
  error: string | null;
}

export interface AskResult {
  requestId: string;
  text: string;
  cancelled: boolean;
  model: string | null;
}

export interface AskError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface AutostartChanged {
  enabled: boolean;
  error: string | null;
}

export interface ViewChangedPayload {
  view: ViewMode;
}

export const EVENT_ASK_CHUNK = "ask-chunk";
export const EVENT_ASK_ACTIVITY = "ask-activity";
export const EVENT_ASK_ENGINE = "ask-engine";
export const EVENT_SHOW_ANSWER = "show-answer";
export const EVENT_PALETTE_SUMMON = "palette-summon";
export const EVENT_VIEW_CHANGED = "view-changed";
export const EVENT_WINDOW_HIDDEN = "window-hidden";
export const EVENT_AUTOSTART_CHANGED = "autostart-changed";
export const EVENT_THEME_CHANGED = "theme-changed";

export const DEFAULT_SYSTEM_PROMPT =
  "You are Wiri, a thoughtful desktop assistant. Answer directly and helpfully.";
export const MAX_PROMPT_CHARS = 12_000;
export const MAX_SYSTEM_PROMPT_CHARS = 8_000;
export const MAX_HISTORY_ENTRIES = 100;

export interface ProviderMeta {
  id: Provider;
  name: string;
  shortName: string;
  tagline: string;
  defaultModel: string;
  defaultBaseUrl: string;
  modelHint: string;
  baseUrlLabel: string;
  needsKey: boolean;
  keyOptional: boolean;
  keysUrl: string | null;
}

export const PROVIDERS: ProviderMeta[] = [
  {
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    tagline: "GPT models via the official API",
    defaultModel: "gpt-4.1-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    modelHint: "For example gpt-4.1-mini or gpt-4.1",
    baseUrlLabel: "https://api.openai.com/v1",
    needsKey: true,
    keyOptional: false,
    keysUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    shortName: "Anthropic",
    tagline: "Claude models via the Messages API",
    defaultModel: "claude-sonnet-4-5",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    modelHint: "For example claude-sonnet-4-5 or claude-haiku-4-5",
    baseUrlLabel: "https://api.anthropic.com/v1",
    needsKey: true,
    keyOptional: false,
    keysUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "openai_compatible",
    name: "OpenAI-compatible",
    shortName: "Compatible",
    tagline: "Ollama, LM Studio, OpenRouter & more",
    defaultModel: "llama3.2",
    defaultBaseUrl: "http://localhost:11434/v1",
    modelHint: "The model name your server expects, for example llama3.2",
    baseUrlLabel: "http://localhost:11434/v1",
    needsKey: false,
    keyOptional: true,
    keysUrl: null,
  },
];

export function providerMeta(provider: Provider): ProviderMeta {
  return PROVIDERS.find((item) => item.id === provider) ?? PROVIDERS[0];
}

export function usageProviderName(provider: UsageProvider): string {
  return provider === "opencode" ? "OpenCode" : providerMeta(provider).name;
}

export function isKeyConfigured(info: SettingsInfo | null, provider: Provider): boolean {
  if (!info) return false;
  return Boolean(info.keysConfigured[provider]);
}
