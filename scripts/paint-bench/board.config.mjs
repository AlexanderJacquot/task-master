// Bundles board.ts into one script, which a file:// page can load. Run by board.sh.
import { fileURLToPath } from "node:url";

export default {
  configFile: false,
  logLevel: "warn",
  build: {
    outDir: process.env.BOARD_BENCH_OUT,
    emptyOutDir: false,
    lib: {
      entry: fileURLToPath(new URL("board.ts", import.meta.url)),
      formats: ["iife"],
      name: "BoardBench",
      fileName: () => "board.js",
    },
  },
};
