import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface Bridge {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
}

/** True inside the Tauri WebView; false when the UI is opened in a normal browser. */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let mockBridge: Bridge | null = null;

/** Development-only hook used by `mock.ts` so the UI can be previewed in a browser. */
export function setMockBridge(mock: Bridge): void {
  mockBridge = mock;
}

export const bridge: Bridge = {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    if (mockBridge) return mockBridge.invoke<T>(command, args);
    return invoke<T>(command, args);
  },
  listen<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
    if (mockBridge) return mockBridge.listen<T>(event, handler);
    return listen<T>(event, (tauriEvent) => handler(tauriEvent.payload));
  },
};

/**
 * Copies through Wiri's Rust clipboard command. Falls back to the Web Clipboard API only if
 * the IPC itself fails, so copy affordances report success honestly.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await bridge.invoke("copy_text", { text });
    return true;
  } catch {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Ignore and report failure below.
    }
    return false;
  }
}
