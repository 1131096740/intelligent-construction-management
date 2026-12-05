import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [vue()],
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
          if (packageId.startsWith("tdesign-icons-vue-next/")) return "vendor-tdesign-icons";
          if (/^tdesign-vue-next\/es\/(?:table|enhanced-table)\//.test(packageId)) {
            return "vendor-tdesign-table";
          }
          if (/^tdesign-vue-next\/es\/(?:date-picker|upload)\//.test(packageId)) {
            return "vendor-tdesign-form-controls";
          }
          // Keep the package barrel out of the chunks that contain its exports.
          if (packageId.startsWith("tdesign-vue-next/") && packageId !== "tdesign-vue-next/es/index.mjs") {
            return "vendor-tdesign";
          }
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
