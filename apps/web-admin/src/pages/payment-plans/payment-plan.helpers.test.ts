import { describe, expect, it } from "vitest";
import type {
  PaymentPlanAffiliateCandidate,
  PaymentPlanBalancePreview,
  PaymentPlanItemDetail,
  PaymentPlanOurCompanyCandidate
} from "@jiangkong/shared-domain";
import {
  MISSING_CANDIDATE_CONTRACT_INELIGIBLE_REASON,
  buildDefaultPaymentPlanTitle,
  buildLiveApprovalRoleLabels,
  computeAccountBalanceRows,
  computeAffiliateOverviewMetrics,
  computeOurCompanyAccountSubtotals,
  computePaymentPlanItemRemainingUnpaidCents,
  computePeriodDates,
  createEditableLineFromAffiliateCandidate,
  createEditableLineFromDetailItem,
  createEditableLineFromOurCompanyCandidate,
  evaluateEditableLineCapacity,
  formatPaymentPlanChildStatusLabel,
  isPaymentPlanDetailItemOverMax,
  paymentPlanContractTypeLabel,
  paymentPlanPeriodLabel,
  paymentPlanSourceLabel,
  paymentPlanSourceOptionsForSubject,
  paymentPlanStatusLabel,
  requiresMatterAndExplanationForSource,
  resolveAffiliateCandidateKey,
  resolveOurCompanyLineMaxPayableCents,
  sumSubjectAmountCents,
  toPaymentPlanItemInput
} from "./payment-plan.helpers";

describe("payment-plan.helpers", () => {
  it("computes weekly, biweekly, and monthly period dates accurately", () => {
    // 2026-12-18 is Friday
    expect(computePeriodDates("weekly", "2026-12-18")).toEqual({
      periodStartDate: "2026-12-14",
      periodEndDate: "2026-12-20"
    });
    expect(computePeriodDates("biweekly", "2026-12-18")).toEqual({
      periodStartDate: "2026-12-16",
      periodEndDate: "2026-12-31"
    });
    expect(computePeriodDates("biweekly", "2026-12-05")).toEqual({
      periodStartDate: "2026-12-01",
      periodEndDate: "2026-12-15"
    });
    expect(computePeriodDates("monthly", "2026-12-18")).toEqual({
      periodStartDate: "2026-12-01",
      periodEndDate: "2026-12-31"
    });
    expect(
      buildDefaultPaymentPlanTitle("阳光大道工程", "weekly", "2026-12-14", "2026-12-20")
    ).toBe("阳光大道工程 2026-12-14至2026-12-20资金计划");
  });

  it("strictly forbids contract_advance in affiliate source options", () => {
    const affiliateOptions = paymentPlanSourceOptionsForSubject("affiliate");
    expect(affiliateOptions.map((o) => o.value)).not.toContain("contract_advance");
    expect(affiliateOptions.map((o) => o.value)).toEqual([
      "signed_settlement",
      "settlement",
      "contract_due",
      "affiliate_settlement_fact",
      "affiliate_direct_payment"
    ]);

    const filteredAttempt = paymentPlanSourceOptionsForSubject("affiliate", [
      "contract_advance",
      "affiliate_direct_payment"
    ]);
    expect(filteredAttempt.map((o) => o.value)).toEqual(["affiliate_direct_payment"]);

    expect(requiresMatterAndExplanationForSource("contract_advance")).toBe(true);
    expect(requiresMatterAndExplanationForSource("contract_due")).toBe(true);
    expect(requiresMatterAndExplanationForSource("affiliate_direct_payment")).toBe(true);
    expect(requiresMatterAndExplanationForSource("signed_settlement")).toBe(false);
  });

  it("isolates our_company account subtotals from affiliate lines", () => {
    const lines = [
      {
        paymentSubjectType: "our_company" as const,
        plannedPayerAccountScopeKey: "company:co-1",
        requestedAmountCents: "30000"
      },
      {
        paymentSubjectType: "our_company" as const,
        plannedPayerAccountScopeKey: "company:co-1",
        requestedAmountCents: "20000"
      },
      {
        paymentSubjectType: "our_company" as const,
        plannedPayerAccountScopeKey: "public_cash",
        requestedAmountCents: "15000"
      },
      {
        paymentSubjectType: "affiliate" as const,
        plannedPayerAccountScopeKey: null,
        requestedAmountCents: "99000"
      }
    ];

    const subtotals = computeOurCompanyAccountSubtotals(lines, [
      {
        scopeKey: "company:co-1",
        name: "建工总公司基本户",
        kind: "company",
        companyEntityId: "co-1",
        active: true
      },
      {
        scopeKey: "public_cash",
        name: "公共现金账户",
        kind: "public_cash",
        companyEntityId: null,
        active: true
      }
    ]);

    expect(subtotals).toEqual([
      {
        scopeKey: "company:co-1",
        accountName: "建工总公司基本户",
        itemCount: 2,
        plannedAmountCents: "50000"
      },
      {
        scopeKey: "public_cash",
        accountName: "公共现金账户",
        itemCount: 1,
        plannedAmountCents: "15000"
      }
    ]);
    expect(sumSubjectAmountCents(lines, "our_company")).toBe("65000");
    expect(sumSubjectAmountCents(lines, "affiliate")).toBe("99000");
  });

  it("computes dual-caliber balances only for full visibility and never treats unknown balance as 0", () => {
    const fullPreview: PaymentPlanBalancePreview = {
      balanceVisibility: "full",
      accountBalances: [
        {
          scopeKey: "company:co-1",
          accountName: "建工总公司基本户",
          kind: "company",
          balanceStatus: "known",
          hasPendingReview: true,
          asOfDate: "2026-12-18",
          currentBalanceCents: "100000",
          existingApprovedPendingCents: "40000",
          otherInApprovalPlansCents: "30000",
          caliberNote: null
        },
        {
          scopeKey: "public_cash",
          accountName: "公共现金",
          kind: "public_cash",
          balanceStatus: "unknown",
          hasPendingReview: false,
          asOfDate: null,
          currentBalanceCents: null,
          existingApprovedPendingCents: "10000",
          otherInApprovalPlansCents: "0",
          caliberNote: null
        }
      ],
      affiliateFunds: {
        constructionEnterpriseName: "合作施工企业甲",
        retainedFundsCents: "50000",
        frozenFundsCents: "10000",
        necessaryExpenseReserveCents: "5000",
        disputedFundsCents: "0",
        existingApprovedPendingCents: "20000",
        otherInApprovalPlansCents: "0",
        isDataIncomplete: true,
        incompleteNotice: "尚有对上收款未补全"
      }
    };

    const subtotals = [
      {
        scopeKey: "company:co-1",
        accountName: "建工总公司基本户",
        itemCount: 1,
        plannedAmountCents: "50000"
      },
      {
        scopeKey: "public_cash",
        accountName: "公共现金",
        itemCount: 1,
        plannedAmountCents: "20000"
      }
    ];

    const rows = computeAccountBalanceRows(fullPreview, subtotals);
    expect(rows[0]).toMatchObject({
      scopeKey: "company:co-1",
      balanceStatus: "known",
      hasPendingReview: true,
      afterCurrentPlanCents: "50000",
      comprehensiveNetCents: "-20000",
      afterCurrentInsufficient: false,
      comprehensiveInsufficient: true
    });
    expect(rows[1]).toMatchObject({
      scopeKey: "public_cash",
      balanceStatus: "unknown",
      currentBalanceCents: null,
      afterCurrentPlanCents: null,
      comprehensiveNetCents: null,
      afterCurrentInsufficient: false,
      comprehensiveInsufficient: false
    });

    // affiliate_only & hidden return zero account balance rows
    expect(
      computeAccountBalanceRows(
        { ...fullPreview, balanceVisibility: "affiliate_only", accountBalances: null },
        subtotals
      )
    ).toEqual([]);
    expect(
      computeAccountBalanceRows(
        { balanceVisibility: "hidden", accountBalances: null, affiliateFunds: null },
        subtotals
      )
    ).toEqual([]);

    // affiliate overview respects hideAffiliateSection & hidden visibility
    expect(computeAffiliateOverviewMetrics(fullPreview, true, "10000", 1)).toBeNull();
    expect(
      computeAffiliateOverviewMetrics(
        { balanceVisibility: "hidden", accountBalances: null, affiliateFunds: fullPreview.affiliateFunds },
        false,
        "10000",
        1
      )
    ).toBeNull();
    expect(computeAffiliateOverviewMetrics(fullPreview, false, "60000", 1)).toMatchObject({
      afterCurrentPlanCents: "-10000",
      afterCurrentInsufficient: true,
      isDataIncomplete: true
    });
  });

  it("evaluates 4-state live capacity checks and advance > 30% warnings", () => {
    const candidate: PaymentPlanOurCompanyCandidate = {
      contractId: "c-1",
      contractVersionId: "cv-1",
      code: "HT-001",
      name: "钢筋采购合同",
      contractTypeKey: "material_purchase",
      payeeName: "甲钢材公司",
      defaultSourceType: "contract_advance",
      allowedSourceTypes: ["contract_advance", "signed_settlement"],
      defaultPayerAccountScopeKey: "company:co-1",
      contractAmountCents: "1000000",
      settledAmountCents: "0",
      paidAmountCents: "0",
      inTransitAmountCents: "0",
      maxPayableCents: "500000",
      advance30PercentLimitCents: "300000",
      latestSettlementSummary: null,
      paymentAgreementText: "签约后预付 20%",
      requiresMatterAndExplanation: true,
      ineligibleReason: null
    };

    const line = createEditableLineFromOurCompanyCandidate(candidate);
    // Default fills 500000 > 300000 => advance_over_30 (non-blocking)
    expect(evaluateEditableLineCapacity(line)).toMatchObject({
      status: "advance_over_30",
      blocking: false
    });

    // Exceeds max payable => blocking
    line.requestedAmountCents = "600000";
    expect(evaluateEditableLineCapacity(line)).toMatchObject({
      status: "exceeds_max",
      blocking: true
    });

    // Zero payable => ineligible_or_zero blocking
    line.maxPayableCents = "0";
    expect(evaluateEditableLineCapacity(line)).toMatchObject({
      status: "ineligible_or_zero",
      blocking: true
    });

    // Capacity increased => non-blocking info
    line.maxPayableCents = "700000";
    line.originalMaxPayableCents = "500000";
    line.requestedAmountCents = "200000";
    expect(evaluateEditableLineCapacity(line)).toMatchObject({
      status: "capacity_increased",
      blocking: false
    });
  });

  it("merges conditional approval roles from line contract types", () => {
    const rolesMaterialOnly = buildLiveApprovalRoleLabels([
      { contractTypeKey: "material_purchase" }
    ]);
    expect(rolesMaterialOnly.map((r) => r.roleKey)).toContain("material_director");
    expect(rolesMaterialOnly.map((r) => r.roleKey)).not.toContain("comprehensive_director");

    const rolesBoth = buildLiveApprovalRoleLabels([
      { contractTypeKey: "equipment_rental" },
      { contractTypeKey: "labor_subcontract" }
    ]);
    expect(rolesBoth.map((r) => r.roleKey)).toContain("material_director");
    expect(rolesBoth.map((r) => r.roleKey)).toContain("comprehensive_director");
  });

  it("falls back to plain Chinese labels for unknown English enum values", () => {
    expect(paymentPlanStatusLabel("unknown_status")).toBe("状态待核对");
    expect(paymentPlanPeriodLabel("unknown_period")).toBe("其他周期");
    expect(paymentPlanSourceLabel("unknown_source")).toBe("其他来源");
  });

  it("preserves formal system affiliate contractId, settlementId, and uncapped capacity in editable lines and inputs", () => {
    const sysAffiliate: PaymentPlanAffiliateCandidate = {
      contractSourceKind: "system_contract",
      candidateKey: "contract:c-aff-1",
      contractId: "c-aff-1",
      contractVersionId: "cv-aff-1",
      settlementId: "s-open-1",
      affiliateContractLedgerId: null,
      affiliateContractFactId: null,
      code: "HT-2026-008",
      name: "商混采购合同",
      contractTypeKey: "material_purchase",
      payeeName: "滇中商混公司",
      lockedSourceType: "settlement",
      signedSettlementId: null,
      affiliateSettlementFactId: null,
      contractAmountCents: "20000000",
      settledAmountCents: "16320000",
      paidAmountCents: "0",
      inTransitAmountCents: "0",
      maxPayableCents: "16320000",
      isUncapped: false,
      latestSettlementSummary: { id: "s-open-1", code: "HT-OPEN-001", confirmedAt: "2026-12-01" },
      paymentAgreementText: "按月结算付款",
      requiresMatterAndExplanation: false,
      ineligibleReason: null
    };

    expect(resolveAffiliateCandidateKey(sysAffiliate)).toBe("contract:c-aff-1");
    const line = createEditableLineFromAffiliateCandidate(sysAffiliate);
    expect(line.contractId).toBe("c-aff-1");
    expect(line.contractVersionId).toBe("cv-aff-1");
    expect(line.settlementId).toBe("s-open-1");
    expect(line.affiliateContractLedgerId).toBeNull();
    expect(line.requestedAmountCents).toBe("16320000");

    const input = toPaymentPlanItemInput(line);
    expect(input.contractId).toBe("c-aff-1");
    expect(input.contractVersionId).toBe("cv-aff-1");
    expect(input.settlementId).toBe("s-open-1");
    expect(input.signedSettlementId).toBeNull();
    expect(input.affiliateContractLedgerId).toBeNull();
    expect(input.plannedPayerAccountScopeKey).toBeNull();

    // Uncapped direct payment contract stays selectable/non-blocking even when maxPayableCents is 0
    const uncappedLine = createEditableLineFromAffiliateCandidate({
      ...sysAffiliate,
      contractId: "c-aff-2",
      candidateKey: "contract:c-aff-2",
      lockedSourceType: "contract_due",
      settlementId: null,
      latestSettlementSummary: null,
      maxPayableCents: "0",
      isUncapped: true,
      requiresMatterAndExplanation: true
    });
    uncappedLine.requestedAmountCents = "9440000";
    expect(evaluateEditableLineCapacity(uncappedLine)).toMatchObject({
      status: "ok",
      blocking: false
    });

    // Uncapped contract_advance is NOT bypassed; when maxPayableCents is 0 it must block to match backend
    const uncappedAdvance = createEditableLineFromOurCompanyCandidate({
      contractId: "c-adv-open",
      contractVersionId: "cv-adv-open",
      code: "HT-OPEN-ADV",
      name: "敞口材料合同",
      contractTypeKey: "material_purchase",
      payeeName: "材料商",
      defaultSourceType: "contract_advance",
      allowedSourceTypes: ["contract_advance"],
      defaultPayerAccountScopeKey: "company:co-1",
      contractAmountCents: "0",
      settledAmountCents: "0",
      paidAmountCents: "0",
      inTransitAmountCents: "0",
      maxPayableCents: "0",
      isUncapped: true,
      advance30PercentLimitCents: null,
      latestSettlementSummary: null,
      paymentAgreementText: null,
      requiresMatterAndExplanation: true,
      ineligibleReason: null
    });
    uncappedAdvance.requestedAmountCents = "10000";
    expect(evaluateEditableLineCapacity(uncappedAdvance)).toMatchObject({
      status: "ineligible_or_zero",
      blocking: true
    });

    // Affiliate comprehensive available deducts only construction-enterprise restrictions (frozen + approved pending + other plans), not project-level reserve/disputed
    const affMetrics = computeAffiliateOverviewMetrics(
      {
        balanceVisibility: "affiliate_only",
        accountBalances: null,
        affiliateFunds: {
          constructionEnterpriseName: "合作施工企业",
          retainedFundsCents: "100000",
          frozenFundsCents: "30000",
          necessaryExpenseReserveCents: "40000",
          disputedFundsCents: "20000",
          existingApprovedPendingCents: "25000",
          otherInApprovalPlansCents: "10000",
          isDataIncomplete: false,
          incompleteNotice: null
        }
      },
      false,
      "40000",
      1
    );
    // 100,000 - 40,000(plan) - 30,000(frozen) - 25,000(existing) - 10,000(other) = -5,000
    expect(affMetrics?.comprehensiveAvailableCents).toBe("-5000");
    expect(affMetrics?.comprehensiveInsufficient).toBe(true);
    expect(affMetrics?.projectLockedFundsCents).toBe("60000");
  });

  it("flags saved draft detail lines whose contract is missing from latest candidates as ineligible while keeping matched and non-contract rows intact", () => {
    const baseDetailItem: PaymentPlanItemDetail = {
      id: "item-legacy-upward",
      lineNo: 1,
      paymentSubjectType: "our_company",
      sourceType: "signed_settlement",
      contractId: "c-upward-legacy",
      contractVersionId: "cv-upward-legacy",
      affiliateContractLedgerId: null,
      affiliateContractFactId: null,
      settlementId: null,
      signedSettlementId: "ss-1",
      affiliateSettlementFactId: null,
      contractTypeKeySnapshot: "general_contract",
      contractNameSnapshot: "历史接管对上总包合同",
      payeeNameSnapshot: "施工总包单位",
      plannedPayerAccountScopeKey: "company:co-1",
      plannedPayerAccountNameSnapshot: "建工总公司基本户",
      requestedAmountCents: "100000",
      paymentMatter: null,
      amountCalculationExplanation: null,
      remark: null,
      paymentRequestId: null,
      paymentRequestCode: null,
      paymentRequestStatus: null,
      paidAmountCents: null,
      remainingWithdrawnCents: null,
      lastPaymentRequestId: null,
      maxPayableCents: "0"
    };

    // 1. Saved our_company draft item missing from ourCompanyCandidates -> explicit Chinese ineligibleReason + blocking check
    const missingOurLine = createEditableLineFromDetailItem(baseDetailItem, undefined, undefined);
    expect(missingOurLine.ineligibleReason).toBe(MISSING_CANDIDATE_CONTRACT_INELIGIBLE_REASON);
    expect(evaluateEditableLineCapacity(missingOurLine)).toMatchObject({
      status: "ineligible_or_zero",
      blocking: true
    });
    expect(evaluateEditableLineCapacity(missingOurLine).message).toContain("不在本项目可付款候选范围内");

    // 2. Saved affiliate draft item (contractId or affiliateContractLedgerId) missing from affiliateCandidates -> blocking ineligibleReason
    const missingAffSystemLine = createEditableLineFromDetailItem(
      {
        ...baseDetailItem,
        id: "item-aff-sys-missing",
        paymentSubjectType: "affiliate",
        sourceType: "settlement",
        contractId: "c-aff-removed",
        plannedPayerAccountScopeKey: null,
        plannedPayerAccountNameSnapshot: null
      },
      undefined,
      undefined
    );
    expect(missingAffSystemLine.ineligibleReason).toBe(MISSING_CANDIDATE_CONTRACT_INELIGIBLE_REASON);
    expect(evaluateEditableLineCapacity(missingAffSystemLine)).toMatchObject({
      status: "ineligible_or_zero",
      blocking: true
    });

    const missingAffLedgerLine = createEditableLineFromDetailItem(
      {
        ...baseDetailItem,
        id: "item-aff-ledger-missing",
        paymentSubjectType: "affiliate",
        sourceType: "affiliate_settlement_fact",
        contractId: null,
        contractVersionId: null,
        affiliateContractLedgerId: "ledger-voided",
        plannedPayerAccountScopeKey: null,
        plannedPayerAccountNameSnapshot: null
      },
      undefined,
      undefined
    );
    expect(missingAffLedgerLine.ineligibleReason).toBe(MISSING_CANDIDATE_CONTRACT_INELIGIBLE_REASON);

    // 3. Matched valid candidate preserves candidate.ineligibleReason (null)
    const matchedOurCandidate: PaymentPlanOurCompanyCandidate = {
      contractId: "c-valid",
      contractVersionId: "cv-valid",
      code: "HT-VALID",
      name: "真表内材料合同",
      contractTypeKey: "material_purchase",
      payeeName: "甲钢材公司",
      defaultSourceType: "signed_settlement",
      allowedSourceTypes: ["signed_settlement"],
      defaultPayerAccountScopeKey: "company:co-1",
      contractAmountCents: "500000",
      settledAmountCents: "300000",
      paidAmountCents: "100000",
      inTransitAmountCents: "0",
      maxPayableCents: "200000",
      advance30PercentLimitCents: null,
      latestSettlementSummary: null,
      paymentAgreementText: null,
      requiresMatterAndExplanation: false,
      ineligibleReason: null
    };
    const matchedLine = createEditableLineFromDetailItem(
      { ...baseDetailItem, contractId: "c-valid", contractVersionId: "cv-valid" },
      matchedOurCandidate,
      undefined
    );
    expect(matchedLine.ineligibleReason).toBeNull();
    expect(evaluateEditableLineCapacity(matchedLine).blocking).toBe(false);

    // 4. Non-contract / special source row without contractId or affiliateContractLedgerId is NOT falsely flagged
    const nonContractLine = createEditableLineFromDetailItem(
      {
        ...baseDetailItem,
        id: "item-non-contract",
        contractId: null,
        contractVersionId: null,
        affiliateContractLedgerId: null,
        maxPayableCents: null
      },
      undefined,
      undefined
    );
    expect(nonContractLine.ineligibleReason).toBeNull();
  });

  it("P1-B: avoids double-deducting live balance for approved paid/short-closed or voided plans", () => {
    const preview: PaymentPlanBalancePreview = {
      balanceVisibility: "full",
      accountBalances: [
        {
          scopeKey: "company:co-1",
          accountName: "总公司基本户",
          kind: "company",
          balanceStatus: "known",
          hasPendingReview: false,
          asOfDate: "2026-12-28",
          currentBalanceCents: "30000",
          existingApprovedPendingCents: "0",
          otherInApprovalPlansCents: "0",
          caliberNote: null
        }
      ],
      affiliateFunds: {
        constructionEnterpriseName: "施工企业甲",
        retainedFundsCents: "20000",
        frozenFundsCents: "0",
        necessaryExpenseReserveCents: "0",
        disputedFundsCents: "0",
        existingApprovedPendingCents: "0",
        otherInApprovalPlansCents: "0",
        isDataIncomplete: false,
        incompleteNotice: null
      }
    };
    const subtotals = [
      {
        scopeKey: "company:co-1",
        accountName: "总公司基本户",
        itemCount: 2,
        plannedAmountCents: "100000"
      }
    ];
    const baseItem: PaymentPlanItemDetail = {
      id: "i-1",
      lineNo: 1,
      paymentSubjectType: "our_company",
      sourceType: "signed_settlement",
      contractId: "c-1",
      contractVersionId: "cv-1",
      affiliateContractLedgerId: null,
      affiliateContractFactId: null,
      settlementId: null,
      signedSettlementId: "ss-1",
      affiliateSettlementFactId: null,
      contractTypeKeySnapshot: "material_purchase",
      contractNameSnapshot: "合同A",
      payeeNameSnapshot: "甲",
      plannedPayerAccountScopeKey: "company:co-1",
      plannedPayerAccountNameSnapshot: "总公司基本户",
      requestedAmountCents: "60000",
      paymentMatter: null,
      amountCalculationExplanation: null,
      remark: null,
      paymentRequestId: "pr-1",
      paymentRequestCode: "FK-1",
      paymentRequestStatus: "paid",
      paidAmountCents: "60000",
      remainingWithdrawnCents: null,
      remainingVoidedAt: null,
      lastPaymentRequestId: "pr-1",
      maxPayableCents: "0"
    };
    const shortClosedItem: PaymentPlanItemDetail = {
      ...baseItem,
      id: "i-2",
      requestedAmountCents: "40000",
      paymentRequestStatus: "partially_paid",
      paidAmountCents: "20000",
      remainingWithdrawnCents: "20000",
      remainingVoidedAt: "2026-12-28T09:00:00.000Z"
    };

    // Approved & 100% settled/short-closed: remaining deduct = 0, no negative balance or false risk alert!
    const settledRows = computeAccountBalanceRows(preview, subtotals, {
      planStatus: "approved",
      ourCompanyItems: [baseItem, shortClosedItem]
    });
    expect(settledRows[0]).toMatchObject({
      plannedAmountCents: "100000",
      remainingPlannedAmountCents: "0",
      afterCurrentPlanCents: "30000",
      afterCurrentInsufficient: false,
      comprehensiveInsufficient: false
    });

    // Approved & partially paid (40k requested, 25k paid -> 15k remaining <= 30k balance): deducts only 15k!
    const partialRows = computeAccountBalanceRows(preview, subtotals, {
      planStatus: "approved",
      ourCompanyItems: [
        baseItem,
        {
          ...baseItem,
          id: "i-partial",
          requestedAmountCents: "40000",
          paymentRequestStatus: "partially_paid",
          paidAmountCents: "25000",
          remainingWithdrawnCents: null,
          remainingVoidedAt: null
        }
      ]
    });
    expect(partialRows[0]).toMatchObject({
      remainingPlannedAmountCents: "15000",
      afterCurrentPlanCents: "15000",
      afterCurrentInsufficient: false
    });

    // Voided plan: no deduction, null projections, no false insufficient alerts
    const voidedRows = computeAccountBalanceRows(preview, subtotals, {
      planStatus: "voided",
      ourCompanyItems: [baseItem]
    });
    expect(voidedRows[0]).toMatchObject({
      remainingPlannedAmountCents: "0",
      afterCurrentPlanCents: null,
      comprehensiveNetCents: null,
      afterCurrentInsufficient: false,
      comprehensiveInsufficient: false
    });

    const affSettled = computeAffiliateOverviewMetrics(preview, false, "80000", 1, {
      planStatus: "approved",
      affiliateItems: [{ ...baseItem, paymentSubjectType: "affiliate", requestedAmountCents: "80000", paidAmountCents: "80000" }]
    });
    expect(affSettled).toMatchObject({
      remainingPlannedAmountCents: "0",
      afterCurrentPlanCents: "20000",
      afterCurrentInsufficient: false,
      comprehensiveInsufficient: false
    });
  });

  it("P1-A & P1-B: prevents false over-max risk on settled/short-closed/voided items, maps all 5 child payment states + #1009 short-close labels, and refreshes maxPayable on sourceType switch", () => {
    const baseItem: PaymentPlanItemDetail = {
      id: "i-1",
      lineNo: 1,
      paymentSubjectType: "our_company",
      sourceType: "signed_settlement",
      contractId: "c-1",
      contractVersionId: "cv-1",
      affiliateContractLedgerId: null,
      affiliateContractFactId: null,
      settlementId: null,
      signedSettlementId: "ss-1",
      affiliateSettlementFactId: null,
      contractTypeKeySnapshot: "material_purchase",
      contractNameSnapshot: "合同A",
      payeeNameSnapshot: "甲",
      plannedPayerAccountScopeKey: "company:co-1",
      plannedPayerAccountNameSnapshot: "总公司",
      requestedAmountCents: "100000",
      paymentMatter: null,
      amountCalculationExplanation: null,
      remark: null,
      paymentRequestId: "pr-1",
      paymentRequestCode: "FK-1",
      paymentRequestStatus: "paid",
      paidAmountCents: "100000",
      remainingWithdrawnCents: null,
      remainingVoidedAt: null,
      lastPaymentRequestId: "pr-1",
      maxPayableCents: "0"
    };

    // Paid item with live maxPayable=0 -> NOT over max
    expect(isPaymentPlanDetailItemOverMax(baseItem, "approved")).toBe(false);
    // Short-closed item -> NOT over max
    expect(
      isPaymentPlanDetailItemOverMax(
        {
          ...baseItem,
          paymentRequestStatus: "partially_paid",
          paidAmountCents: "60000",
          remainingWithdrawnCents: "40000",
          remainingVoidedAt: "2026-12-28T00:00:00Z"
        },
        "approved"
      )
    ).toBe(false);
    // Voided plan -> NOT over max
    expect(
      isPaymentPlanDetailItemOverMax(
        { ...baseItem, paymentRequestStatus: null, paidAmountCents: "0", maxPayableCents: "0" },
        "voided"
      )
    ).toBe(false);
    // Partially paid (100k requested, 60k paid -> 40k remaining <= 40k maxPayable) -> NOT over max
    expect(
      isPaymentPlanDetailItemOverMax(
        {
          ...baseItem,
          paymentRequestStatus: "partially_paid",
          paidAmountCents: "60000",
          maxPayableCents: "40000"
        },
        "approved"
      )
    ).toBe(false);
    // Partially paid where remaining 40k > live maxPayable 20k -> genuinely over max
    expect(
      isPaymentPlanDetailItemOverMax(
        {
          ...baseItem,
          paymentRequestStatus: "partially_paid",
          paidAmountCents: "60000",
          maxPayableCents: "20000"
        },
        "approved"
      )
    ).toBe(true);
    expect(computePaymentPlanItemRemainingUnpaidCents(baseItem)).toBe(0n);

    // All 5 previously missing child payment states + #1009 short-close labels
    expect(formatPaymentPlanChildStatusLabel({ paymentRequestStatus: "draft" })).toBe("草稿待提交");
    expect(formatPaymentPlanChildStatusLabel({ paymentRequestStatus: "in_approval" })).toBe("审批中");
    expect(formatPaymentPlanChildStatusLabel({ paymentRequestStatus: "approval_rejected" })).toBe("已驳回");
    expect(formatPaymentPlanChildStatusLabel({ paymentRequestStatus: "voided" })).toBe("已作废");
    expect(formatPaymentPlanChildStatusLabel({ paymentRequestStatus: "abandoned" })).toBe("已放弃");
    expect(
      formatPaymentPlanChildStatusLabel({
        paymentRequestStatus: "approved_pending_payment",
        paidAmountCents: "0",
        remainingWithdrawnCents: "100000",
        remainingVoidedAt: "2026-12-28T00:00:00Z"
      })
    ).toBe("已整单作废（未付）");
    expect(
      formatPaymentPlanChildStatusLabel({
        paymentRequestStatus: "partially_paid",
        paidAmountCents: "60000",
        remainingWithdrawnCents: "40000",
        remainingVoidedAt: "2026-12-28T00:00:00Z"
      })
    ).toBe("已按实结清（余款已作废）");
    expect(
      formatPaymentPlanChildStatusLabel({
        paymentRequestStatus: "partially_paid",
        paidAmountCents: "60000",
        remainingWithdrawnCents: "40000",
        remainingVoidedAt: null
      })
    ).toBe("余款已撤回");

    // Switching settlement (max 0) <-> contract_advance (max 300000) refreshes maxPayableCents
    const candidateWithSourceCaps: PaymentPlanOurCompanyCandidate = {
      contractId: "c-switch",
      contractVersionId: "cv-switch",
      code: "HT-SW",
      name: "可切换预付合同",
      contractTypeKey: "material_purchase",
      payeeName: "供应商",
      defaultSourceType: "signed_settlement",
      allowedSourceTypes: ["signed_settlement", "contract_advance"],
      defaultPayerAccountScopeKey: "company:co-1",
      contractAmountCents: "500000",
      settledAmountCents: "200000",
      payableAmountCents: "200000",
      paidAmountCents: "200000",
      inTransitAmountCents: "0",
      maxPayableCents: "0",
      maxPayableBySourceType: {
        signed_settlement: "0",
        contract_advance: "300000"
      },
      advance30PercentLimitCents: "150000",
      latestSettlementSummary: { id: "ss-1", code: "JS-1", confirmedAt: "2026-12-01" },
      paymentAgreementText: null,
      requiresMatterAndExplanation: false,
      ineligibleReason: null
    };
    expect(resolveOurCompanyLineMaxPayableCents(candidateWithSourceCaps, "signed_settlement")).toBe("0");
    expect(resolveOurCompanyLineMaxPayableCents(candidateWithSourceCaps, "contract_advance")).toBe("300000");

    // Hydrating a saved contract_advance line picks 300000 instead of default settlement's 0!
    const advLine = createEditableLineFromDetailItem(
      {
        ...baseItem,
        contractId: "c-switch",
        contractVersionId: "cv-switch",
        sourceType: "contract_advance",
        requestedAmountCents: "120000",
        maxPayableCents: "300000"
      },
      candidateWithSourceCaps
    );
    expect(advLine.maxPayableCents).toBe("300000");
    expect(evaluateEditableLineCapacity(advLine).blocking).toBe(false);
  });

  it("forwards settlementMode when formatting paymentPlanContractTypeLabel for legacy other + direct_payment contracts", () => {
    expect(paymentPlanContractTypeLabel("other", "direct_payment")).toBe("直接付款合同");
    expect(paymentPlanContractTypeLabel("other", "settlement_required")).toBe("其他合同");
    expect(paymentPlanContractTypeLabel("general_direct_payment", "direct_payment")).toBe("直接付款合同");
    expect(paymentPlanContractTypeLabel("material_purchase", "settlement_required")).toBe("材料采购合同");
  });
});
