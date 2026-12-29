import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("Channel 1: ContractLegacyDebtOffset pages, contract detail strip, and routes", () => {
  it("ContractLegacyDebtOffsetListPage renders total offset summary, supplier & legacy-project breakdowns, and create entry", () => {
    const code = readSrc("pages/contracts/ContractLegacyDebtOffsetListPage.vue");
    expect(code).toContain("jg-responsive-ledger");
    expect(code).toContain("老项目旧欠抵扣汇总台账");
    expect(code).toContain("bySupplier");
    expect(code).toContain("byLegacyProject");
    expect(code).toContain("legacy-offset-create-btn");
    expect(code).toContain("fetchContractLegacyDebtOffsets");
  });

  it("ContractLegacyDebtOffsetFormPage supports inside/outside contract selection, anti-negative quota alert, and finance_director password confirmation", () => {
    const code = readSrc("pages/contracts/ContractLegacyDebtOffsetFormPage.vue");
    expect(code).toContain("JgActionPageShell");
    expect(code).toContain("inside_contract");
    expect(code).toContain("outside_contract");
    expect(code).toContain("remainingOffsettableYuan");
    expect(code).toContain("directConfirmRequiresPassword");
    expect(code).toContain("legacy-offset-password-input");
    expect(code).toContain("JgFileUploader");
    expect(code).not.toContain("DurableFilePicker");
    expect(code).toContain("unsavedGuard.markSubmitted()");
  });

  it("ContractLegacyDebtOffsetDetailPage provides finance_director review/return, creator resubmit/cancel, and password-confirmed reversal", () => {
    const code = readSrc("pages/contracts/ContractLegacyDebtOffsetDetailPage.vue");
    expect(code).toContain("confirmContractLegacyDebtOffset");
    expect(code).toContain("returnContractLegacyDebtOffset");
    expect(code).toContain("cancelContractLegacyDebtOffset");
    expect(code).toContain("reverseContractLegacyDebtOffset");
    expect(code).toContain("confirmationPassword");
    expect(code).toContain("三不改一精准");
  });

  it("ContractDetailPage shows paper settled − legacy debt offset = true project cost strip and quick create button", () => {
    const code = readSrc("pages/contracts/ContractDetailPage.vue");
    expect(code).toContain("fetchContractLegacyDebtOffsetSummary");
    expect(code).toContain("纸面已结");
    expect(code).toContain("抵扣老项目旧欠");
    expect(code).toContain("本项目真实成本");
    expect(code).toContain("/合同管理/老项目旧欠抵扣/新建");
  });

  it("ContractListPage shows pending legacy debt offset reminder banner and entry to summary ledger", () => {
    const code = readSrc("pages/contracts/ContractListPage.vue");
    expect(code).toContain("fetchContractLegacyDebtOffsets");
    expect(code).toContain("/合同管理/老项目旧欠抵扣");
    expect(code).toContain('hasNavigationEntryAccess("contract_legacy_debt_offset"');
    expect(code).toContain('v-if="canAccessLegacyDebtOffsets"');
    expect(code).toContain("if (canAccessLegacyDebtOffsets.value)");
  });

  it("registers all Channel 1 routes in route-records.ts", () => {
    const routes = readSrc("routes/route-records.ts");
    expect(routes).toContain("合同管理/老项目旧欠抵扣");
    expect(routes).toContain("合同管理/老项目旧欠抵扣/新建");
    expect(routes).toContain("合同管理/老项目旧欠抵扣/:id");
    expect(routes).toContain("合同管理/老项目旧欠抵扣/:id/修改");
  });
});
