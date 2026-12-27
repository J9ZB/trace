import { fileURLToPath, URL } from "node:url";
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
// Build from frontend/:  npx vite build -c ../website/vite.config.mjs
export default {
  root: here("."),
  resolve: { alias: { "@/lib/i18n": here("./src/i18n.ts"), "@app": here("../frontend/src"), "@fonts": here("../frontend/node_modules/@fontsource-variable") } },
  build: { outDir: here("./dist"), emptyOutDir: true, assetsInlineLimit: 0, modulePreload: false },
  server: { port: 4870, strictPort: true, fs: { allow: [here("..")] } },
};
