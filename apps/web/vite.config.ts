import { join } from "node:path";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const desktopNodeModules = join(import.meta.dirname, "../desktop/node_modules");

export default defineConfig({
  root: import.meta.dirname,
  base: "/",
  define: {
    "import.meta.env.VITE_ACCOUNT_SERVER_ORIGIN": JSON.stringify(
      process.env.ACCOUNT_SERVER_ORIGIN ?? "https://auth.polaris.lux.dev"
    ),
  },
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  resolve: {
    alias: {
      // Force sodium-universal's browser mapping so native addons never enter the web bundle.
      "sodium-native": "sodium-javascript",
    },
    dedupe: ["react", "react-dom", "effect", "zustand"],
  },
  build: {
    outDir: join(import.meta.dirname, "dist"),
    emptyOutDir: true,
    cssCodeSplit: false,
    rolldownOptions: { output: { codeSplitting: false } },
    target: "es2024",
    reportCompressedSize: false,
  },
  server: {
    port: 5197,
    strictPort: true,
    host: "127.0.0.1",
    fs: {
      allow: [join(import.meta.dirname, "../.."), desktopNodeModules],
    },
  },
  worker: { format: "es" },
});
