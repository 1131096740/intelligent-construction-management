import type { ContractBusinessOptionReadModel } from "@jiangkong/shared-domain";
import { describe, expect, it } from "vitest";
import {
  buildPaymentCreatePayload,
  contractOptionHint,
  contractOptionLabel,
  findContractOption,
  findPreselectedPaymentContract,
  findSettlementOption,
  toContractSelectOptions,
  toSettlementSelectOptions
} from "./contract-business-options.config";

describe("contract business options configuration", () => {
  it("formats contract options with business-facing labels and disabled reasons", () => {
    const [enabled, disabled] = toContractSelectOptions([contract(), blockedContract()], "payment");

    expect(enabled).toMatchObject({
      label: "HT-001 · 材料采购合同 · 供应商 [需结算]",
      value: "version-1",
      disabled: false,
      hint: "历史接管 · 财务台账 · 已接管 · 已生效 · ¥1,000,000.00"
    });
    expect(disabled).toMatchObject({
      label: "HT-002 · 待确认历史合同 · 供应商 [需结算]",
      value: "version-2",
      disabled: true,
      hint: "历史余额尚未确认，不能发起付款"
    });
    expect(contractOptionLabel(enabled.record)).toBe("HT-001 · 材料采购合同 · 供应商 [需结算]");
    expect(contractOptionHint(enabled.record)).toBe(
      "历史接管 · 财务台账 · 已接管 · 已生效 · ¥1,000,000.00"
    );
    expect(contractOptionHint(enabled.record)).not.toMatch(/[ABC]\s*级/u);
  });

  it("appends [免结算直付] vs [需结算] suffixes based on direct-payment capability and contractTypeKey", () => {
    const otherSettlement: ContractBusinessOptionReadModel = {
      ...contract(),
      contractNo: "HT-010",
      contractName: "绿化维护其他合同",
      contractTypeKey: "other"
    };
    const directByType: ContractBusinessOptionReadModel = {
      ...contract(),
      contractNo: "HT-011",
      contractName: "法务顾问协议",
      contractTypeKey: "general_direct_payment"
    };
    const directByCapability: ContractBusinessOptionReadModel = {
      ...contract(),
      contractNo: "HT-012",
      contractName: "存量直付协议",
      contractTypeKey: "other",
      canApplyContractDirectPayment: true
    };
    const affiliateDirect: ContractBusinessOptionReadModel = {
      ...contract(),
      contractNo: "BW-013",
      contractName: "表外咨询服务协议",
      counterparty: "咨询机构",
      contractTypeKey: "general_direct_payment",
      contractSourceKind: "affiliate_contract_fact",
      affiliateContractFactId: "aff-fact-direct-1"
    };

    const directBySettlementMode: ContractBusinessOptionReadModel = {
      ...contract(),
      contractNo: "HT-014",
      contractName: "历史直付口径协议",
      contractTypeKey: "other",
      settlementMode: "direct_payment"
    };
    const settlementRequiredExplicit: ContractBusinessOptionReadModel = {
      ...contract(),
      contractNo: "HT-015",
      contractName: "明确需结算协议",
      contractTypeKey: "other",
      settlementMode: "settlement_required"
    };

    expect(contractOptionLabel(otherSettlement)).toBe("HT-010 · 绿化维护其他合同 · 供应商 [需结算]");
    expect(contractOptionLabel(directByType)).toBe("HT-011 · 法务顾问协议 · 供应商 [免结算直付]");
    expect(contractOptionLabel(directByCapability)).toBe("HT-012 · 存量直付协议 · 供应商 [免结算直付]");
    expect(contractOptionLabel(directBySettlementMode)).toBe("HT-014 · 历史直付口径协议 · 供应商 [免结算直付]");
    expect(contractOptionLabel(settlementRequiredExplicit)).toBe("HT-015 · 明确需结算协议 · 供应商 [需结算]");
    expect(contractOptionLabel(affiliateDirect)).toBe(
      "[表外 · 施工企业签约] BW-013 · 表外咨询服务协议 · 咨询机构 [免结算直付]"
    );
  });

  it("sorts selectable contract options ahead of disabled options while preserving relative order", () => {
    const disabledFirst: ContractBusinessOptionReadModel = {
      ...blockedContract(),
      contractId: "contract-d1",
      contractVersionId: "version-d1",
      contractNo: "HT-D1",
      canCreateSettlement: false
    };
    const enabledFirst: ContractBusinessOptionReadModel = {
      ...contract(),
      contractId: "contract-e1",
      contractVersionId: "version-e1",
      contractNo: "HT-E1",
      canCreateSettlement: true
    };
    const disabledSecond: ContractBusinessOptionReadModel = {
      ...blockedContract(),
      contractId: "contract-d2",
      contractVersionId: "version-d2",
      contractNo: "HT-D2",
      canCreateSettlement: false
    };
    const enabledSecond: ContractBusinessOptionReadModel = {
      ...contract(),
      contractId: "contract-e2",
      contractVersionId: "version-e2",
      contractNo: "HT-E2",
      canCreateSettlement: true
    };

    const input = [disabledFirst, enabledFirst, disabledSecond, enabledSecond];
    const paymentOptions = toContractSelectOptions(input, "payment");
    expect(paymentOptions.map((option) => option.value)).toEqual([
      "version-e1",
      "version-e2",
      "version-d1",
      "version-d2"
    ]);
    expect(paymentOptions.map((option) => option.disabled)).toEqual([false, false, true, true]);

    const settlementOptions = toContractSelectOptions(input, "settlement");
    expect(settlementOptions.map((option) => option.value)).toEqual([
      "version-e1",
      "version-e2",
      "version-d1",
      "version-d2"
    ]);
    expect(settlementOptions.map((option) => option.disabled)).toEqual([false, false, true, true]);
  });

  it("resolves a preselected payment contract by contractId, contractVersionId, or contractNo", () => {
    const list = [contract(), blockedContract()];
    expect(findPreselectedPaymentContract(list, "contract-1")?.contractId).toBe("contract-1");
    expect(findPreselectedPaymentContract(list, " version-1 ")?.contractId).toBe("contract-1");
    expect(findPreselectedPaymentContract(list, "HT-002")?.contractId).toBe("contract-2");
    expect(findPreselectedPaymentContract(list, "missing-id")).toBeNull();
    expect(findPreselectedPaymentContract(list, "   ")).toBeNull();
  });

  it("formats settlement options and blocks fully paid settlements", () => {
    expect(toSettlementSelectOptions(contract())).toEqual([
      {
        label: "JS-001 · 2026-06 · ¥300,000.00",
        value: "settlement-1",
        disabled: false,
        hint: "审批通过 · 可发起单结算付款",
        record: contract().settlements[0]
      },
      {
        label: "JS-000 · 2026-05 · ¥200,000.00",
        value: "settlement-paid",
        disabled: true,
        hint: "结算未生效或已付款完成",
        record: contract().settlements[1]
      }
    ]);
  });

  it("submits a text-only contract agreement with its preview proof and no stage or settlement", () => {
    const fingerprint = "d".repeat(64);
    expect(buildPaymentCreatePayload(contract(), null, {
      sourceType: "contract_due", requestedAmountYuan: "550.00", code: "FK-TEXT-01",
      textAgreement: { paymentTermsVersionId: "terms-1", fingerprint },
      paymentMatter: " 巡检服务 ", amountCalculationExplanation: " 按已核对工单计价 "
    })).toEqual({
      sourceType: "contract_due", requestedAmountCents: "55000", code: "FK-TEXT-01",
      contractVersionId: "version-1", paymentTermsVersionId: "terms-1", expectedAgreementFingerprint: fingerprint,
      paymentMatter: "巡检服务", amountCalculationExplanation: "按已核对工单计价"
    });
  });

  it("builds payment payloads without requiring user-entered technical ids", () => {
    const selectedContract = findContractOption([contract()], "version-1");
    const selectedSettlement = findSettlementOption(selectedContract, "settlement-1");

    expect(
      buildPaymentCreatePayload(selectedContract, null, {
        sourceType: "contract_due",
        paymentTermsStageId: "stage-due-1",
        code: " FK-001 ",
        requestedAmountYuan: "2500"
      })
    ).toEqual({
      sourceType: "contract_due",
      contractVersionId: "version-1",
      paymentTermsStageId: "stage-due-1",
      code: "FK-001",
      requestedAmountCents: "250000"
    });
    expect(
      buildPaymentCreatePayload(selectedContract, selectedSettlement, {
        sourceType: "settlement",
        code: "FK-002",
        requestedAmountYuan: "999.99"
      })
    ).toEqual({
      sourceType: "settlement",
      settlementId: "settlement-1",
      code: "FK-002",
      requestedAmountCents: "99999"
    });
  });

  it("builds a signed settlement payment payload from the server-selected latest confirmation", () => {
    const selectedContract = findContractOption([contract()], "version-1");

    expect(
      buildPaymentCreatePayload(selectedContract, null, {
        sourceType: "signed_settlement",
        signedSettlementId: " signed-settlement-1 ",
        code: " FK-005 ",
        requestedAmountYuan: "1200"
      })
    ).toEqual({
      sourceType: "signed_settlement",
      signedSettlementId: "signed-settlement-1",
      code: "FK-005",
      requestedAmountCents: "120000"
    });
    expect(() =>
      buildPaymentCreatePayload(selectedContract, null, {
        sourceType: "signed_settlement",
        code: "FK-006",
        requestedAmountYuan: "1"
      })
    ).toThrow("最近确认的已签结算不能为空");
  });

  it("carries the construction-enterprise payment subject from the signed contract", () => {
    const selectedContract = findContractOption(
      [{ ...contract(), paymentSubjectType: "affiliate" }],
      "version-1"
    );

    expect(
      buildPaymentCreatePayload(selectedContract, null, {
        sourceType: "contract_due",
        paymentTermsStageId: "stage-due-1",
        code: "FK-AFFILIATE-001",
        requestedAmountYuan: "2500"
      })
    ).toMatchObject({ paymentSubjectType: "affiliate" });
  });

  it("requires paymentMatter and amountCalculationExplanation for contract_advance (#559)", () => {
    expect(
      buildPaymentCreatePayload(contract(), null, {
        sourceType: "contract_advance",
        code: "FK-YF-001",
        requestedAmountYuan: "200000",
        paymentMatter: "首批材料备料预付款",
        amountCalculationExplanation: "合同总额 100 万 × 20%"
      })
    ).toEqual({
      sourceType: "contract_advance",
      contractVersionId: "version-1",
      code: "FK-YF-001",
      requestedAmountCents: "20000000",
      paymentMatter: "首批材料备料预付款",
      amountCalculationExplanation: "合同总额 100 万 × 20%"
    });

    expect(() =>
      buildPaymentCreatePayload(contract(), null, {
        sourceType: "contract_advance",
        code: "FK-YF-002",
        requestedAmountYuan: "1000",
        paymentMatter: "首批预付款"
      })
    ).toThrow("金额计算说明不能为空");
  });

  it("requires a frozen payment stage for a new contract-due request", () => {
    expect(() =>
      buildPaymentCreatePayload(contract(), null, {
        sourceType: "contract_due",
        code: "FK-004",
        requestedAmountYuan: "1"
      })
    ).toThrow("请选择合同已冻结的付款阶段");
  });

  it("keeps blocked historical contracts out of payment payloads", () => {
    expect(() =>
      buildPaymentCreatePayload(blockedContract(), blockedContract().settlements[0], {
        sourceType: "settlement",
        code: "FK-003",
        requestedAmountYuan: "1"
      })
    ).toThrow("历史余额尚未确认，不能发起付款");
  });

  it("formats off-book affiliate contract facts and builds affiliate settlement and direct payment payloads", () => {
    const affiliateFact: ContractBusinessOptionReadModel = {
      ...contract(),
      contractId: "aff-ledger-1",
      contractVersionId: null,
      contractSourceKind: "affiliate_contract_fact",
      affiliateContractFactId: "aff-fact-1",
      affiliateContractLedgerId: "aff-ledger-1",
      affiliateName: "中建某施工企业",
      affiliateSourceMode: "approved_new_contract",
      paymentSubjectType: "affiliate",
      contractNo: "BW-2026-001",
      contractName: "材料采购合同（表外）",
      counterparty: "钢材供应商",
      sourceLabel: "表外（施工企业签约 · 新签审批）"
    };

    const [option] = toContractSelectOptions([affiliateFact], "payment");
    expect(option.value).toBe("aff-fact-1");
    expect(option.label).toBe("[表外 · 施工企业签约] BW-2026-001 · 材料采购合同（表外） · 钢材供应商 [需结算]");
    expect(findPreselectedPaymentContract([affiliateFact], "aff-fact-1")?.affiliateContractFactId).toBe(
      "aff-fact-1"
    );

    expect(
      buildPaymentCreatePayload(affiliateFact, null, {
        sourceType: "affiliate_settlement_fact",
        affiliateSettlementFactId: "aff-settle-1",
        code: "FK-BW-001",
        requestedAmountYuan: "15000",
        paymentMatter: "表外一期结算款"
      })
    ).toEqual({
      sourceType: "affiliate_settlement_fact",
      paymentSubjectType: "affiliate",
      affiliateContractFactId: "aff-fact-1",
      affiliateSettlementFactId: "aff-settle-1",
      paymentMatter: "表外一期结算款",
      code: "FK-BW-001",
      requestedAmountCents: "1500000"
    });

    expect(
      buildPaymentCreatePayload(affiliateFact, null, {
        sourceType: "affiliate_direct_payment",
        code: "FK-BW-002",
        requestedAmountYuan: "8000",
        paymentMatter: "表外通用合同直付",
        amountCalculationExplanation: "按月度巡检服务费"
      })
    ).toEqual({
      sourceType: "affiliate_direct_payment",
      paymentSubjectType: "affiliate",
      affiliateContractFactId: "aff-fact-1",
      paymentMatter: "表外通用合同直付",
      amountCalculationExplanation: "按月度巡检服务费",
      code: "FK-BW-002",
      requestedAmountCents: "800000"
    });
  });

  it("preserves invoice/calculation explanation across settlement, signed_settlement, affiliate_settlement_fact, and structured contract_due", () => {
    const selectedContract = findContractOption([contract()], "version-1");
    const selectedSettlement = findSettlementOption(selectedContract, "settlement-1");
    const invoiceNote = "票种：增值税专用发票；发票号：24440001；税率 9%";

    expect(
      buildPaymentCreatePayload(selectedContract, selectedSettlement, {
        sourceType: "settlement",
        code: "FK-INV-1",
        requestedAmountYuan: "1000",
        amountCalculationExplanation: ` ${invoiceNote} `
      })
    ).toEqual({
      sourceType: "settlement",
      settlementId: "settlement-1",
      code: "FK-INV-1",
      requestedAmountCents: "100000",
      amountCalculationExplanation: invoiceNote
    });

    expect(
      buildPaymentCreatePayload(selectedContract, null, {
        sourceType: "signed_settlement",
        signedSettlementId: "signed-settlement-1",
        code: "FK-INV-2",
        requestedAmountYuan: "2000",
        amountCalculationExplanation: invoiceNote
      })
    ).toEqual({
      sourceType: "signed_settlement",
      signedSettlementId: "signed-settlement-1",
      code: "FK-INV-2",
      requestedAmountCents: "200000",
      amountCalculationExplanation: invoiceNote
    });

    expect(
      buildPaymentCreatePayload(selectedContract, null, {
        sourceType: "contract_due",
        paymentTermsStageId: "stage-due-1",
        code: "FK-INV-3",
        requestedAmountYuan: "3000",
        amountCalculationExplanation: invoiceNote
      })
    ).toEqual({
      sourceType: "contract_due",
      contractVersionId: "version-1",
      paymentTermsStageId: "stage-due-1",
      code: "FK-INV-3",
      requestedAmountCents: "300000",
      amountCalculationExplanation: invoiceNote
    });

    const affiliateFact: ContractBusinessOptionReadModel = {
      ...contract(),
      contractId: "aff-ledger-1",
      contractVersionId: null,
      contractSourceKind: "affiliate_contract_fact",
      affiliateContractFactId: "aff-fact-1",
      affiliateContractLedgerId: "aff-ledger-1",
      paymentSubjectType: "affiliate"
    };
    expect(
      buildPaymentCreatePayload(affiliateFact, null, {
        sourceType: "affiliate_settlement_fact",
        affiliateSettlementFactId: "aff-settle-1",
        code: "FK-INV-4",
        requestedAmountYuan: "4000",
        amountCalculationExplanation: invoiceNote
      })
    ).toEqual({
      sourceType: "affiliate_settlement_fact",
      paymentSubjectType: "affiliate",
      affiliateContractFactId: "aff-fact-1",
      affiliateSettlementFactId: "aff-settle-1",
      code: "FK-INV-4",
      requestedAmountCents: "400000",
      amountCalculationExplanation: invoiceNote
    });

    // Whitespace-only explanation is omitted
    expect(
      buildPaymentCreatePayload(selectedContract, selectedSettlement, {
        sourceType: "settlement",
        code: "FK-INV-EMPTY",
        requestedAmountYuan: "500",
        amountCalculationExplanation: "   "
      })
    ).not.toHaveProperty("amountCalculationExplanation");
  });
});

function contract(): ContractBusinessOptionReadModel {
  return {
    contractId: "contract-1",
    contractVersionId: "version-1",
    contractNo: "HT-001",
    contractName: "材料采购合同",
    contractTypeKey: "material_purchase",
    counterparty: "供应商",
    amountCents: "100000000",
    versionLabel: "合同 v1",
    contractStatus: "effective",
    contractStatusLabel: "已生效",
    source: "historical_takeover",
    sourceLabel: "历史接管 · 财务台账",
    takeoverLevel: "B",
    takeoverStatus: "confirmed",
    takeoverStatusLabel: "已接管",
    historicalBalanceConfirmedAt: "2026-07-03T10:00:00.000Z",
    canCreateSettlement: true,
    settlementUnavailableReason: null,
    canCreatePayment: true,
    paymentUnavailableReason: null,
    settlements: [
      {
        settlementId: "settlement-1",
        settlementNo: "JS-001",
        periodLabel: "2026-06",
        amountCents: "30000000",
        payableAmountCents: "24000000",
        paidAmountCents: "0",
        status: "effective",
        statusLabel: "审批通过",
        canCreatePayment: true,
        unavailableReason: null
      },
      {
        settlementId: "settlement-paid",
        settlementNo: "JS-000",
        periodLabel: "2026-05",
        amountCents: "20000000",
        payableAmountCents: "16000000",
        paidAmountCents: "16000000",
        status: "paid",
        statusLabel: "审批通过",
        canCreatePayment: false,
        unavailableReason: "结算未生效或已付款完成"
      }
    ]
  };
}

function blockedContract(): ContractBusinessOptionReadModel {
  return {
    ...contract(),
    contractId: "contract-2",
    contractVersionId: "version-2",
    contractNo: "HT-002",
    contractName: "待确认历史合同",
    canCreatePayment: false,
    paymentUnavailableReason: "历史余额尚未确认，不能发起付款"
  };
}
