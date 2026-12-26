import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseJgMoneyInput } from "../../components/jg-money-input.config";

const pagesRoot = resolve(__dirname, "..");

function readPage(relPath: string): string {
  return readFileSync(resolve(pagesRoot, relPath), "utf8");
}

describe("Wave 2E core domain money inputs converged to <JgMoneyInput>", () => {
  const migratedFiles = [
    { path: "contracts/ContractLegacyDebtOffsetFormPage.vue", count: 1, maxDecimals: 2, signed: false },
    { path: "contracts/ContractTakeoverPage.vue", count: 3, maxDecimals: 2, signed: false },
    { path: "contracts/ExternalContractCreatePage.vue", count: 2, maxDecimals: 2, signed: false },
    { path: "contracts/SignedContractChanges.vue", count: 2, maxDecimals: 4, signed: true },
    { path: "contracts/components/SimpleTakeoverOpeningPaidCorrectionPanel.vue", count: 1, maxDecimals: 2, signed: false },
    { path: "settlements/SignedContractSettlementPage.vue", count: 4, maxDecimals: 4, signed: true },
    { path: "settlements/components/SettlementRecoveryLedgerPanel.vue", count: 1, maxDecimals: 2, signed: false },
    { path: "payments/RegisteredPaymentExecutionPanel.vue", count: 2, maxDecimals: 2, signed: false },
    { path: "payments/components/PaymentOutboundLoanOffsetSection.vue", count: 1, maxDecimals: 2, signed: false },
    { path: "loan-ledger/LoanBilateralOffsetFormPage.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/OutboundLoanBackfillFormPage.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/OutboundLoanRepaymentFormPage.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/OutboundLoanWriteOffDetailPage.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/components/OutboundLoanDisbursementPanel.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/components/OutboundLoanWriteOffModal.vue", count: 1, maxDecimals: 4, signed: false }
  ] as const;

  it("uses <JgMoneyInput> with explicit unit, decimal precision, and signedness across all 15 migrated pages (23 fields)", () => {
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
      if (item.signed) {
        expect(source, `${item.path} allows negative reversals/deltas`).toMatch(/<JgMoneyInput[\s\S]*?\bsigned\b/);
      }
    }
    expect(totalCount).toBe(23);
  });

  it("keeps non-money fields (tax rates, codes, passwords) as plain <t-input> and removes manual unsafe currency concat", () => {
    const extCreate = readPage("contracts/ExternalContractCreatePage.vue");
    expect(extCreate).toContain('<t-input v-model="taxRatePercent"');

    const taxFacts = readPage("contracts/EffectiveContractTaxFacts.vue");
    expect(taxFacts).not.toContain("<JgMoneyInput");
    expect(taxFacts).toContain('v-model="taxRate"');

    for (const cleanedFile of [
      "contracts/ContractLegacyDebtOffsetFormPage.vue",
      "settlements/components/SettlementRecoveryLedgerPanel.vue",
      "payments/RegisteredPaymentExecutionPanel.vue",
      "payments/components/PaymentOutboundLoanOffsetSection.vue"
    ]) {
      const source = readPage(cleanedFile);
      expect(source, `${cleanedFile} should have zero unsafe ¥\${ concat`).not.toMatch(/[¥￥]\s*\$\{/);
    }
  });

  it("accepts 4-decimal signed/unsigned inputs and 2-decimal unformatted pastes cleanly via parseJgMoneyInput", () => {
    const signed4 = parseJgMoneyInput("-12,345.6789", {
      unit: "yuan",
      maxDecimals: 4,
      signed: true,
      required: true
    });
    expect(signed4.valid).toBe(true);
    expect(signed4.emittedValue).toBe("-12345.6789");

    const trailing4 = parseJgMoneyInput("5000.0000", {
      unit: "yuan",
      maxDecimals: 4,
      signed: false,
      required: true
    });
    expect(trailing4.valid).toBe(true);
    expect(trailing4.emittedValue).toBe("5000.0000");

    const unsigned2RejectsNegative = parseJgMoneyInput("-100.00", {
      unit: "yuan",
      maxDecimals: 2,
      signed: false,
      required: true
    });
    expect(unsigned2RejectsNegative.valid).toBe(false);
  });
});
