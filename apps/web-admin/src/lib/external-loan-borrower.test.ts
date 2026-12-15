import { describe, expect, it } from "vitest";
import type { ExternalLoanBorrowerOption } from "../api/expense-claim.api";
import {
  buildExternalLoanBorrowerAutoCompleteOptions,
  computeExternalLoanOffsetPreview,
  filterExternalLoanBorrowerOption,
  findExternalLoanBorrowerByName,
  findSameNameSystemUser,
  formatExternalLoanBorrowerOptionLabel,
  maskBorrowerPhone
} from "./external-loan-borrower";

const sampleBorrowers: ExternalLoanBorrowerOption[] = [
  {
    borrowerKey: "external:张三",
    name: "张三",
    phone: "13800138000",
    totalBalanceAmountCents: "200000",
    scopes: [
      {
        scopeKey: "project:proj-1",
        projectId: "proj-1",
        companyEntityId: null,
        balanceAmountCents: "150000",
        reservedOffsetAmountCents: "30000",
        availableOffsetAmountCents: "120000"
      },
      {
        scopeKey: "general",
        projectId: null,
        companyEntityId: null,
        balanceAmountCents: "50000",
        reservedOffsetAmountCents: "0",
        availableOffsetAmountCents: "50000"
      }
    ]
  },
  {
    borrowerKey: "external:李四",
    name: "李四",
    phone: null,
    totalBalanceAmountCents: "0",
    scopes: []
  }
];

describe("external-loan-borrower helpers", () => {
  it("formats phone masking and autocomplete labels clearly", () => {
    expect(maskBorrowerPhone("13800138000")).toBe("138****8000");
    expect(maskBorrowerPhone("028-88886666")).toBe("028-88886666");
    expect(maskBorrowerPhone(null)).toBe("");

    expect(formatExternalLoanBorrowerOptionLabel(sampleBorrowers[0]!)).toBe(
      "张三（138****8000 · 未清备用金 ¥2,000.00）"
    );
    expect(formatExternalLoanBorrowerOptionLabel(sampleBorrowers[1]!)).toBe("李四");
  });

  it("filters autocomplete options by name or phone number", () => {
    const options = buildExternalLoanBorrowerAutoCompleteOptions(sampleBorrowers);
    expect(options).toHaveLength(2);
    expect(options[0]!.text).toBe("张三");
    expect(filterExternalLoanBorrowerOption("13800138", options[0]!)).toBe(true);
    expect(filterExternalLoanBorrowerOption("13800138", options[1]!)).toBe(false);
    expect(filterExternalLoanBorrowerOption("  李四 ", options[1]!)).toBe(true);
  });

  it("matches external borrower and same-name system user with normalized whitespace", () => {
    expect(findExternalLoanBorrowerByName(sampleBorrowers, "  张\u3000三 ")?.borrowerKey).toBe(
      undefined
    );
    expect(findExternalLoanBorrowerByName(sampleBorrowers, "  张三  ")?.borrowerKey).toBe(
      "external:张三"
    );

    const matchedUser = findSameNameSystemUser(
      [
        { id: "u-1", name: "王 五" },
        { id: "u-2", name: "赵六" }
      ],
      "王\u3000五"
    );
    expect(matchedUser).toEqual({ id: "u-1", name: "王 五" });
    expect(findSameNameSystemUser([{ id: "u-1", name: "王五" }], "   ")).toBeNull();
  });

  it("computes live reimbursement auto-offset preview per scope (project vs general/company)", () => {
    const projectPreview = computeExternalLoanOffsetPreview({
      borrowers: sampleBorrowers,
      externalName: "张三",
      projectId: "proj-1",
      companyEntityId: "comp-1",
      requestedAmountYuan: "1500.00"
    });
    expect(projectPreview).toEqual({
      borrowerName: "张三",
      availableOffsetAmountCents: "120000",
      requestedAmountCents: "150000",
      estimatedOffsetAmountCents: "120000",
      estimatedPayableAmountCents: "30000"
    });

    const generalPreviewNoAmount = computeExternalLoanOffsetPreview({
      borrowers: sampleBorrowers,
      externalName: "张三",
      projectId: "",
      companyEntityId: "comp-1",
      requestedAmountYuan: null
    });
    expect(generalPreviewNoAmount).toEqual({
      borrowerName: "张三",
      availableOffsetAmountCents: "50000",
      requestedAmountCents: null,
      estimatedOffsetAmountCents: "0",
      estimatedPayableAmountCents: "0"
    });

    const unmatchedScope = computeExternalLoanOffsetPreview({
      borrowers: sampleBorrowers,
      externalName: "张三",
      projectId: "proj-other",
      companyEntityId: "comp-1",
      requestedAmountYuan: "100.00"
    });
    expect(unmatchedScope).toBeNull();
  });
});
