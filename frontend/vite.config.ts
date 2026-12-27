import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import pkg from "./package.json";

const backend = process.env.TRACE_BACKEND ?? "http://127.0.0.1:8765";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: Number(process.env.TRACE_VITE_PORT ?? 5173),
    strictPort: true,
    fs: { allow: [".", "../backend/app/core/arabic.json"] }, // the Arabic sentences the server and the screens share
    // the browser tests write thousands of files there, and watching them kept this server too busy to answer
    watch: { ignored: ["**/.e2e/**", "**/dist/**"] },
    proxy: {
      "/api/ws": {
        target: backend.replace(/^http/, "ws"),
        ws: true,
        // a browser reload drops the socket mid-write; that is expected, not an error worth a stack trace
        configure: (proxy) => {
          proxy.on("error", () => undefined);
        },
      },
      "/api": { target: backend, changeOrigin: false },
    },
  },
});
