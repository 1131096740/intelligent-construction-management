import { describe, expect, it } from "vitest";
import {
  formatExpenseOwnerDisplay,
  formatExpensePaymentMethodLabel,
  isExpenseProxySubmission,
  normalizeExpensePaymentMethod,
  resolveExpensePayeeDisplay,
  resolveFundsWorkbenchPayeeDisplay,
  resolveFundsWorkbenchPayerDisplay
} from "./expense-payee-display";

describe("expense-payee-display", () => {
  it("resolves payee display by priority: payeeNameSnapshot > payeeAccountNameSnapshot > applicantNameSnapshot > fallback", () => {
    expect(
      resolveExpensePayeeDisplay({
        payeeNameSnapshot: "外部供应商甲",
        payeeAccountNameSnapshot: "供应商户名",
        applicantNameSnapshot: "丁文锦"
      })
    ).toBe("外部供应商甲");

    expect(
      resolveExpensePayeeDisplay({
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: "丁文锦",
        applicantNameSnapshot: "路雪娟"
      })
    ).toBe("丁文锦");

    expect(
      resolveExpensePayeeDisplay({
        payeeNameSnapshot: "   ",
        payeeAccountNameSnapshot: "",
        applicantNameSnapshot: "丁文锦"
      })
    ).toBe("丁文锦");

    expect(
      resolveExpensePayeeDisplay(
        {
          payeeNameSnapshot: null,
          payeeAccountNameSnapshot: null,
          applicantNameSnapshot: null
        },
        "待核对"
      )
    ).toBe("待核对");

    expect(resolveExpensePayeeDisplay(null)).toBe("未填写");
  });

  it("resolves funds workbench payee display from effectivePayeeName before payeeName", () => {
    expect(
      resolveFundsWorkbenchPayeeDisplay({
        effectivePayeeName: "丁文锦",
        payeeName: null
      })
    ).toBe("丁文锦");

    expect(
      resolveFundsWorkbenchPayeeDisplay({
        effectivePayeeName: null,
        payeeName: "宏盛建材"
      })
    ).toBe("宏盛建材");

    expect(
      resolveFundsWorkbenchPayeeDisplay({
        effectivePayeeName: " ",
        payeeName: null
      })
    ).toBe("未登记");
  });

  it("formats payment method labels and proxy owner display", () => {
    expect(formatExpensePaymentMethodLabel("bank_transfer")).toBe("银行转账");
    expect(formatExpensePaymentMethodLabel("cash")).toBe("现金");
    expect(formatExpensePaymentMethodLabel("wechat")).toBe("微信");
    expect(formatExpensePaymentMethodLabel("alipay")).toBe("支付宝");
    expect(formatExpensePaymentMethodLabel("对公转账")).toBe("对公转账");
    expect(formatExpensePaymentMethodLabel("wire_transfer")).toBe("其他方式");
    expect(formatExpensePaymentMethodLabel("creditCard")).toBe("其他方式");
    expect(formatExpensePaymentMethodLabel(null)).toBe("未填写");

    expect(isExpenseProxySubmission("丁文锦", "路雪娟")).toBe(true);
    expect(isExpenseProxySubmission("丁文锦", "丁文锦")).toBe(false);
    expect(formatExpenseOwnerDisplay("丁文锦", "路雪娟")).toBe("丁文锦（路雪娟代办）");
    expect(formatExpenseOwnerDisplay("丁文锦", "丁文锦")).toBe("丁文锦");
    expect(formatExpenseOwnerDisplay("", "路雪娟")).toBe("路雪娟");
  });

  it("normalizes legacy Chinese payment methods to canonical enum values and resolves payer fallback", () => {
    expect(normalizeExpensePaymentMethod("bank_transfer")).toBe("bank_transfer");
    expect(normalizeExpensePaymentMethod("银行转账")).toBe("bank_transfer");
    expect(normalizeExpensePaymentMethod("微信收款")).toBe("wechat");
    expect(normalizeExpensePaymentMethod("微信")).toBe("wechat");
    expect(normalizeExpensePaymentMethod("支付宝收款")).toBe("alipay");
    expect(normalizeExpensePaymentMethod("现金收款")).toBe("cash");
    expect(normalizeExpensePaymentMethod("现金")).toBe("cash");
    expect(normalizeExpensePaymentMethod(null)).toBe("bank_transfer");
    expect(normalizeExpensePaymentMethod("  ")).toBe("bank_transfer");

    expect(resolveFundsWorkbenchPayerDisplay({ payerName: "外部发包方公司" })).toBe("外部发包方公司");
    expect(resolveFundsWorkbenchPayerDisplay({ payerName: "   " })).toBe("来源单据补全");
    expect(resolveFundsWorkbenchPayerDisplay({ payerName: null })).toBe("来源单据补全");
  });
});
