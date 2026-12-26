import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const pagesRoot = resolve(__dirname, "..");

function readPage(relPath: string): string {
  return readFileSync(resolve(pagesRoot, relPath), "utf8");
}

function listVueFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listVueFiles(fullPath));
    } else if (entry.name.endsWith(".vue")) {
      out.push(fullPath);
    }
  }
  return out.sort();
}

describe("Wave 3B remaining 9 pages money inputs converged to <JgMoneyInput>", () => {
  const migratedFiles = [
    { path: "expense-claims/components/ExpenseClaimLineEditor.vue", count: 1, maxDecimals: 4 },
    { path: "general-procurement/components/GeneralProcurementRequestGrid.vue", count: 2, maxDecimals: 4 },
    { path: "spot-procurement/SpotProcurementDetailPage.vue", count: 1, maxDecimals: 4 },
    { path: "spot-procurement/SpotProcurementPaymentDetailPage.vue", count: 1, maxDecimals: 2 },
    { path: "spot-procurement/components/PaymentApplicationStepper.vue", count: 1, maxDecimals: 2 },
    { path: "funds/FundAccountAdvanceReceipt.vue", count: 1, maxDecimals: 4 },
    { path: "projects/components/AffiliateCompanyContractPanel.vue", count: 1, maxDecimals: 2 },
    { path: "projects/components/ConstructionEnterprisePaidDrawer.vue", count: 1, maxDecimals: 2 },
    { path: "projects/components/ProjectFinancingQuotaPanel.vue", count: 1, maxDecimals: 2 }
  ] as const;

  it("uses <JgMoneyInput> with explicit unit and decimal precision across all 9 files (10 fields)", () => {
    let totalCount = 0;
    for (const item of migratedFiles) {
      const source = readPage(item.path);
      const matches = source.match(/<JgMoneyInput\b/g) ?? [];
      expect(matches.length, `${item.path} JgMoneyInput count`).toBe(item.count);
      totalCount += matches.length;
      expect(source, `${item.path} explicit unit="yuan"`).toContain('unit="yuan"');
      if (item.maxDecimals === 4) {
        expect(source, `${item.path} preserves 4-decimal precision`).toContain(':max-decimals="4"');
      }
      expect(source, `${item.path} has zero unsafe ¥\${ concat`).not.toMatch(/[¥￥]\s*\$\{/);
      expect(source, `${item.path} has zero deprecated word-break: break-word`).not.toMatch(
        /word-break\s*:\s*break-word\b/i
      );
      expect(source, `${item.path} has zero half-width (元)`).not.toContain("(元)");
    }
    expect(totalCount).toBe(10);
  });

  it("keeps non-money inputs (quantity, receipt count, tax rate) and readonly refund display untouched", () => {
    const expenseEditor = readPage("expense-claims/components/ExpenseClaimLineEditor.vue");
    expect(expenseEditor).toContain(':value="line.quantity"');
    expect(expenseEditor).toContain(':value="line.receiptCount"');

    const generalGrid = readPage("general-procurement/components/GeneralProcurementRequestGrid.vue");
    expect(generalGrid).toContain(':value="line.quantity ?? \'\'"');

    const stepper = readPage("spot-procurement/components/PaymentApplicationStepper.vue");
    expect(stepper).toContain('v-model="line.paymentQuantity"');
    expect(stepper).toContain('v-model="line.vatRatePercent"');

    const paymentDetail = readPage("spot-procurement/SpotProcurementPaymentDetailPage.vue");
    expect(paymentDetail).toContain(
      '<t-input :value="money(detail.discrepancy.refundExpectedAmountCents)" readonly />'
    );
  });

  it("maintains zero editable bare currency <t-input>/<t-input-number> across apps/web-admin/src/pages (excluding generic NotionBillTable cells)", () => {
    const bareMoneyTagRe =
      /<t-input(?:-number)?\b(?:[^>"']|"[^"]*"|'[^']*')*(?:amountYuan|estimatedTotalAmount|estimatedAmount|unitPrice|legacyAdjustedSupplierBalanceAmountYuan|suffix=["']元["'])(?:[^>"']|"[^"]*"|'[^']*')*\/?>/gi;
    const offenders: string[] = [];

    for (const filePath of listVueFiles(pagesRoot)) {
      const rel = relative(pagesRoot, filePath).replaceAll("\\", "/");
      if (rel === "contracts/workbench/NotionBillTable.vue") continue;
      const source = readFileSync(filePath, "utf8");
      const tpl = source.match(/<template[^>]*>([\s\S]*)<\/template>/i)?.[1] ?? "";
      for (const match of tpl.matchAll(bareMoneyTagRe)) {
        if (/\breadonly\b/i.test(match[0])) continue;
        offenders.push(`${rel}: ${match[0].replace(/\s+/g, " ")}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
