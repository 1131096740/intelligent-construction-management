import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  loadTDesignExportMap,
  resolveTDesignComponentName,
  resolveTDesignManualChunk,
  transformTDesignAutoImports,
  wrapTDesignCssLayer
} from "../../scripts/tdesign-auto-import";

const SRC_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const require = createRequire(import.meta.url);
const TDESIGN_ES_DIR = path.dirname(require.resolve("tdesign-vue-next/es/index.mjs"));

function collectSourceFiles(dir: string, suffix: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full, suffix));
    } else if (entry.name.endsWith(suffix)) {
      results.push(full);
    }
  }
  return results;
}

describe("TDesign on-demand auto-import build plugin", () => {
  const exportMap = loadTDesignExportMap();

  it("resolves every <t-*> tag used across all web-admin Vue SFCs to an existing ESM subpath", () => {
    const vueFiles = collectSourceFiles(SRC_ROOT, ".vue");
    expect(vueFiles.length).toBeGreaterThan(50);

    const usedTags = new Set<string>();
    for (const filePath of vueFiles) {
      const source = readFileSync(filePath, "utf8");
      const template = source.match(/<template[^>]*>([\s\S]*)<\/template>/i)?.[1] ?? "";
      for (const match of template.matchAll(/<(t-[a-z0-9-]+)\b/g)) {
        usedTags.add(match[1]);
      }
    }

    expect(usedTags.size).toBeGreaterThan(30);
    for (const tag of usedTags) {
      const exportName = resolveTDesignComponentName(tag);
      expect(exportName, `tag ${tag} should map to a TDesign export`).not.toBeNull();
      const target = exportMap.get(exportName!);
      expect(target, `tag ${tag} (${exportName}) must exist in tdesign-vue-next/es/index.mjs`).toBeDefined();
      const targetFile = path.join(TDESIGN_ES_DIR, target!.subpath);
      expect(existsSync(targetFile), `subpath ${target!.subpath} must exist on disk`).toBe(true);
    }
  });

  it("rewrites _resolveComponent calls and runtime barrel imports without touching non-TDesign tags", () => {
    const input = [
      'import { MessagePlugin, Button as TButton } from "tdesign-vue-next";',
      'import { resolveComponent as _resolveComponent } from "vue";',
      "export function render() {",
      '  const _component_t_button = _resolveComponent("t-button");',
      '  const _component_t_date_range_picker = _resolveComponent("t-date-range-picker", true);',
      '  const _component_t_dropdown = _resolveComponent("TDropdown");',
      '  const _component_router_link = _resolveComponent("router-link");',
      "  return [_component_t_button, _component_t_date_range_picker, _component_t_dropdown, _component_router_link, MessagePlugin, TButton];",
      "}"
    ].join("\n");

    const output = transformTDesignAutoImports(input, exportMap);
    expect(output).not.toBeNull();
    expect(output).toContain('import { MessagePlugin } from "tdesign-vue-next/es/message/plugin.mjs";');
    expect(output).toContain('import { Button as TButton } from "tdesign-vue-next/es/button/index.mjs";');
    expect(output).toContain('import { Button as __jgTd_Button } from "tdesign-vue-next/es/button/index.mjs";');
    expect(output).toContain(
      'import { DateRangePicker as __jgTd_DateRangePicker } from "tdesign-vue-next/es/date-picker/index.mjs";'
    );
    expect(output).toContain('import { Dropdown as __jgTd_Dropdown } from "tdesign-vue-next/es/dropdown/index.mjs";');
    expect(output).not.toContain('from "tdesign-vue-next"');
    expect(output).not.toContain('_resolveComponent("t-button")');
    expect(output).not.toContain('_resolveComponent("t-date-range-picker"');
    expect(output).not.toContain('_resolveComponent("TDropdown")');
    expect(output).toContain('_resolveComponent("router-link")');
  });

  it("wraps TDesign stylesheets in @layer tdesign idempotently", () => {
    const wrapped = wrapTDesignCssLayer(".t-button { color: red; }");
    expect(wrapped).toBe("@layer tdesign {\n.t-button { color: red; }\n}\n");
    expect(wrapTDesignCssLayer(wrapped)).toBe(wrapped);
  });

  it("keeps base styles and login primitives unchunked while grouping admin and heavy widgets cleanly", () => {
    expect(resolveTDesignManualChunk("tdesign-vue-next/es/style/index.css")).toBeUndefined();
    expect(resolveTDesignManualChunk("tdesign-vue-next/es/index.mjs")).toBeUndefined();
    expect(resolveTDesignManualChunk("tdesign-vue-next/es/button/index.mjs")).toBeUndefined();
    expect(resolveTDesignManualChunk("tdesign-vue-next/es/_chunks/dep-abc.mjs")).toBeUndefined();
    expect(resolveTDesignManualChunk("tdesign-vue-next/es/select/index.mjs")).toBe("vendor-tdesign-core");
    expect(resolveTDesignManualChunk("tdesign-vue-next/es/dialog/index.mjs")).toBe("vendor-tdesign-core");
    expect(resolveTDesignManualChunk("tdesign-vue-next/es/date-picker/index.mjs")).toBe("vendor-tdesign-date");
    expect(resolveTDesignManualChunk("tdesign-vue-next/es/table/index.mjs")).toBe("vendor-tdesign-table");
    expect(resolveTDesignManualChunk("tdesign-vue-next/es/upload/index.mjs")).toBe("vendor-tdesign-upload");
  });

  it("keeps main.ts free of eager global TDesign component registrations", () => {
    const mainSource = readFileSync(path.join(SRC_ROOT, "main.ts"), "utf8");
    expect(mainSource).toContain('import "tdesign-vue-next/es/style/index.css"');
    expect(mainSource).not.toContain('from "tdesign-vue-next"');
    expect(mainSource).not.toContain("installTDesign");
  });
});
