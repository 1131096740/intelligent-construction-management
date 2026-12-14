import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("公司银行扣费全屏工作页结构与规范守卫（#790）", () => {
  const pages = ["./BankFeeFormPage.vue", "./BankFeeDetailPage.vue"];

  it("新建/修改/详情页采用全屏 JgActionPageShell，零抽屉、不直调 fetch、不写 localStorage 且不含违禁词", () => {
    for (const file of pages) {
      const source = read(file);
      expect(source).toContain("JgActionPageShell");
      expect(source).not.toMatch(/<t-drawer\b/i);
      expect(source).not.toMatch(/<Drawer\b/);
      expect(source).not.toContain("localStorage");
      expect(source).not.toContain("sessionStorage");
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toContain("挂靠");
      expect(source).not.toContain("Forbidden");
      expect(source).not.toMatch(/\bsnapshot\b/i);
      expect(source).not.toMatch(/\bworkflow\b/i);
    }
  });

  it("BankFeeFormPage 复用 useFundAccountOpeningTreatment(deduct)、自动扣减预览+折叠微调及历史补录密码二次确认", () => {
    const formSource = read("./BankFeeFormPage.vue");
    expect(formSource).toContain("useFundAccountOpeningTreatment");
    expect(formSource).toContain('direction: "deduct"');
    expect(formSource).toContain("computeStandaloneBankFeePreview");
    expect(formSource).toContain("manualAdjustOpen");
    expect(formSource).toContain("formatMoneyInputRmbHint");
    expect(formSource).toContain("openingPolicy.requiresPasswordForCreate.value");
    expect(formSource).toContain('autocomplete="off"');
    expect(formSource).toContain("uploadBankFeeEvidenceWithCapability");
    expect(formSource).toContain("registerBankFeeWithCapability");
    expect(formSource).toContain("resubmitBankFeeWithCapability");
  });

  it("BankFeeDetailPage 严格按后端 availableActions 隐藏只读角色写动作，并支持跨更正冲销保护与最新登记版本核对", () => {
    const detailSource = read("./BankFeeDetailPage.vue");
    expect(detailSource).toContain("detail.availableActions.canConfirm");
    expect(detailSource).toContain("detail.availableActions.canReturn");
    expect(detailSource).toContain("detail.availableActions.canResubmit");
    expect(detailSource).toContain("detail.availableActions.canCancel");
    expect(detailSource).toContain("detail.availableActions.canReverse");
    expect(detailSource).toContain("detail.availableActions.reverseBlockedReason");
    expect(detailSource).toContain("fetchFundAccount(detail.value.scopeKey)");
    expect(detailSource).toContain("confirmBankFeeWithCapability");
    expect(detailSource).toContain("returnBankFeeWithCapability");
    expect(detailSource).toContain("cancelBankFeeWithCapability");
    expect(detailSource).toContain("reverseBankFeeWithCapability");
  });
});
