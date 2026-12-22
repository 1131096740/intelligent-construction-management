import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";
import { createPdfjsStaticAssetsPlugin } from "./scripts/pdfjs-static-assets";
import { createPrecompressPlugin } from "./scripts/precompress-assets";
import {
  createTDesignOnDemandPlugins,
  resolveTDesignManualChunk
} from "./scripts/tdesign-auto-import";

export default defineConfig({
  plugins: [vue(), ...createTDesignOnDemandPlugins(), createPdfjsStaticAssetsPlugin(), createPrecompressPlugin()],
  build: {
    rollupOptions: {
      output: {
        // Consolidate tiny shared chunks so cold new-tab loads stay lean and use fresh
        // content-hashed filenames (-r2) to bypass any legacy 1-year immutable 503 disk cache.
        experimentalMinChunkSize: 45_000,
        chunkFileNames: "assets/[name]-[hash]-r2.js",
        assetFileNames: "assets/[name]-[hash]-r2[extname]",
        manualChunks(id) {
          const normalizedId = id.replaceAll("\\", "/");
          // Keep Rollup/Vite virtual helpers in vendor-vue so lazy vendor chunks (e.g. vendor-grid)
          // never get modulepreloaded by index.html.
          if (
            normalizedId.includes("vite/preload-helper") ||
            normalizedId.includes("commonjsHelpers")
          ) {
            return "vendor-vue";
          }
          const packageId = normalizedId.split("/node_modules/").pop() ?? "";
          if (packageId === normalizedId) return;

          if (/^(?:vue|vue-router|vue-demi|pinia|@vue\/[^/]+)\//.test(packageId)) {
            return "vendor-vue";
          }
          const tdesignChunk = resolveTDesignManualChunk(packageId);
          if (tdesignChunk) return tdesignChunk;
          if (/^(?:@tiptap\/[^/]+|prosemirror-[^/]+)\//.test(packageId)) {
            return "vendor-editor";
          }
          if (packageId.startsWith("pdfjs-dist/")) return "vendor-pdfjs";
          if (packageId.startsWith("@revolist/")) return "vendor-grid";
        }
      }
    }
  },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.spec.ts"]
  },
  server: {
    proxy: {
      "/api": {
        target: process.env.VITE_API_PROXY_TARGET ?? "http://127.0.0.1:3000",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, "")
      }
    }
  }
});
