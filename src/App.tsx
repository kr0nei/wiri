import { useEffect, useState } from "react";

import { PaletteView } from "./components/PaletteView";
import { SettingsView } from "./components/SettingsView";
import { bridge } from "./lib/bridge";
import {
  EVENT_PALETTE_SUMMON,
  EVENT_THEME_CHANGED,
  EVENT_VIEW_CHANGED,
  EVENT_WINDOW_HIDDEN,
  type FrontendInit,
  type Theme,
  type ThemeChangedPayload,
  type ViewChangedPayload,
} from "./lib/types";

type View = "loading" | "palette" | "settings";

export default function App() {
  const [view, setView] = useState<View>("loading");
  const [theme, setTheme] = useState<Theme>("light");
  // Remounting the active view is how Wiri fully resets between summons:
  // palette state (question, answer, edits, errors) never leaks into the next session.
  const [paletteKey, setPaletteKey] = useState(0);
  const [settingsKey, setSettingsKey] = useState(0);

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
            setView("palette");
            setPaletteKey((key) => key + 1);
          }),
        );
        keep(
          await bridge.listen<ViewChangedPayload>(EVENT_VIEW_CHANGED, (payload) => {
            if (payload.view === "settings") {
              setView("settings");
              setSettingsKey((key) => key + 1);
            }
          }),
        );
        keep(
          await bridge.listen(EVENT_WINDOW_HIDDEN, () => {
            // Reset immediately while hidden so stale answers can never flash on re-summon.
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
    return <SettingsView key={settingsKey} />;
  }

  return <PaletteView key={paletteKey} />;
}
