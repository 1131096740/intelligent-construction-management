import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const page = readFileSync(
  resolve(__dirname, "GlobalInvoiceWorkbenchPage.vue"),
  "utf8"
);

describe("历史全局发票记录只读页", () => {
  it("仅保留历史全局发票与证据修复只读查询，不包含已停用的写入口", () => {
    expect(page).toContain("fetchGlobalInvoiceCapabilities");
    expect(page).toContain("fetchGlobalInvoices");
    expect(page).toContain("fetchGlobalInvoiceEvidenceRepairImpacts");
    expect(page).toContain("旧版全局发票登记与清分分配写入口已停用");
    expect(page).not.toContain("createGlobalInvoice");
    expect(page).not.toContain("allocateGlobalInvoice");
    expect(page).not.toContain("reverseGlobalInvoiceAllocation");
    expect(page).not.toContain("voidGlobalInvoice");
    expect(page).not.toContain("createRedGlobalInvoice");
    expect(page).not.toContain("createReissueGlobalInvoice");
    expect(page).not.toContain("resolveGlobalInvoiceEvidenceRepairImpact");
    expect(page).not.toContain("uploadPrivateFile");
  });

  it("uses server capabilities and design tokens without local role duplication", () => {
    expect(page).not.toMatch(/roleKeys|finance_staff|finance_director/u);
    expect(page).toContain("var(--jg-");
    expect(page).toContain("待修复");
    expect(page).toContain("已解决");
    expect(page).toContain("Boolean(capability.read || capability.create || capability.correct)");
  });
});
