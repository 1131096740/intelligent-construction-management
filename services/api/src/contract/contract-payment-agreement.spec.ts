import {
  normalizePaymentAgreementText,
  resolveContractPaymentAgreementText
} from "./contract-payment-agreement";

describe("contract payment agreement helpers", () => {
  it("normalizes blank and missing text to null and trims non-empty text", () => {
    expect(normalizePaymentAgreementText(undefined)).toBeNull();
    expect(normalizePaymentAgreementText(null)).toBeNull();
    expect(normalizePaymentAgreementText("")).toBeNull();
    expect(normalizePaymentAgreementText("   \n\t  ")).toBeNull();
    expect(normalizePaymentAgreementText("  按月结算后30天内付款  ")).toBe(
      "按月结算后30天内付款"
    );
  });

  it("prefers ContractVersion.paymentAgreementText over PaymentTermsVersion.originalText", () => {
    expect(
      resolveContractPaymentAgreementText(
        { paymentAgreementText: "按版本付款约定支付" },
        { originalText: "旧条款付款约定" }
      )
    ).toBe("按版本付款约定支付");
  });

  it("falls back to PaymentTermsVersion.originalText when ContractVersion.paymentAgreementText is null or blank", () => {
    expect(
      resolveContractPaymentAgreementText(
        { paymentAgreementText: null },
        { originalText: "按合同约定付款" }
      )
    ).toBe("按合同约定付款");
    expect(
      resolveContractPaymentAgreementText(
        { paymentAgreementText: "   " },
        { originalText: "按合同约定付款" }
      )
    ).toBe("按合同约定付款");
    expect(
      resolveContractPaymentAgreementText(
        undefined,
        { originalText: "按合同约定付款" }
      )
    ).toBe("按合同约定付款");
  });

  it("returns null when both sources are empty or missing", () => {
    expect(
      resolveContractPaymentAgreementText(
        { paymentAgreementText: "" },
        { originalText: "  " }
      )
    ).toBeNull();
    expect(resolveContractPaymentAgreementText(null, null)).toBeNull();
  });
});
