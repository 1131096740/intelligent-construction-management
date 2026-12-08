import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";
import {
  createTDesignOnDemandPlugins,
  resolveTDesignManualChunk
} from "./src/build/tdesign-auto-import";

export default defineConfig({
  plugins: [vue(), ...createTDesignOnDemandPlugins()],
  optimizeDeps: {
    include: ["@jiangkong/shared-domain"]
  },
  build: {
    commonjsOptions: {
      include: [/node_modules/, /packages\/shared-domain/]
    },
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          const packageId = id.split("/node_modules/").pop() ?? "";
          if (packageId === id) return;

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
