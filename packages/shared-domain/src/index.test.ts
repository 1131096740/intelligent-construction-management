import { describe, expect, it } from "vitest";
import {
  BANK_FEE_CATEGORIES,
  buildContributorKey,
  contractInvoiceTypeLabel,
  isContractBillCustomColumn,
  normalizeContributorName,
  normalizeTaxRatePercent,
  OPERATING_FACT_KINDS,
  OPERATING_SUBJECT_KINDS,
  planBankFeeSourceAllocations,
  PRIMARY_COST_CATEGORY_CODES,
  projectContributorRollingPrincipal
} from "./index";

describe("shared-domain public entry", () => {
  it("exports contract tax fact helpers used by production bundles", () => {
    expect(normalizeTaxRatePercent("13.00")).toBe("13");
    expect(contractInvoiceTypeLabel("vat_special")).toBe("增值税专用发票");
    expect(isContractBillCustomColumn("brand")).toBe(true);
  });

  it("exports project operating contracts from the public package entry", () => {
    expect(OPERATING_FACT_KINDS).toContain("owner_payment");
    expect(OPERATING_SUBJECT_KINDS).toContain("wage_external_creditor");
    expect(PRIMARY_COST_CATEGORY_CODES).toHaveLength(8);
  });

  it("exports contributor rolling principal helpers from the public package entry", () => {
    expect(normalizeContributorName("  张\u3000三  ")).toBe("张 三");
    expect(buildContributorKey({ contributorKind: "person", contributorName: "李\u3000四" })).toBe("person:李 四");
    expect(typeof projectContributorRollingPrincipal).toBe("function");
  });

  it("exports bank fee planner and categories from the public package entry", () => {
    expect(BANK_FEE_CATEGORIES).toContain("transfer_fee");
    const planned = planBankFeeSourceAllocations({
      entryMode: "standalone",
      feeCents: 1500n,
      availableBalanceYuan: "50.0000",
      sources: [
        {
          id: "b1",
          lineNo: 1,
          amountYuan: "50.0000",
          sourceStatus: "known",
          sourceName: "公司日常户",
          projectStatus: "company_daily",
          projectId: null
        }
      ]
    });
    expect(planned.allocations[0]?.amountYuan).toBe("15.0000");
  });
});
