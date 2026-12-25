import "@fontsource-variable/figtree";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource/eb-garamond/latin-400.css";
import "@fontsource/eb-garamond/latin-400-italic.css";
import "./styles/index.css";

import { createRoot } from "react-dom/client";

import App from "./App";
import { isTauriRuntime } from "./lib/bridge";

async function boot() {
  // Outside Tauri (plain Vite dev server), install an in-memory bridge so the UI can be
  // previewed and visually tested in a browser. Inside Tauri the real Rust commands are used.
  if (!isTauriRuntime() && import.meta.env.DEV) {
    const { installMockBridge } = await import("./lib/mock");
    installMockBridge();
  }

  const container = document.getElementById("root");
  if (!container) throw new Error("Wiri couldn't find its root element.");
  createRoot(container).render(<App />);
}

void boot();
