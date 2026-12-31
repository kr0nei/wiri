import { useEffect, useState } from "react";

import { AnswerView } from "./components/AnswerView";
import { ChatView } from "./components/ChatView";
import { PaletteView } from "./components/PaletteView";
import { SettingsView } from "./components/SettingsView";
import { bridge } from "./lib/bridge";
import {
  EVENT_PALETTE_SUMMON,
  EVENT_SHOW_ANSWER,
  EVENT_THEME_CHANGED,
  EVENT_VIEW_CHANGED,
  EVENT_WINDOW_HIDDEN,
  type ConversationSeed,
  type FrontendInit,
  type HistoryEntry,
  type Theme,
  type ThemeChangedPayload,
  type ViewChangedPayload,
} from "./lib/types";

type View = "loading" | "palette" | "settings" | "answer" | "chat";

export default function App() {
  const [view, setView] = useState<View>("loading");
  const [theme, setTheme] = useState<Theme>("light");
  const [answerEntry, setAnswerEntry] = useState<HistoryEntry | null>(null);
  const [chatEntries, setChatEntries] = useState<HistoryEntry[]>([]);
  const [paletteSeed, setPaletteSeed] = useState<ConversationSeed | null>(null);
  // Remounting the active view resets its state between summons:
  // palette state (question, errors) never leaks into the next session.
  const [paletteKey, setPaletteKey] = useState(0);
  const [settingsKey, setSettingsKey] = useState(0);
  const [answerKey, setAnswerKey] = useState(0);
  const [chatKey, setChatKey] = useState(0);

  const continueHistorySession = (entries: HistoryEntry[]) => {
    if (entries.length === 0) return;
    setAnswerEntry(null);
    setPaletteSeed(null);
    // Resize/focus the native window first so the chat's measured height is accepted by Rust.
    void bridge
      .invoke("open_chat_window")
      .catch((error) => {
        console.warn("Wiri couldn't open the chat window", error);
      })
      .finally(() => {
        setChatEntries(entries);
        setChatKey((key) => key + 1);
        setView("chat");
      });
  };

  // One theme drives every surface: settings window, ask HUD, and answer card.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const keep = (off: () => void) => {
      if (disposed) off();
      else unlisteners.push(off);
    };

    const setup = async () => {
      try {
        keep(
          await bridge.listen(EVENT_PALETTE_SUMMON, () => {
            setPaletteSeed(null);
            setAnswerEntry(null);
            setChatEntries([]);
            setView("palette");
            setPaletteKey((key) => key + 1);
          }),
        );
        keep(
          await bridge.listen<HistoryEntry>(EVENT_SHOW_ANSWER, (entry) => {
            // Emitted when a native answer notification is clicked.
            setChatEntries([]);
            setAnswerEntry(entry);
            setAnswerKey((key) => key + 1);
            setView("answer");
          }),
        );
        keep(
          await bridge.listen<ViewChangedPayload>(EVENT_VIEW_CHANGED, (payload) => {
            if (payload.view === "settings") {
              setPaletteSeed(null);
              setChatEntries([]);
              setView("settings");
              setSettingsKey((key) => key + 1);
            }
          }),
        );
        keep(
          await bridge.listen(EVENT_WINDOW_HIDDEN, () => {
            // Reset immediately while hidden so stale answers can never flash on re-summon.
            setPaletteSeed(null);
            setAnswerEntry(null);
            setChatEntries([]);
            setView("palette");
            setPaletteKey((key) => key + 1);
          }),
        );
        keep(
          await bridge.listen<ThemeChangedPayload>(EVENT_THEME_CHANGED, (payload) => {
            setTheme(payload.theme);
          }),
        );
        if (disposed) return;
        const init = await bridge.invoke<FrontendInit>("frontend_ready");
        if (disposed) return;
        setTheme(init.theme);
        if (init.view === "settings") {
          setView("settings");
          setSettingsKey((key) => key + 1);
        } else {
          setView("palette");
          setPaletteKey((key) => key + 1);
        }
      } catch (error) {
        console.error("Wiri couldn't finish starting its interface", error);
        if (!disposed) {
          setView("palette");
          setPaletteKey((key) => key + 1);
        }
      }
    };

    void setup();
    return () => {
      disposed = true;
      for (const off of unlisteners) off();
    };
  }, []);

  if (view === "loading") {
    return <div className="app-loading" aria-hidden="true" />;
  }

  if (view === "settings") {
    return <SettingsView key={settingsKey} onContinueSession={continueHistorySession} />;
  }

  if (view === "chat" && chatEntries.length > 0) {
    return <ChatView key={chatKey} entries={chatEntries} />;
  }

  if (view === "answer" && answerEntry) {
    return (
      <AnswerView
        key={answerKey}
        entry={answerEntry}
        onContinue={(entry) => {
          // Return to the palette with the previous answer as conversation context.
          setPaletteSeed({ parentId: entry.id, question: entry.query });
          setAnswerEntry(null);
          setView("palette");
          setPaletteKey((key) => key + 1);
        }}
      />
    );
  }

  return (
    <PaletteView
      key={paletteKey}
      initialConversation={paletteSeed}
      onInitialConversationConsumed={() => setPaletteSeed(null)}
    />
  );
}
