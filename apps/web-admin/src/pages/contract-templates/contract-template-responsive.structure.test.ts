import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readPage = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");

const workspacePages = ["LayoutTemplateEditorPage.vue"];

describe("contract template responsive governance", () => {
  it.each(workspacePages)("keeps %s actions outside its professional scroll owner", (name) => {
    const source = readPage(name);
    expect(source).toContain("jg-responsive-workspace");
    expect(source).toContain("jg-workspace-scroll");
    expect(source).not.toMatch(/\.page\s*\{[^}]*overflow-x\s*:\s*(?:auto|scroll)/su);
  });
});
