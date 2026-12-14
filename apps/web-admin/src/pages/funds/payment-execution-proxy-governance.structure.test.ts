import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readSrc = (relativeFromFunds: string) =>
  readFileSync(new URL(relativeFromFunds, import.meta.url), "utf8");

describe("Whole-site 6 payment execution chains — director proxy & account gating", () => {
  const surfaces = [
    { name: "CompanyTransferPage", path: "../fund-movements/CompanyTransferPage.vue" },
    { name: "RegisteredPaymentExecutionPanel", path: "../payments/RegisteredPaymentExecutionPanel.vue" },
    { name: "PaymentDetailPage", path: "../payments/PaymentDetailPage.vue" },
    { name: "TemporaryContractAdvanceDetailPage", path: "../temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue" },
    { name: "FundPrincipalReturns", path: "./FundPrincipalReturns.vue" },
    { name: "ExpenseClaimPaymentExecutionForm", path: "../expense-claims/components/ExpenseClaimPaymentExecutionForm.vue" },
    { name: "ExpenseClaimLoanFundsPanel", path: "../expense-claims/components/ExpenseClaimLoanFundsPanel.vue" },
    { name: "ExpenseClaimBatchPaymentPage", path: "./ExpenseClaimBatchPaymentPage.vue" },
    { name: "SpotProcurementPaymentDetailPage", path: "../spot-procurement/SpotProcurementPaymentDetailPage.vue" }
  ];

  it("mounts shared DirectorProxyPaymentField across all 6 execution surfaces", () => {
    for (const surface of surfaces) {
      const source = readSrc(surface.path);
      expect(source, `${surface.name} should mount DirectorProxyPaymentField`).toContain(
        "<DirectorProxyPaymentField"
      );
    }
  });

  it("passes directorProxyReason on all 6 execution API payloads and enforces role helper gating", () => {
    const apiFiles = [
      "../../api/company-transfer.api.ts",
      "../../api/registered-payment-execution.api.ts",
      "../../api/core-flow-read.types.ts",
      "../../api/temporary-contract-advance.api.ts",
      "../../api/fund-principal-return.api.ts",
      "../../api/expense-claim.api.ts",
      "../../api/spot-procurement.api.ts"
    ];
    for (const file of apiFiles) {
      const source = readSrc(file);
      expect(source, `${file} should declare directorProxyReason`).toContain("directorProxyReason?: string");
    }

    const gatedPages = [
      "../payments/RegisteredPaymentExecutionPanel.vue",
      "./FundPrincipalReturns.vue",
      "../expense-claims/ExpenseClaimDetailPage.vue",
      "../expense-claims/components/ExpenseClaimLoanFundsPanel.vue",
      "./ExpenseClaimBatchPaymentPage.vue",
      "../spot-procurement/SpotProcurementPaymentDetailPage.vue",
      "./FundsWorkbenchPage.vue"
    ];
    for (const file of gatedPages) {
      const source = readSrc(file);
      expect(source, `${file} should import shared payment-execution-role helper`).toContain(
        "lib/payment-execution-role"
      );
    }
  });
});
