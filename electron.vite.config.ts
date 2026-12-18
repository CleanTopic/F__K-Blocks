import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        "@shared": path.resolve(root, "src/shared"),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      lib: { formats: ["cjs"] },
      rollupOptions: {
        output: { entryFileNames: "index.cjs" },
      },
    },
    resolve: {
      alias: {
        "@shared": path.resolve(root, "src/shared"),
      },
    },
  },
  renderer: {
    root: path.resolve(root, "src/renderer"),
    plugins: [react()],
    resolve: {
      alias: {
        "@shared": path.resolve(root, "src/shared"),
      },
    },
  },
});

