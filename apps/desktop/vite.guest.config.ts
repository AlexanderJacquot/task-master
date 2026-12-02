// The page of board share links (ADR 046): `guest.html` and the board engine, built into
// static files the sync server serves at `/b/` (`TM_WEB_DIR`). `pnpm build:guest`.

import { defineConfig, mergeConfig, type Plugin } from "vite";
import app from "./vite.config";

/** The server serves the page as `index.html`. */
function asIndex(): Plugin {
  return {
    name: "guest-as-index",
    // After Vite has written the HTML into the bundle.
    enforce: "post",
    generateBundle(_, bundle) {
      const page = bundle["guest.html"];
      if (!page) return;
      page.fileName = "index.html";
    },
  };
}

export default mergeConfig(
  app,
  defineConfig({
    base: "/b/",
    plugins: [asIndex()],
    build: {
      outDir: "dist-guest",
      emptyOutDir: true,
      rollupOptions: { input: "guest.html" },
    },
  }),
);
