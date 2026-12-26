import { readFileSync } from "node:fs";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import JgPartyPair, { normalizePartyDisplayValue } from "./JgPartyPair.vue";

async function renderPair(props: Record<string, unknown>) {
  const app = createSSRApp({
    render: () => h(JgPartyPair, props)
  });
  return renderToString(app);
}

describe("JgPartyPair", () => {
  it("normalizes empty strings and dash placeholders while preserving explicit values like 待确定", () => {
    expect(normalizePartyDisplayValue(null)).toBe("");
    expect(normalizePartyDisplayValue(undefined)).toBe("");
    expect(normalizePartyDisplayValue("")).toBe("");
    expect(normalizePartyDisplayValue("   ")).toBe("");
    expect(normalizePartyDisplayValue("-")).toBe("");
    expect(normalizePartyDisplayValue("—")).toBe("");
    expect(normalizePartyDisplayValue("待确定")).toBe("待确定");
    expect(normalizePartyDisplayValue("  云南建工总公司  ")).toBe("云南建工总公司");
  });

  it("renders both payer and payee with equal primary prominence and role labels in stack, inline, and detail layouts", async () => {
    for (const layout of ["stack", "inline", "detail"] as const) {
      const html = await renderPair({
        payerName: "云南建工集团有限公司",
        payeeName: "云南昆钢建材供应链股份有限公司昆明分公司",
        payerLabel: "甲方",
        payeeLabel: "乙方",
        payeeSubtext: "尾号 6789",
        layout
      });
      expect(html).toContain(`jg-party-pair--${layout}`);
      expect(html).toContain(`data-layout="${layout}"`);
      expect(html).toContain('data-party-role="payer"');
      expect(html).toContain('data-party-role="payee"');
      expect(html).toContain("甲方");
      expect(html).toContain("云南建工集团有限公司");
      expect(html).toContain("乙方");
      expect(html).toContain("云南昆钢建材供应链股份有限公司昆明分公司");
      expect(html).toContain("尾号 6789");
      // Both sides share the exact same primary name class
      const nameMatches = html.match(/class="jg-party-pair__name"/g) ?? [];
      expect(nameMatches).toHaveLength(2);
      expect(html).not.toContain("→");
      expect(html).not.toContain("<t-tag");
    }
  });

  it("renders single-line emptyText when both sides are empty or dash placeholders", async () => {
    const htmlDefault = await renderPair({
      payerName: "—",
      payeeName: "-"
    });
    expect(htmlDefault).toContain('data-testid="jg-party-pair-empty"');
    expect(htmlDefault).toContain("—");
    expect(htmlDefault).not.toContain('data-party-role="payer"');
    expect(htmlDefault).not.toContain('data-party-role="payee"');

    const htmlCustom = await renderPair({
      payerName: "",
      payeeName: null,
      emptyText: "暂无双方信息"
    });
    expect(htmlCustom).toContain("暂无双方信息");
  });

  it("renders valid side(s) clearly when only one side is present or when payerName is 待确定", async () => {
    const onlyPayee = await renderPair({
      payerName: "—",
      payeeName: "顺丰速运有限公司"
    });
    expect(onlyPayee).not.toContain('data-party-role="payer"');
    expect(onlyPayee).toContain('data-party-role="payee"');
    expect(onlyPayee).toContain("收款方");
    expect(onlyPayee).toContain("顺丰速运有限公司");

    const pendingPayer = await renderPair({
      payerName: "待确定",
      payeeName: "云南钢材供应有限公司",
      payerLabel: "付款方",
      payeeLabel: "收款方"
    });
    expect(pendingPayer).toContain('data-party-role="payer"');
    expect(pendingPayer).toContain("付款方");
    expect(pendingPayer).toContain("待确定");
    expect(pendingPayer).toContain('data-party-role="payee"');
    expect(pendingPayer).toContain("收款方");
    expect(pendingPayer).toContain("云南钢材供应有限公司");
  });

  it("enforces visual iron rules: primary ink + medium weight on both sides, 12px tertiary role labels, natural wrap, zero tags/arrows/shadows/hardcoded colors", () => {
    const source = readFileSync(new URL("./JgPartyPair.vue", import.meta.url), "utf8");
    const template = source.match(/<template[^>]*>([\s\S]*?)<\/template>/i)?.[1] ?? "";
    const style = source.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";

    expect(template).not.toMatch(/<t-tag\b/i);
    expect(template).not.toContain("→");
    expect(style).not.toMatch(/box-shadow\s*:/i);
    expect(style).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(style).not.toMatch(/\brgba?\s*\(/i);
    expect(style).toContain("color: var(--jg-color-text-primary);");
    expect(style).toContain("font-weight: var(--jg-font-weight-medium);");
    expect(style).toContain("overflow-wrap: anywhere;");
    expect(style).toContain("color: var(--jg-color-text-tertiary);");
    expect(style).toContain("font-size: var(--jg-font-size-meta);");
  });
});
