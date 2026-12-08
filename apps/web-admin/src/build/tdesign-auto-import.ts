import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Plugin } from "vite";

export interface TDesignExportTarget {
  sourceExport: string;
  subpath: string;
}

const require = createRequire(import.meta.url);

let cachedExportMap: ReadonlyMap<string, TDesignExportTarget> | null = null;

export function loadTDesignExportMap(): ReadonlyMap<string, TDesignExportTarget> {
  if (cachedExportMap) return cachedExportMap;
  const entryPath = require.resolve("tdesign-vue-next/es/index.mjs");
  const source = readFileSync(entryPath, "utf8");
  cachedExportMap = parseTDesignBarrelExports(source);
  return cachedExportMap;
}

export function parseTDesignBarrelExports(source: string): Map<string, TDesignExportTarget> {
  const map = new Map<string, TDesignExportTarget>();
  const exportPattern = /export\s*\{([^}]+)\}\s*from\s*["']\.\/([^"']+)["']\s*;?/g;
  let match: RegExpExecArray | null;

  while ((match = exportPattern.exec(source)) !== null) {
    const specifiers = match[1];
    const subpath = match[2];
    for (const rawPart of specifiers.split(",")) {
      const part = rawPart.trim();
      if (!part) continue;
      const aliasMatch = /^(\S+)\s+as\s+(\S+)$/.exec(part);
      const sourceExport = aliasMatch ? aliasMatch[1] : part;
      const exportedName = aliasMatch ? aliasMatch[2] : part;
      map.set(exportedName, { sourceExport, subpath });
    }
  }

  return map;
}

export function resolveTDesignComponentName(tagName: string): string | null {
  if (/^t-[a-z0-9-]+$/.test(tagName)) {
    const pascal = tagName
      .slice(2)
      .replace(/(^|-)([a-z0-9])/g, (_whole, _sep, char: string) => char.toUpperCase());
    return /(?:Plugin|Directive)$/.test(pascal) ? null : pascal;
  }
  if (/^T[A-Z][A-Za-z0-9]*$/.test(tagName)) {
    const stripped = tagName.slice(1);
    return /(?:Plugin|Directive)$/.test(stripped) ? null : stripped;
  }
  return null;
}

export function transformTDesignAutoImports(
  code: string,
  exportMap: ReadonlyMap<string, TDesignExportTarget>
): string | null {
  let changed = false;
  let next = code;

  // 1) Rewrite runtime barrel imports (`import { MessagePlugin } from "tdesign-vue-next"`)
  //    to direct subpath imports so `es/index.mjs` and its full-library barrel chunk are never loaded.
  const barrelImportPattern =
    /(^|\n)([ \t]*)import\s*\{([^}]+)\}\s*from\s*["']tdesign-vue-next["']\s*;?/g;
  next = next.replace(barrelImportPattern, (whole, prefix: string, indent: string, specList: string) => {
    const grouped = new Map<string, string[]>();
    const fallback: string[] = [];

    for (const rawPart of specList.split(",")) {
      const part = rawPart.trim();
      if (!part) continue;
      if (/^type\s+/.test(part)) {
        fallback.push(part);
        continue;
      }
      const aliasMatch = /^(\S+)\s+as\s+(\S+)$/.exec(part);
      const importedName = aliasMatch ? aliasMatch[1] : part;
      const localName = aliasMatch ? aliasMatch[2] : part;
      const target = exportMap.get(importedName);
      if (!target) {
        fallback.push(part);
        continue;
      }
      const spec =
        target.sourceExport === localName
          ? target.sourceExport
          : `${target.sourceExport} as ${localName}`;
      const list = grouped.get(target.subpath) ?? [];
      list.push(spec);
      grouped.set(target.subpath, list);
    }

    if (grouped.size === 0) return whole;
    changed = true;
    const lines: string[] = [];
    for (const [subpath, specs] of grouped) {
      lines.push(`${indent}import { ${specs.join(", ")} } from "tdesign-vue-next/es/${subpath}";`);
    }
    if (fallback.length > 0) {
      lines.push(`${indent}import { ${fallback.join(", ")} } from "tdesign-vue-next";`);
    }
    return `${prefix}${lines.join("\n")}`;
  });

  // 2) Rewrite Vue compiled `_resolveComponent("t-...")` / `resolveComponent("t-...")`
  //    to direct subpath imports so each async route loads only the TDesign widgets & CSS it uses.
  const componentImports = new Map<string, { localId: string; target: TDesignExportTarget }>();
  const resolvePattern =
    /\b_?resolveComponent\(\s*(["'])(t-[a-z0-9-]+|T[A-Z][A-Za-z0-9]*)\1(?:\s*,\s*(?:true|false))?\s*\)/g;
  next = next.replace(resolvePattern, (whole, _quote: string, tagName: string) => {
    const exportName = resolveTDesignComponentName(tagName);
    if (!exportName) return whole;
    const target = exportMap.get(exportName);
    if (!target) return whole;

    changed = true;
    let record = componentImports.get(exportName);
    if (!record) {
      record = {
        localId: `__jgTd_${exportName}`,
        target
      };
      componentImports.set(exportName, record);
    }
    return record.localId;
  });

  if (!changed) return null;

  if (componentImports.size > 0) {
    const grouped = new Map<string, string[]>();
    for (const { localId, target } of componentImports.values()) {
      const spec = `${target.sourceExport} as ${localId}`;
      const list = grouped.get(target.subpath) ?? [];
      list.push(spec);
      grouped.set(target.subpath, list);
    }
    const importLines = Array.from(grouped.entries()).map(
      ([subpath, specs]) => `import { ${specs.join(", ")} } from "tdesign-vue-next/es/${subpath}";`
    );
    next = `${importLines.join("\n")}\n${next}`;
  }

  return next;
}

export function wrapTDesignCssLayer(code: string): string {
  if (code.includes("@layer tdesign")) return code;
  return `@layer tdesign {\n${code}\n}\n`;
}

export function resolveTDesignManualChunk(packageId: string): string | undefined {
  if (!packageId.startsWith("tdesign-vue-next/")) {
    return undefined;
  }
  // Keep `es/style/index.css` in the entry stylesheet so `index.html` never preloads JS chunks for CSS tokens.
  if (packageId.startsWith("tdesign-vue-next/es/style/")) {
    return undefined;
  }
  // Isolate only self-contained heavy widgets that never get imported by login or core primitives;
  // let Rollup split the remaining TDesign components naturally along route boundaries with zero circular chunks.
  if (/^tdesign-vue-next\/es\/(?:table|enhanced-table)\//.test(packageId)) {
    return "vendor-tdesign-table";
  }
  if (/^tdesign-vue-next\/es\/upload\//.test(packageId)) {
    return "vendor-tdesign-upload";
  }
  return undefined;
}

function normalizeModulePath(id: string): string {
  return id.split("?", 1)[0].replaceAll("\\", "/");
}

export function createTDesignOnDemandPlugins(): Plugin[] {
  const exportMap = loadTDesignExportMap();

  const cssLayerPlugin: Plugin = {
    name: "jg-tdesign-css-layer",
    enforce: "pre",
    transform(code, id) {
      const cleanId = normalizeModulePath(id);
      if (!/\/tdesign-vue-next\/es\/.+\.css$/.test(cleanId)) return null;
      return {
        code: wrapTDesignCssLayer(code),
        map: null
      };
    }
  };

  const componentAutoImportPlugin: Plugin = {
    name: "jg-tdesign-ondemand-import",
    enforce: "post",
    transform(code, id) {
      if (process.env.VITEST) return null;
      const cleanId = normalizeModulePath(id);
      if (cleanId.includes("/node_modules/")) return null;
      if (!/\.(?:vue|ts|tsx|js|mjs)$/.test(cleanId)) return null;
      if (!code.includes("resolveComponent") && !code.includes("tdesign-vue-next")) {
        return null;
      }
      const transformed = transformTDesignAutoImports(code, exportMap);
      if (transformed === null) return null;
      return {
        code: transformed,
        map: null
      };
    }
  };

  return [cssLayerPlugin, componentAutoImportPlugin];
}
