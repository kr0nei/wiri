import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // Rust sources are compiled by Cargo, not Vite.
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    // Tauri uses WebView2 on Windows (Chromium-based).
    target: "chrome120",
    sourcemap: false,
  },
});
