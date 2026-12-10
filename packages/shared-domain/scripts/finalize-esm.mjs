import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const esmDir = fileURLToPath(new URL("../dist/esm", import.meta.url));

function rewriteRelativeSpecifiers(source) {
  return source.replace(
    /((?:import|export)\s+(?:[\s\S]*?\s+from\s+)?)["'](\.\.?\/[^"']+?)["']/g,
    (match, prefix, specifier) => {
      if (/\.(?:mjs|cjs|js|json)$/.test(specifier)) {
        return match;
      }
      return `${prefix}"${specifier}.js"`;
    }
  );
}

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const fullPath = path.join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      walk(fullPath);
    } else if (entry.endsWith(".js")) {
      const original = readFileSync(fullPath, "utf8");
      const rewritten = rewriteRelativeSpecifiers(original);
      if (rewritten !== original) {
        writeFileSync(fullPath, rewritten, "utf8");
      }
    }
  }
}

walk(esmDir);
writeFileSync(
  path.join(esmDir, "package.json"),
  `${JSON.stringify({ type: "module", sideEffects: false }, null, 2)}\n`,
  "utf8"
);
