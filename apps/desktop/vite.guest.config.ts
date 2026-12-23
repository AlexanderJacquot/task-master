// The pages the sync server serves from `TM_WEB_DIR`: of board share links at `/b/`
// (ADR 046, `guest.html` with the board engine) and of team invites at `/join/` (ADR 048,
// `join.html`). Both take their assets from `/b/assets/`. `pnpm build:guest`.

import { defineConfig, mergeConfig, type Plugin } from "vite";
import app from "./vite.config";

/** The server serves the board page as `index.html`. */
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
      rollupOptions: { input: ["guest.html", "join.html"] },
    },
  }),
);
