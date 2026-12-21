import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileStyle, parse } from "vue/compiler-sfc";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function collectVueFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectVueFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".vue")) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * In `@vue/compiler-sfc`, `:global(...)` inside `<style scoped>` must wrap the
 * entire selector. Any selector tokens placed AFTER `:global(...)` (such as
 * `:global(html[data-keyboard="open"]) .child`) are silently dropped by the
 * scoped CSS compiler, causing the global prefix alone (`html[data-keyboard="open"]`)
 * to receive the rule declarations.
 */
function findTrailingSelectorsAfterGlobal(css: string): string[] {
  const cleaned = stripCssComments(css);
  const violations: string[] = [];
  const token = ":global(";
  let searchFrom = 0;

  while (searchFrom < cleaned.length) {
    const start = cleaned.indexOf(token, searchFrom);
    if (start === -1) break;

    let depth = 1;
    let cursor = start + token.length;
    while (cursor < cleaned.length && depth > 0) {
      const ch = cleaned[cursor];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      cursor += 1;
    }

    if (depth !== 0) {
      violations.push(cleaned.slice(start, Math.min(cleaned.length, start + 80)).trim());
      break;
    }

    let trailingEnd = cursor;
    while (
      trailingEnd < cleaned.length &&
      cleaned[trailingEnd] !== "," &&
      cleaned[trailingEnd] !== "{"
    ) {
      trailingEnd += 1;
    }

    const trailing = cleaned.slice(cursor, trailingEnd).trim();
    if (trailing.length > 0) {
      violations.push(cleaned.slice(start, trailingEnd).trim());
    }

    searchFrom = cursor;
  }

  return violations;
}

describe("scoped CSS :global(...) compilation guard", () => {
  it("detects trailing selectors after :global(...) that @vue/compiler-sfc silently drops", () => {
    const brokenCss = `
      @media (max-width: 767px) {
        :global(html[data-keyboard="open"]) .jg-mobile-sticky-bar,
        :global(html[data-keyboard="open"]) .jg-mobile-sticky-bar__spacer {
          display: none;
        }
      }
    `;
    expect(findTrailingSelectorsAfterGlobal(brokenCss)).toEqual([
      ':global(html[data-keyboard="open"]) .jg-mobile-sticky-bar',
      ':global(html[data-keyboard="open"]) .jg-mobile-sticky-bar__spacer'
    ]);

    const compiledBroken = compileStyle({
      source: brokenCss,
      filename: "Broken.vue",
      id: "data-v-broken",
      scoped: true
    });
    expect(compiledBroken.code).toMatch(/html\[data-keyboard="open"\]\s*(?:,|\{)/);
  });

  it("ensures no <style scoped> block in apps/web-admin/src uses :global(...) followed by trailing selectors", () => {
    const vueFiles = collectVueFiles(srcRoot);
    expect(vueFiles.length).toBeGreaterThan(0);

    const failures: string[] = [];
    for (const fullPath of vueFiles) {
      const source = fs.readFileSync(fullPath, "utf8");
      const relativePath = path.relative(srcRoot, fullPath);
      const { descriptor } = parse(source, { filename: relativePath });

      for (const style of descriptor.styles) {
        if (!style.scoped) continue;
        const violations = findTrailingSelectorsAfterGlobal(style.content);
        for (const violation of violations) {
          failures.push(`${relativePath}: ${violation}`);
        }
      }
    }

    expect(failures).toEqual([]);
  });

  it("compiles JgMobileStickyActionBar and BatchSelectionActionBar keyboard rules scoped to their own classes, never bare html[data-keyboard=\"open\"]", () => {
    const stickyPath = path.join(srcRoot, "components/JgMobileStickyActionBar.vue");
    const stickyDescriptor = parse(fs.readFileSync(stickyPath, "utf8"), {
      filename: "JgMobileStickyActionBar.vue"
    }).descriptor;
    const stickyCompiled = stickyDescriptor.styles
      .filter((style) => style.scoped)
      .map((style) => {
        const result = compileStyle({
          source: style.content,
          filename: "JgMobileStickyActionBar.vue",
          id: "data-v-stickybar",
          scoped: true
        });
        expect(result.errors).toEqual([]);
        return result.code;
      })
      .join("\n");

    expect(stickyCompiled).not.toMatch(/html\[data-keyboard="open"\]\s*(?:,|\{)/);
    expect(stickyCompiled).toContain(
      'html[data-keyboard="open"] .jg-mobile-sticky-bar[data-v-stickybar]'
    );
    expect(stickyCompiled).toContain(
      'html[data-keyboard="open"] .jg-mobile-sticky-bar__spacer[data-v-stickybar]'
    );

    const batchPath = path.join(srcRoot, "components/BatchSelectionActionBar.vue");
    const batchDescriptor = parse(fs.readFileSync(batchPath, "utf8"), {
      filename: "BatchSelectionActionBar.vue"
    }).descriptor;
    const batchCompiled = batchDescriptor.styles
      .filter((style) => style.scoped)
      .map((style) => {
        const result = compileStyle({
          source: style.content,
          filename: "BatchSelectionActionBar.vue",
          id: "data-v-batchbar",
          scoped: true
        });
        expect(result.errors).toEqual([]);
        return result.code;
      })
      .join("\n");

    expect(batchCompiled).not.toMatch(/html\[data-keyboard="open"\]\s*(?:,|\{)/);
    expect(batchCompiled).toContain(
      'html[data-keyboard="open"] .jg-batch-selection-bar[data-v-batchbar]'
    );
  });
});
