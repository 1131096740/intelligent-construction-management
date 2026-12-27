import {
  buildPaymentSummaryTags,
  buildSummaryTags,
  formatContractChangeTag,
  formatContractInvoiceTaxTag,
  formatContractSummary,
  formatContractTypeShortLabel,
  formatExternalContractSummary,
  formatGeneralProcurementCategoryLabel,
  formatGeneralProcurementSummary,
  formatPaymentLedgerSourceLabel,
  formatSpotPaymentSummary,
  formatTaxRateBpsTag,
  summarizeExpenseClaimLines,
  summarizeSpotPaymentInvoiceTag,
  summarizeSpotProcurementVersionInvoiceTag
} from "./document-summary-metadata";

describe("document-summary-metadata", () => {
  it("clips summaryTags to 14 chars, deduplicates, and caps at 4 items", () => {
    expect(
      buildSummaryTags([
        "  表内  ",
        "表内",
        null,
        undefined,
        "",
        "材料采购",
        "这是一个超过十四个汉字长度的非常长的费用类别名称",
        "专票 13%",
        "第五项应截断"
      ])
    ).toEqual([
      "表内",
      "材料采购",
      "这是一个超过十四个汉字长度…",
      "专票 13%"
    ]);
    expect(buildSummaryTags([null, "", "   "])).toBeUndefined();
  });

  it("formats contract types, change tags, summaries, and tax tags", () => {
    expect(formatContractTypeShortLabel("material_purchase")).toBe("材料采购");
    expect(formatContractTypeShortLabel("equipment_rental")).toBe("设备租赁");
    expect(formatContractTypeShortLabel("labor_subcontract")).toBe("劳务分包");
    expect(formatContractTypeShortLabel("professional_subcontract")).toBe("专业分包");
    expect(formatContractTypeShortLabel("other", "direct_payment")).toBe("直接付款合同");
    expect(formatContractTypeShortLabel(null)).toBeNull();

    expect(formatContractChangeTag("original")).toBe("新签");
    expect(formatContractChangeTag("change", "increase")).toBe("重大变更·调增");
    expect(formatContractChangeTag("change", "decrease")).toBe("重大变更·调减");
    expect(formatContractChangeTag("supplement")).toBe("补充协议");

    expect(formatContractSummary("钢筋采购合同", "original", null, "ignored")).toBe("钢筋采购合同");
    expect(formatContractSummary("钢筋采购合同", "change", "increase", "主楼增项")).toBe(
      "【变更·调增】钢筋采购合同 · 主楼增项"
    );
    expect(formatContractSummary("钢筋采购合同", "supplement", null, "补充工期约定")).toBe(
      "【补充协议】钢筋采购合同 · 补充工期约定"
    );

    expect(formatContractInvoiceTaxTag("vat_special", "13.000000")).toBe("专票 13%");
    expect(formatContractInvoiceTaxTag("vat_general", "3.50")).toBe("普票 3.5%");
    expect(formatContractInvoiceTaxTag("vat_general", null)).toBe("普票");
    expect(formatTaxRateBpsTag(1300)).toBe("税率 13%");
    expect(formatTaxRateBpsTag(350)).toBe("税率 3.5%");
    expect(formatTaxRateBpsTag(0)).toBeNull();
  });

  it("formats external contract, general procurement, and spot payment summaries without duplication", () => {
    expect(formatExternalContractSummary("钢筋表外合同", "二期主楼钢筋供货")).toBe(
      "钢筋表外合同 · 二期主楼钢筋供货"
    );
    expect(formatExternalContractSummary("钢筋表外合同", "钢筋表外合同")).toBe("钢筋表外合同");

    expect(
      formatGeneralProcurementSummary("季度办公补货", [
        { name: "A4打印纸" },
        { name: "签字笔" },
        { name: "文件夹" }
      ])
    ).toBe("季度办公补货 · A4打印纸、签字笔等3项");
    expect(formatGeneralProcurementCategoryLabel("office_supplies")).toBe("办公用品");

    expect(formatSpotPaymentSummary("沥青、碎石", "路面抢修", "建材商行", "LXFK-01")).toBe(
      "沥青、碎石 · 路面抢修"
    );
    expect(formatSpotPaymentSummary(null, null, "建材商行", "LXFK-01")).toBe(
      "零星材料付款（建材商行）"
    );
  });

  it("summarizes spot procurement and expense claim invoice conditions accurately", () => {
    expect(
      summarizeSpotProcurementVersionInvoiceTag([
        { invoiceType: "vat_special", vatRateLabelSnapshot: "13%" },
        { invoiceType: "vat_special", vatRateLabelSnapshot: "13%" }
      ])
    ).toBe("专票 13%");
    expect(
      summarizeSpotPaymentInvoiceTag([
        { expectedInvoiceCondition: "vat_special", vatRateLabelSnapshot: "13%" },
        { expectedInvoiceCondition: "no_invoice", vatRateLabelSnapshot: null }
      ])
    ).toBe("混合票据");
    expect(
      summarizeSpotPaymentInvoiceTag([
        { expectedInvoiceCondition: "no_invoice", vatRateLabelSnapshot: null }
      ])
    ).toBe("无票");

    expect(
      summarizeExpenseClaimLines([
        { evidenceType: "invoice", receiptCount: 2, expenseCategory: "差旅费" },
        { evidenceType: "invoice", receiptCount: 1, expenseCategory: "交通费" }
      ])
    ).toEqual({ invoiceSummary: "有发票（3张）", primaryCategory: "差旅费" });

    expect(
      summarizeExpenseClaimLines([
        { evidenceType: "invoice", receiptCount: 1, expenseCategory: "procurement_office_supplies" },
        { evidenceType: "none", receiptCount: 0, expenseCategory: "其他" }
      ])
    ).toEqual({ invoiceSummary: "含无票明细", primaryCategory: "办公用品" });

    expect(
      summarizeExpenseClaimLines([
        { evidenceType: "none", receiptCount: 0, expenseCategory: "现场杂费" }
      ])
    ).toEqual({ invoiceSummary: "无发票", primaryCategory: "现场杂费" });
  });

  it("builds concise payment summary tags and payment ledger source labels", () => {
    expect(
      buildPaymentSummaryTags({
        sourceType: "settlement",
        signingSubjectType: "our_company",
        contractTypeKey: "material_purchase",
        order: "nature_first"
      })
    ).toEqual(["结算付款", "表内", "材料采购"]);
    expect(
      buildPaymentSummaryTags({
        sourceType: "affiliate_direct_payment",
        paymentSubjectType: "affiliate",
        contractTypeKey: "labor_subcontract",
        order: "nature_first"
      })
    ).toEqual(["表外直付", "劳务分包"]);
    expect(formatPaymentLedgerSourceLabel("contract_advance")).toBe("合同预付款");
    expect(formatPaymentLedgerSourceLabel("contract_due")).toBe("按合同约定直付");
    expect(formatPaymentLedgerSourceLabel("affiliate_settlement_fact")).toBe("表外结算付款");
    expect(formatPaymentLedgerSourceLabel("affiliate_direct_payment")).toBe("表外直接付款");
    expect(formatPaymentLedgerSourceLabel("historical_takeover")).toBe("历史接管期初");
  });
});
