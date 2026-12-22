import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin, ResolvedConfig } from "vite";

const require = createRequire(import.meta.url);

export const PDFJS_STATIC_SUBDIRS = ["cmaps", "standard_fonts"] as const;
export const PDFJS_PUBLIC_BASE_PATH = "/pdfjs";

const CONTENT_TYPES: Record<string, string> = {
  ".bcmap": "application/octet-stream",
  ".ttf": "font/ttf",
  ".pfb": "application/octet-stream"
};

export function resolvePdfjsDistDir(): string {
  return path.dirname(require.resolve("pdfjs-dist/package.json"));
}

export function resolveSafePdfjsAssetPath(
  requestUrl: string,
  pdfjsDir: string
): string | null {
  const cleanUrl = requestUrl.split("?", 1)[0].split("#", 1)[0];
  const prefix = `${PDFJS_PUBLIC_BASE_PATH}/`;
  if (!cleanUrl.startsWith(prefix)) return null;

  let relative: string;
  try {
    relative = decodeURIComponent(cleanUrl.slice(prefix.length));
  } catch {
    return null;
  }

  if (!relative || relative.includes("\0") || relative.includes("\\")) return null;
  const segments = relative.split("/");
  if (segments.length !== 2) return null;
  const [subdir, fileName] = segments;
  if (!PDFJS_STATIC_SUBDIRS.includes(subdir as (typeof PDFJS_STATIC_SUBDIRS)[number])) return null;
  if (!fileName || fileName === "." || fileName === ".." || fileName.includes("..")) return null;

  const subdirRoot = path.resolve(pdfjsDir, subdir);
  const resolved = path.resolve(subdirRoot, fileName);
  if (!resolved.startsWith(`${subdirRoot}${path.sep}`)) return null;
  if (!existsSync(resolved) || !statSync(resolved).isFile()) return null;
  return resolved;
}

export function copyPdfjsStaticAssets(outDir: string, pdfjsDir = resolvePdfjsDistDir()): void {
  const targetRoot = path.join(outDir, "pdfjs");
  for (const subdir of PDFJS_STATIC_SUBDIRS) {
    const sourceDir = path.join(pdfjsDir, subdir);
    if (!existsSync(sourceDir)) {
      throw new Error(`Missing pdfjs-dist asset directory: ${sourceDir}`);
    }
    const targetDir = path.join(targetRoot, subdir);
    cpSync(sourceDir, targetDir, { recursive: true, force: true });
  }
}

export function createPdfjsStaticAssetsPlugin(): Plugin {
  const pdfjsDir = resolvePdfjsDistDir();
  let resolvedOutDir = "";
  let isBuild = false;

  return {
    name: "jg-pdfjs-static-assets",
    configResolved(config: ResolvedConfig) {
      isBuild = config.command === "build";
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        if (!url.startsWith(`${PDFJS_PUBLIC_BASE_PATH}/`)) {
          next();
          return;
        }
        const filePath = resolveSafePdfjsAssetPath(url, pdfjsDir);
        if (!filePath) {
          res.statusCode = 404;
          res.end("Not Found");
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.setHeader("Content-Type", CONTENT_TYPES[ext] ?? "text/plain; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=3600");
        createReadStream(filePath).pipe(res);
      });
    },
    writeBundle() {
      if (!isBuild || !resolvedOutDir) return;
      copyPdfjsStaticAssets(resolvedOutDir, pdfjsDir);
    }
  };
}
