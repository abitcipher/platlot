import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vitest/config";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  // Relative paths: the same build works at a site root, under a folder
  // (GitHub Pages: /platlot/) and inside the desktop app.
  base: "./",
  plugins: [
    react(),
    tailwindcss(),
    // Installable web app (iPhone: Safari → Share → Add to Home Screen). The
    // service worker keeps the whole app, PGlite's WASM included, so it starts
    // without a network; a new version is offered, not forced (see pwa.ts).
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["favicon.svg", "icons/apple-touch-icon.png"],
      manifest: {
        id: "./",
        name: "Platlot — реєстр земельних ділянок",
        short_name: "Platlot",
        description: "Реєстр земельних ділянок, працює офлайн",
        lang: "uk",
        start_url: "./",
        scope: "./",
        display: "standalone",
        orientation: "any",
        background_color: "#ffffff",
        theme_color: "#14532d",
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2,wasm,data}"],
        // PGlite's WASM (~9 MB) and data (~6 MB) must be kept too.
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        navigateFallback: "index.html",
        cleanupOutdatedCaches: true,
        // The first install takes over the open page at once, so it already
        // works offline; later versions wait for the user (registerType "prompt").
        clientsClaim: true,
      },
    }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@generated": path.resolve(import.meta.dirname, "../../generated"),
      "@schemas": path.resolve(import.meta.dirname, "../../schemas"),
    },
  },
  // PGlite ships its own WASM and data files; pre-bundling breaks their URLs.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 5174 } : undefined,
    fs: { allow: ["../.."] },
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: "es2022",
    sourcemap: true,
  },
  test: {
    environment: "node",
    testTimeout: 30000,
  },
});
