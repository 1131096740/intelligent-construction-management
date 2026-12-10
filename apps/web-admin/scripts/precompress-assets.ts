import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import type { Plugin, ResolvedConfig } from "vite";

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".svg",
  ".json",
  ".txt",
  ".xml"
]);

const MIN_COMPRESS_BYTES = 1024;

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, out);
    } else if (entry.isFile()) {
      out.push(fullPath);
    }
  }
  return out;
}

export function precompressDirectory(outDir: string): { gzipCount: number; brotliCount: number } {
  let gzipCount = 0;
  let brotliCount = 0;

  for (const filePath of walkFiles(outDir)) {
    const ext = path.extname(filePath).toLowerCase();
    if (!COMPRESSIBLE_EXTENSIONS.has(ext)) continue;

    const size = statSync(filePath).size;
    if (size < MIN_COMPRESS_BYTES) continue;

    const content = readFileSync(filePath);
    const gz = gzipSync(content, { level: 9 });
    if (gz.length < content.length) {
      writeFileSync(`${filePath}.gz`, gz);
      gzipCount += 1;
    }

    const br = brotliCompressSync(content, {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 6
      }
    });
    if (br.length < content.length) {
      writeFileSync(`${filePath}.br`, br);
      brotliCount += 1;
    }
  }

  return { gzipCount, brotliCount };
}

export function createPrecompressPlugin(): Plugin {
  let resolvedOutDir = "";
  let isBuild = false;

  return {
    name: "jg-precompress-static-assets",
    apply: "build",
    configResolved(config: ResolvedConfig) {
      isBuild = config.command === "build";
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (!isBuild || !resolvedOutDir) return;
      precompressDirectory(resolvedOutDir);
    }
  };
}
