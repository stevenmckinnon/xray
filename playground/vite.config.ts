import xray from "@stevenmckinnon/xray";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * No cast, and no reaching into `../dist`.
 *
 * The playground runs on Vite 8 and the root package, whose tests load the plugin, on
 * Vite 7, so both are exercised. That puts two copies of Vite's types side by side, which
 * `defineConfig` accepts and a variable declared as Vite 8's `Plugin` would not. An app
 * has one copy.
 *
 * Importing by package name also means this file exercises the export map, the way
 * a consumer does.
 */
export default defineConfig({
  plugins: [xray(), react()],
});
