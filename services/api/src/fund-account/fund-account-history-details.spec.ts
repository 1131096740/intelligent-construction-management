import { Prisma } from "@prisma/client";
import {
  buildFundAccountHistoryDetails,
  buildUpwardRemittanceReferenceSummary
} from "./fund-account-history-details";

const dec = (value: string) => new Prisma.Decimal(value);

function makeFakeTx(tables: Record<string, Array<Record<string, unknown>>>) {
  const matches = (row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (key === "OR") return (value as Array<Record<string, unknown>>).some(branch => matches(row, branch));
      if (value && typeof value === "object" && "in" in value) {
        return ((value as { in: unknown[] }).in).includes(row[key]);
      }
      return row[key] === value;
    });
  return new Proxy({}, {
    get(_target, prop: string) {
      return {
        findMany: async (args: { where?: Record<string, unknown> } = {}) =>
          (tables[prop] ?? []).filter(row => matches(row, args.where))
      };
    }
  }) as unknown as Prisma.TransactionClient;
}

describe("buildFundAccountHistoryDetails", () => {
  it("还原公共现金费用报销实付明细（替换 UUID 依据、带出真实付款日期/单号/收款方/事由与来源扣减）", async () => {
    const execUuid = "d6487fff-428d-4d19-b208-0ecab705be4f";
    const tx = makeFakeTx({
      registeredOperationalPayment: [
        {
          id: "op-1",
          registrationId: "reg-2",
          expenseExecutionId: execUuid,
          spotExecutionId: null,
          projectId: "proj-1",
          originalDebtorCompanyId: "co-1",
          actualPayerCompanyId: null,
          actualPayerName: "公共现金",
          actorUserId: "u-keeper",
          amountCents: 548100n,
          paidAt: new Date("2026-12-09T05:00:00.000Z")
        }
      ],
      expenseClaimPaymentExecution: [
        {
          id: execUuid,
          expenseClaimId: "claim-1",
          amountCents: 548100n,
          paidAt: new Date("2026-12-09T05:00:00.000Z"),
          note: "现场现金付清",
          recordedByUserId: "u-keeper"
        }
      ],
      expenseClaim: [
        {
          id: "claim-1",
          code: "BX-20261209-001",
          claimType: "reimbursement",
          projectId: "proj-1",
          applicantNameSnapshot: "张三",
          payeeNameSnapshot: "李四材料店",
          reason: "项目部临时办公与零星维修报销",
          companyEntityId: "co-1",
          companyEntityNameSnapshot: "甲公司"
        }
      ],
      project: [{ id: "proj-1", name: "昆明东站市政工程" }]
    });

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-cash",
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          registrations: [
            {
              id: "reg-1",
              accountId: "acc-cash",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              approvalInstanceId: null,
              balanceYuan: dec("10738.2600"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-08",
              evidenceReference: "杨颖个卡",
              reconciliationNote: "已核对",
              reason: "启用2026年12月7日余额",
              idempotencyKey: "k-1",
              payloadFingerprint: "fp-1",
              createdByUserId: "u-keeper",
              confirmedByUserId: "u-keeper",
              confirmedAt: new Date("2026-12-08T08:36:26.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-08T08:36:26.000Z"),
              sources: [
                {
                  id: "src-1",
                  registrationId: "reg-1",
                  lineNo: 1,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "杨颖个卡",
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("10738.2600")
                }
              ]
            },
            {
              id: "reg-2",
              accountId: "acc-cash",
              version: 2,
              kind: "operational_payment",
              status: "confirmed",
              previousRegistrationId: "reg-1",
              approvalInstanceId: null,
              balanceYuan: dec("5257.2600"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-08",
              evidenceReference: execUuid,
              reconciliationNote: "按原业务实际付款来源扣减",
              reason: "登记资金实际付款",
              idempotencyKey: "k-2",
              payloadFingerprint: "fp-2",
              createdByUserId: "u-keeper",
              confirmedByUserId: "u-keeper",
              confirmedAt: new Date("2026-12-09T05:22:41.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-09T05:22:41.000Z"),
              sources: [
                {
                  id: "src-2",
                  registrationId: "reg-2",
                  lineNo: 1,
                  previousSourceBatchId: "src-1",
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "杨颖个卡",
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("5257.2600")
                }
              ]
            }
          ]
        }
      ],
      scopes: [{ scopeKey: "public_cash", name: "公共现金", companyEntityId: null, kind: "public_cash", active: true }],
      companies: [{ id: "co-1", name: "甲公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "杨颖",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["comprehensive_director"],
      actorUserId: "u-keeper"
    });

    const entries = result.ledgerEntriesByScope.get("public_cash") ?? [];
    expect(entries).toHaveLength(2);

    const payment = entries[0];
    expect(payment).toMatchObject({
      businessKind: "expense_reimbursement",
      businessKindLabel: "费用报销",
      direction: "outflow",
      changeYuan: "-5481.0000",
      balanceAfterYuan: "5257.2600",
      occurredDate: "2026-12-09",
      businessCode: "BX-20261209-001",
      projectName: "昆明东站市政工程",
      payerName: "公共现金（原承担：甲公司）",
      payeeName: "李四材料店",
      reason: "项目部临时办公与零星维修报销；现场现金付清",
      evidenceReference: "BX-20261209-001",
      detailPath: "/费用与报销/claim-1",
      detailActionLabel: "查看原单"
    });
    expect(payment.evidenceReference).not.toContain(execUuid);
    expect(payment.sourceChanges).toEqual([
      expect.objectContaining({
        sourceName: "杨颖个卡",
        projectName: "公司日常",
        changeYuan: "-5481.0000",
        balanceAfterYuan: "5257.2600"
      })
    ]);

    const opening = entries[1];
    expect(opening).toMatchObject({
      businessKind: "opening",
      direction: "baseline",
      changeYuan: null,
      balanceAfterYuan: "10738.2600",
      occurredDate: "2026-12-08",
      evidenceReference: "杨颖个卡"
    });
  });

  it("补齐合同付款实付并与业务实付、余额核对更正、已含期初历史实付、在途转款严格连续对账", async () => {
    const tx = makeFakeTx({
      registeredPaymentFunding: [
        {
          executionId: "exec-pay-1",
          accountId: "acc-co",
          balanceRegistrationId: "reg-1",
          actualPayerKind: "participating_company",
          actualPayerId: "co-1",
          openingTreatment: "not_included",
          openingReason: "期初后新付进度款",
          openingEvidence: "网银回单-01"
        },
        {
          executionId: "exec-pay-hist",
          accountId: "acc-co",
          balanceRegistrationId: "reg-1",
          actualPayerKind: "participating_company",
          actualPayerId: "co-1",
          openingTreatment: "included_in_opening",
          openingReason: "已在期初余额中扣除",
          openingEvidence: "历史回单-00"
        }
      ],
      registeredFundPaymentAllocation: [
        { executionId: "exec-pay-1", accountId: "acc-co", sourceBatchId: "src-1", amountCents: 200000n }
      ],
      paymentExecution: [
        {
          id: "exec-pay-1",
          paymentRequestId: "pr-1",
          companyEntityIdSnapshot: "co-1",
          companyEntityNameSnapshot: "甲公司",
          amountCents: 200000n,
          paidAt: new Date("2026-12-09T02:00:00.000Z"),
          executedByUserId: "u-fin",
          createdAt: new Date("2026-12-09T02:05:00.000Z")
        },
        {
          id: "exec-pay-hist",
          paymentRequestId: "pr-hist",
          companyEntityIdSnapshot: "co-1",
          companyEntityNameSnapshot: "甲公司",
          amountCents: 150000n,
          paidAt: new Date("2026-11-28T02:00:00.000Z"),
          executedByUserId: "u-fin",
          createdAt: new Date("2026-12-09T01:00:00.000Z")
        }
      ],
      paymentRequest: [
        {
          id: "pr-1",
          code: "FK-2026-001",
          projectId: "proj-1",
          contractId: "con-1",
          affiliateContractFactId: null,
          paymentMatter: "主体结构二期进度款",
          amountCalculationExplanation: null
        },
        {
          id: "pr-hist",
          code: "FK-2026-000",
          projectId: "proj-1",
          contractId: "con-1",
          affiliateContractFactId: null,
          paymentMatter: "历史补录一期进度款",
          amountCalculationExplanation: null
        }
      ],
      contract: [{ id: "con-1", code: "HT-001", name: "主体劳务分包合同", counterparty: "宏达劳务公司" }],
      registeredOperationalPayment: [
        {
          id: "op-spot-1",
          registrationId: "reg-2",
          expenseExecutionId: null,
          spotExecutionId: "spot-exec-1",
          projectId: "proj-1",
          originalDebtorCompanyId: "co-1",
          actualPayerCompanyId: "co-1",
          actualPayerName: "甲公司",
          actorUserId: "u-fin",
          amountCents: 100000n,
          paidAt: new Date("2026-12-09T06:00:00.000Z")
        }
      ],
      spotProcurementPaymentExecution: [
        { id: "spot-exec-1", paymentId: "sp-pay-1", amountCents: 100000n, paidAt: new Date("2026-12-09T06:00:00.000Z"), executedByUserId: "u-fin" }
      ],
      spotProcurementPayment: [
        { id: "sp-pay-1", code: "LC-2026-008", projectId: "proj-1", procurementId: "sp-1", merchantNameSnapshot: "盛泰建材", payeeNameSnapshot: "盛泰建材", paymentNote: "水泥沙石零星补货", originalDebtorCompanyId: "co-1" }
      ],
      spotProcurement: [{ id: "sp-1", code: "CG-2026-008" }],
      project: [{ id: "proj-1", name: "一号标段" }],
      user: [{ id: "u-fin", name: "梁出纳" }]
    });

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-co",
          scopeKey: "company:co-1",
          kind: "company",
          companyEntityId: "co-1",
          registrations: [
            {
              id: "reg-1", accountId: "acc-co", version: 1, kind: "opening", status: "confirmed",
              previousRegistrationId: null, approvalInstanceId: null, balanceYuan: dec("10000.0000"),
              coveredExecutionIds: [], transferId: null, asOfDate: "2026-12-01",
              evidenceReference: "基本户对账单", reconciliationNote: "期初", reason: "公司期初",
              idempotencyKey: "co-1", payloadFingerprint: "fp-1", createdByUserId: "u-fin",
              confirmedByUserId: "u-fin", confirmedAt: new Date("2026-12-01T08:00:00.000Z"),
              reviewNote: null, closedByUserId: null, closedAt: null, closeReason: null,
              createdAt: new Date("2026-12-01T08:00:00.000Z"),
              sources: [{ id: "src-1", registrationId: "reg-1", lineNo: 1, previousSourceBatchId: null, receivedTransferLineId: null, sourceStatus: "known", sourceName: "基本户期初", projectStatus: "project", projectId: "proj-1", amountYuan: dec("10000.0000") }]
            },
            {
              id: "reg-2", accountId: "acc-co", version: 2, kind: "operational_payment", status: "confirmed",
              previousRegistrationId: "reg-1", approvalInstanceId: null, balanceYuan: dec("9000.0000"),
              coveredExecutionIds: [], transferId: null, asOfDate: "2026-12-01",
              evidenceReference: "spot-exec-1", reconciliationNote: "按原业务实际付款来源扣减", reason: "登记资金实际付款",
              idempotencyKey: "co-2", payloadFingerprint: "fp-2", createdByUserId: "u-fin",
              confirmedByUserId: "u-fin", confirmedAt: new Date("2026-12-09T06:10:00.000Z"),
              reviewNote: null, closedByUserId: null, closedAt: null, closeReason: null,
              createdAt: new Date("2026-12-09T06:10:00.000Z"),
              sources: [{ id: "src-2", registrationId: "reg-2", lineNo: 1, previousSourceBatchId: "src-1", receivedTransferLineId: null, sourceStatus: "known", sourceName: "基本户期初", projectStatus: "project", projectId: "proj-1", amountYuan: dec("9000.0000") }]
            },
            {
              id: "reg-3", accountId: "acc-co", version: 3, kind: "correction", status: "confirmed",
              previousRegistrationId: "reg-2", approvalInstanceId: "ap-3", balanceYuan: dec("7500.0000"),
              coveredExecutionIds: ["exec-pay-1"], transferId: null, asOfDate: "2026-12-09",
              evidenceReference: "银行月末对账单", reconciliationNote: "包含第一笔合同付款并补记利息差额", reason: "核对补录差额500元",
              idempotencyKey: "co-3", payloadFingerprint: "fp-3", createdByUserId: "u-fin",
              confirmedByUserId: "u-dir", confirmedAt: new Date("2026-12-09T09:00:00.000Z"),
              reviewNote: "复核无误", closedByUserId: null, closedAt: null, closeReason: null,
              createdAt: new Date("2026-12-09T08:00:00.000Z"),
              sources: [{ id: "src-3", registrationId: "reg-3", lineNo: 1, previousSourceBatchId: "src-2", receivedTransferLineId: null, sourceStatus: "known", sourceName: "基本户期初", projectStatus: "project", projectId: "proj-1", amountYuan: dec("7500.0000") }]
            },
            {
              id: "reg-4", accountId: "acc-co", version: 4, kind: "correction", status: "pending_review",
              previousRegistrationId: "reg-3", approvalInstanceId: "ap-4", balanceYuan: dec("7600.0000"),
              coveredExecutionIds: ["exec-pay-1"], transferId: null, asOfDate: "2026-12-09",
              evidenceReference: "待复核核对表", reconciliationNote: "待复核", reason: "待复核更正",
              idempotencyKey: "co-4", payloadFingerprint: "fp-4", createdByUserId: "u-fin",
              confirmedByUserId: null, confirmedAt: null, reviewNote: null, closedByUserId: null,
              closedAt: null, closeReason: null, createdAt: new Date("2026-12-09T10:00:00.000Z"),
              sources: []
            }
          ]
        }
      ],
      scopes: [{ scopeKey: "company:co-1", name: "甲公司", companyEntityId: "co-1", kind: "company", active: true }],
      companies: [{ id: "co-1", name: "甲公司" }],
      availableByAccount: new Map([
        ["acc-co", { heldTransferAllocations: [{ amountYuan: dec("300.0000") }] } as never]
      ]),
      approvalLogs: [],
      actorName: id => (id === "u-dir" ? "王主管" : "梁出纳"),
      validPending: new Set(["reg-4"]),
      reviewable: new Set(["reg-4"]),
      reviewerAvailable: true,
      roles: ["finance_director"],
      actorUserId: "u-dir"
    });

    expect(result.heldTransferAmountByScope.get("company:co-1")).toBe("300.0000");

    const allEntries = result.ledgerEntriesByScope.get("company:co-1") ?? [];
    const effective = allEntries.filter(row => row.affectsBalance);
    // Newest first: reg-3 (7500) -> reg-2 (7000) -> exec-pay-1 (8000) -> reg-1 (10000)
    expect(effective.map(row => ({
      kind: row.businessKind,
      change: row.changeYuan,
      balance: row.balanceAfterYuan
    }))).toEqual([
      { kind: "correction", change: "+500.0000", balance: "7500.0000" },
      { kind: "spot_procurement_payment", change: "-1000.0000", balance: "7000.0000" },
      { kind: "contract_payment", change: "-2000.0000", balance: "8000.0000" },
      { kind: "opening", change: null, balance: "10000.0000" }
    ]);

    const contractRow = effective.find(row => row.businessKind === "contract_payment")!;
    expect(contractRow).toMatchObject({
      businessCode: "FK-2026-001",
      payerName: "甲公司",
      payeeName: "宏达劳务公司",
      reason: "主体结构二期进度款",
      detailPath: "/付款管理/pr-1"
    });

    const histRow = allEntries.find(row => row.includedInOpening)!;
    expect(histRow).toMatchObject({
      affectsBalance: false,
      includedInOpening: true,
      changeYuan: null,
      originalAmountYuan: "1500.0000",
      balanceAfterYuan: null
    });

    const pendingRow = allEntries.find(row => row.status === "pending_review")!;
    expect(pendingRow).toMatchObject({
      affectsBalance: false,
      canConfirm: true
    });
  });

  it("完整映射员工暂支、项目现金回流、内部资金转款、垫资到账、本金归还与退款回补", async () => {
    const tx = makeFakeTx({
      employeeProjectLoanEntry: [
        { id: "le-1", loanAccountId: "la-1", entryType: "disbursement", amountCents: 100000n, sourceExpenseClaimId: "claim-loan", sourceRepaymentId: null, fundRegistrationId: "reg-loan", occurredAt: new Date("2026-12-09T01:00:00.000Z"), createdByUserId: "u-keeper", note: "现场借支" }
      ],
      employeeProjectLoanAccount: [{ id: "la-1", userId: "u-emp", projectId: "proj-1", companyEntityId: null }],
      expenseClaim: [{ id: "claim-loan", code: "ZZ-2026-01", claimType: "loan", projectId: "proj-1", applicantNameSnapshot: "赵工", payeeNameSnapshot: null, reason: "工地临时备用金", companyEntityId: null, companyEntityNameSnapshot: null }],
      projectCashReturnRegistration: [
        { id: "cr-1", code: "HL-2026-01", accountId: "acc-cash", openingTreatment: "post_opening_add", status: "confirmed", projectId: "proj-1", registrationId: "reg-cr", reversalRegistrationId: null, sourceKind: "other", linkedCompanyNameSnapshot: null, contractCodeSnapshot: null, contractNameSnapshot: "劳务退费协议", counterpartyName: "云南某工程队", netCashReceivedCents: 250000n, receivedOn: "2026-12-09", evidenceReference: "现金收据01", note: "多余款退回", createdByUserId: "u-keeper", confirmedByUserId: "u-keeper", confirmedAt: new Date("2026-12-09T02:00:00Z"), createdAt: new Date("2026-12-09T02:00:00Z"), reversedAt: null, reversalReason: null }
      ],
      registeredFundTransfer: [
        { id: "tr-1", sourceAccountId: "acc-co", destinationAccountId: "acc-cash", amountYuan: dec("3000.0000"), transferredOn: "2026-12-09", evidenceReference: "公户提现补现金" }
      ],
      registeredFundAdvanceReceipt: [
        { id: "adv-1", code: "DZJK-20261209-001", accountId: "acc-cash", openingTreatment: "post_opening_add", status: "confirmed", registrationId: "reg-adv", reversalRegistrationId: null, contributorKind: "person", contributorNameSnapshot: "林总", projectId: "proj-1", amountYuan: dec("5000.0000"), historicalRepaymentStatus: "unrepaid", historicalRepaidYuan: dec("0.0000"), receivedOn: "2026-12-09", evidenceReference: "股东垫资收条", note: null, createdByUserId: "u-keeper", confirmedByUserId: "u-keeper", confirmedAt: new Date("2026-12-09T04:00:00Z"), createdAt: new Date("2026-12-09T04:00:00Z"), reversedAt: null, reversalReason: null }
      ],
      registeredPrincipalReturnPayment: [
        { id: "prp-1", applicationId: "pra-1", registrationId: "reg-pr", amountYuan: dec("2000.0000"), paidOn: "2026-12-09", evidenceReference: "退还部分垫资", paidByUserId: "u-keeper" }
      ],
      registeredPrincipalReturnApplication: [
        { id: "pra-1", projectId: "proj-1", contributorName: "林总", reason: "项目回款后归还部分垫资" }
      ],
      paymentExecutionRefund: [
        { id: "rf-1", fundRegistrationId: "reg-rf", executionType: "payment_execution", paymentExecutionId: "pe-rf", spotProcurementPaymentExecutionId: null, expenseClaimPaymentExecutionId: null, paymentRequestId: "pr-rf", projectId: "proj-1", amountCents: 50000n, receivedAt: new Date("2026-12-09T00:00:00Z"), reason: "多付工程款退回", evidenceReference: "退款回单01" }
      ],
      paymentExecutionCorrection: [
        { id: "pc-1", fundRegistrationId: "reg-pc", paymentExecutionId: "pe-rf", paymentRequestId: "pr-rf", projectId: "proj-1", correctionReason: "实付金额补差", amountDeltaCents: 20000n, correctedPaidAt: new Date("2026-12-09T00:00:00Z") }
      ],
      paymentRequest: [
        { id: "pr-rf", code: "FK-2026-099", projectId: "proj-1", contractId: "con-rf", affiliateContractFactId: null, paymentMatter: "分包结算付款", amountCalculationExplanation: null }
      ],
      contract: [{ id: "con-rf", code: "HT-099", name: "安装工程分包", counterparty: "兴盛安装队" }],
      project: [{ id: "proj-1", name: "示范项目" }],
      user: [{ id: "u-emp", name: "赵工" }]
    });

    const baseReg = {
      accountId: "acc-cash", approvalInstanceId: null, coveredExecutionIds: [], transferId: null,
      asOfDate: "2026-12-08", evidenceReference: "ref", reconciliationNote: "note", reason: "reason",
      payloadFingerprint: "fp", createdByUserId: "u-keeper", confirmedByUserId: "u-keeper",
      reviewNote: null, closedByUserId: null, closedAt: null, closeReason: null, sources: []
    };

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        { id: "acc-co", scopeKey: "company:co-1", kind: "company", companyEntityId: "co-1", registrations: [] },
        {
          id: "acc-cash",
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          registrations: [
            { ...baseReg, id: "reg-open", version: 1, kind: "opening", status: "confirmed", previousRegistrationId: null, balanceYuan: dec("10000.0000"), idempotencyKey: "1", confirmedAt: new Date("2026-12-08T01:00:00Z"), createdAt: new Date("2026-12-08T01:00:00Z") },
            { ...baseReg, id: "reg-loan", version: 2, kind: "employee_loan_disbursement", status: "confirmed", previousRegistrationId: "reg-open", balanceYuan: dec("9000.0000"), idempotencyKey: "2", confirmedAt: new Date("2026-12-09T01:00:00Z"), createdAt: new Date("2026-12-09T01:00:00Z") },
            { ...baseReg, id: "reg-cr", version: 3, kind: "cash_return_receipt", status: "confirmed", previousRegistrationId: "reg-loan", balanceYuan: dec("11500.0000"), idempotencyKey: "3", confirmedAt: new Date("2026-12-09T02:00:00Z"), createdAt: new Date("2026-12-09T02:00:00Z") },
            { ...baseReg, id: "reg-tr", version: 4, kind: "transfer", status: "confirmed", previousRegistrationId: "reg-cr", transferId: "tr-1", balanceYuan: dec("14500.0000"), idempotencyKey: "4", confirmedAt: new Date("2026-12-09T03:00:00Z"), createdAt: new Date("2026-12-09T03:00:00Z") },
            { ...baseReg, id: "reg-adv", version: 5, kind: "advance_receipt", status: "confirmed", previousRegistrationId: "reg-tr", balanceYuan: dec("19500.0000"), idempotencyKey: "5", confirmedAt: new Date("2026-12-09T04:00:00Z"), createdAt: new Date("2026-12-09T04:00:00Z") },
            { ...baseReg, id: "reg-pr", version: 6, kind: "principal_return", status: "confirmed", previousRegistrationId: "reg-adv", balanceYuan: dec("17500.0000"), idempotencyKey: "6", confirmedAt: new Date("2026-12-09T05:00:00Z"), createdAt: new Date("2026-12-09T05:00:00Z") },
            { ...baseReg, id: "reg-rf", version: 7, kind: "payment_refund", status: "confirmed", previousRegistrationId: "reg-pr", balanceYuan: dec("18000.0000"), idempotencyKey: "7", confirmedAt: new Date("2026-12-09T06:00:00Z"), createdAt: new Date("2026-12-09T06:00:00Z") },
            { ...baseReg, id: "reg-pc", version: 8, kind: "payment_correction", status: "confirmed", previousRegistrationId: "reg-rf", balanceYuan: dec("17800.0000"), idempotencyKey: "8", confirmedAt: new Date("2026-12-09T07:00:00Z"), createdAt: new Date("2026-12-09T07:00:00Z") }
          ]
        }
      ],
      scopes: [
        { scopeKey: "company:co-1", name: "甲公司", companyEntityId: "co-1", kind: "company", active: true },
        { scopeKey: "public_cash", name: "公共现金", companyEntityId: null, kind: "public_cash", active: true }
      ],
      companies: [{ id: "co-1", name: "甲公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "杨颖",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["comprehensive_director"],
      actorUserId: "u-keeper"
    });

    const rows = result.ledgerEntriesByScope.get("public_cash") ?? [];
    const byId = new Map(rows.map(row => [row.registrationId, row]));

    expect(byId.get("reg-loan")).toMatchObject({
      businessKind: "employee_loan_disbursement", direction: "outflow", changeYuan: "-1000.0000",
      payerName: "公共现金", payeeName: "赵工", businessCode: "ZZ-2026-01", detailPath: "/费用与报销/claim-loan"
    });
    expect(byId.get("reg-cr")).toMatchObject({
      businessKind: "cash_return_receipt", direction: "inflow", changeYuan: "+2500.0000",
      payerName: "云南某工程队", payeeName: "公共现金", businessCode: "HL-2026-01",
      detailPath: "/资金账户/项目现金回流/cr-1", detailActionLabel: "查看原单"
    });
    expect(byId.get("reg-tr")).toMatchObject({
      businessKind: "transfer_in", direction: "inflow", changeYuan: "+3000.0000",
      payerName: "甲公司", payeeName: "公共现金", detailPath: "/资金账户?tab=transfers"
    });
    expect(byId.get("reg-adv")).toMatchObject({
      businessKind: "advance_receipt", direction: "inflow", changeYuan: "+5000.0000",
      payerName: "林总", payeeName: "公共现金", businessCode: "DZJK-20261209-001",
      detailPath: "/资金账户/垫资借款/adv-1", detailActionLabel: "查看原单"
    });
    expect(byId.get("reg-pr")).toMatchObject({
      businessKind: "principal_return", direction: "outflow", changeYuan: "-2000.0000",
      payerName: "公共现金", payeeName: "林总", detailPath: "/垫资本金归还/pra-1"
    });
    expect(byId.get("reg-rf")).toMatchObject({
      businessKind: "payment_refund", direction: "inflow", changeYuan: "+500.0000",
      payerName: "兴盛安装队", payeeName: "公共现金", businessCode: "FK-2026-099", detailPath: "/付款管理/pr-rf"
    });
    expect(byId.get("reg-pc")).toMatchObject({
      businessKind: "payment_correction", direction: "outflow", changeYuan: "-200.0000",
      payerName: "公共现金", payeeName: "兴盛安装队", businessCode: "FK-2026-099", detailPath: "/付款管理/pr-rf"
    });
  });

  it("完整映射线下已付补录（期初后扣减、冲销回补及已含期初历史补录）并可一键跳转原单", async () => {
    const tx = makeFakeTx({
      offlinePaidBackfillRecord: [
        {
          id: "ob-post-1",
          code: "BL-20261209-001",
          accountId: "acc-cash",
          businessType: "expense_reimbursement",
          openingTreatment: "post_opening_deduct",
          status: "reversed",
          paidAmountCents: 120000n,
          projectId: "proj-1",
          projectNameSnapshot: "昆明示范项目",
          payeeName: "李师傅",
          paidOn: "2026-12-08",
          summary: "工地临时维修现金报销",
          reason: "线下老板已签批并付现金",
          offlineDocumentNo: "PZ-2026-088",
          paymentRegistrationId: "reg-ob-pay",
          reversalRegistrationId: "reg-ob-rev",
          createdByUserId: "u-keeper",
          confirmedByUserId: "u-keeper",
          confirmedAt: new Date("2026-12-09T02:00:00Z"),
          createdAt: new Date("2026-12-09T02:00:00Z"),
          reversedAt: new Date("2026-12-09T04:00:00Z"),
          reversalReason: "金额录错需冲销重录"
        },
        {
          id: "ob-hist-1",
          code: "BL-20261209-002",
          accountId: "acc-cash",
          businessType: "incidental_expense",
          openingTreatment: "included_in_opening",
          status: "confirmed",
          paidAmountCents: 68000n,
          projectId: null,
          projectNameSnapshot: null,
          payeeName: "顺丰速运",
          paidOn: "2026-12-05",
          summary: "期初前历史快递杂费",
          reason: "已在12月8日期初余额扣除，补录归档",
          offlineDocumentNo: "KD-1205",
          paymentRegistrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-09T03:00:00Z"),
          createdAt: new Date("2026-12-09T02:30:00Z"),
          reversedAt: null,
          reversalReason: null
        }
      ]
    });

    const baseReg = {
      accountId: "acc-cash", approvalInstanceId: null, coveredExecutionIds: [], transferId: null,
      asOfDate: "2026-12-08", evidenceReference: "ref", reconciliationNote: "note", reason: "reason",
      payloadFingerprint: "fp", createdByUserId: "u-keeper", confirmedByUserId: "u-keeper",
      reviewNote: null, closedByUserId: null, closedAt: null, closeReason: null, sources: []
    };

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-cash",
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          registrations: [
            { ...baseReg, id: "reg-open", version: 1, kind: "opening", status: "confirmed", previousRegistrationId: null, balanceYuan: dec("10000.0000"), idempotencyKey: "1", confirmedAt: new Date("2026-12-08T01:00:00Z"), createdAt: new Date("2026-12-08T01:00:00Z") },
            { ...baseReg, id: "reg-ob-pay", version: 2, kind: "offline_backfill_payment", status: "confirmed", previousRegistrationId: "reg-open", balanceYuan: dec("8800.0000"), idempotencyKey: "2", confirmedAt: new Date("2026-12-09T02:00:00Z"), createdAt: new Date("2026-12-09T02:00:00Z") },
            { ...baseReg, id: "reg-ob-rev", version: 3, kind: "offline_backfill_reversal", status: "confirmed", previousRegistrationId: "reg-ob-pay", balanceYuan: dec("10000.0000"), idempotencyKey: "3", confirmedAt: new Date("2026-12-09T04:00:00Z"), createdAt: new Date("2026-12-09T04:00:00Z") }
          ]
        }
      ],
      scopes: [{ scopeKey: "public_cash", name: "公共现金", companyEntityId: null, kind: "public_cash", active: true }],
      companies: [],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: id => (id === "u-cashier" ? "梁出纳" : id === "u-fin-dir" ? "王主管" : "杨颖"),
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["comprehensive_director"],
      actorUserId: "u-keeper"
    });

    const rows = result.ledgerEntriesByScope.get("public_cash") ?? [];
    const byId = new Map(rows.map(row => [row.id, row]));

    expect(byId.get("reg:reg-ob-pay")).toMatchObject({
      businessKind: "offline_backfill_payment",
      businessKindLabel: "线下已付补录",
      direction: "outflow",
      changeYuan: "-1200.0000",
      balanceAfterYuan: "8800.0000",
      occurredDate: "2026-12-08",
      businessCode: "BL-20261209-001",
      projectName: "昆明示范项目",
      payerName: "公共现金",
      payeeName: "李师傅",
      evidenceReference: "PZ-2026-088",
      detailPath: "/线下已付补录/ob-post-1",
      detailActionLabel: "查看原单"
    });

    expect(byId.get("reg:reg-ob-rev")).toMatchObject({
      businessKind: "offline_backfill_reversal",
      businessKindLabel: "线下补录冲销",
      direction: "inflow",
      changeYuan: "+1200.0000",
      balanceAfterYuan: "10000.0000",
      payerName: "李师傅",
      payeeName: "公共现金",
      reason: "金额录错需冲销重录",
      detailPath: "/线下已付补录/ob-post-1"
    });

    expect(byId.get("offline:ob-hist-1")).toMatchObject({
      entrySource: "offline_backfill",
      businessKind: "offline_backfill_payment",
      affectsBalance: false,
      includedInOpening: true,
      changeYuan: null,
      originalAmountYuan: "680.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-12-05",
      projectName: "公司日常",
      payerName: "公共现金",
      payeeName: "顺丰速运",
      detailPath: "/线下已付补录/ob-hist-1"
    });
  });

  it("完整映射三类历史收款补录（included_in_opening）及垫资冲销/营业外收入入账与冲销，绝不跌落为 correction (#689)", async () => {
    const tx = makeFakeTx({
      projectCashReturnRegistration: [
        {
          id: "cr-hist-1",
          code: "XJHL-20261120-001",
          accountId: "acc-cash",
          openingTreatment: "included_in_opening",
          status: "confirmed",
          projectId: "proj-hist-cr",
          registrationId: null,
          reversalRegistrationId: null,
          sourceKind: "inside_contract",
          linkedCompanyNameSnapshot: "甲公司",
          contractCodeSnapshot: "HT-HIST-01",
          contractNameSnapshot: "历史劳务合同",
          counterpartyName: "历史供应商",
          netCashReceivedCents: 980000n,
          receivedOn: "2026-11-20",
          evidenceReference: "历史回流收据01",
          note: "接管前现金回流补录",
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-09T01:00:00Z"),
          createdAt: new Date("2026-12-09T00:30:00Z"),
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "cr-hist-pending",
          code: "XJHL-20261121-002",
          accountId: "acc-cash",
          openingTreatment: "included_in_opening",
          status: "pending_review",
          projectId: "proj-hist-cr",
          registrationId: null,
          reversalRegistrationId: null,
          sourceKind: "other",
          linkedCompanyNameSnapshot: null,
          contractCodeSnapshot: null,
          contractNameSnapshot: null,
          counterpartyName: "待复核回流方",
          netCashReceivedCents: 100000n,
          receivedOn: "2026-11-21",
          evidenceReference: "待复核",
          note: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: null,
          confirmedAt: null,
          createdAt: new Date("2026-12-09T01:10:00Z"),
          reversedAt: null,
          reversalReason: null
        }
      ],
      registeredFundAdvanceReceipt: [
        {
          id: "adv-post-1",
          code: "DZJK-20261209-001",
          accountId: "acc-cash",
          openingTreatment: "post_opening_add",
          status: "reversed",
          registrationId: "reg-adv-in",
          reversalRegistrationId: "reg-adv-rev",
          contributorKind: "person",
          contributorNameSnapshot: "林总",
          projectId: "proj-1",
          amountYuan: dec("5000.0000"),
          historicalRepaymentStatus: "unrepaid",
          historicalRepaidYuan: dec("0.0000"),
          receivedOn: "2026-12-09",
          evidenceReference: "垫资收据01",
          note: "日常垫资",
          createdByUserId: "u-keeper",
          confirmedByUserId: "u-keeper",
          confirmedAt: new Date("2026-12-09T02:00:00Z"),
          createdAt: new Date("2026-12-09T02:00:00Z"),
          reversedAt: new Date("2026-12-09T03:00:00Z"),
          reversalReason: "录错账号冲销"
        },
        {
          id: "adv-hist-1",
          code: "DZJK-20261118-001",
          accountId: "acc-cash",
          openingTreatment: "included_in_opening",
          status: "confirmed",
          registrationId: null,
          reversalRegistrationId: null,
          contributorKind: "person",
          contributorNameSnapshot: "王股东",
          projectId: "proj-hist-adv",
          amountYuan: dec("20000.0000"),
          historicalRepaymentStatus: "partial",
          historicalRepaidYuan: dec("5000.0000"),
          receivedOn: "2026-11-18",
          evidenceReference: "历史垫资借条01",
          note: "接管前部分归还的历史垫资",
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-09T01:30:00Z"),
          createdAt: new Date("2026-12-09T01:20:00Z"),
          reversedAt: null,
          reversalReason: null
        }
      ],
      nonOperatingIncomeRegistration: [
        {
          id: "noi-post-1",
          code: "YYW-20261209-001",
          accountId: "acc-cash",
          openingTreatment: "post_opening_add",
          status: "reversed",
          projectId: "proj-1",
          projectNameSnapshot: "一号项目",
          incomeCategory: "scrap_sale",
          payerName: "废钢回收公司",
          amountCents: 300000n,
          receivedOn: "2026-12-09",
          evidenceReference: "废钢过磅单01",
          note: "工地废钢筋变卖",
          registrationId: "reg-noi-in",
          reversalRegistrationId: "reg-noi-rev",
          createdByUserId: "u-keeper",
          confirmedByUserId: "u-keeper",
          confirmedAt: new Date("2026-12-09T04:00:00Z"),
          createdAt: new Date("2026-12-09T04:00:00Z"),
          reversedAt: new Date("2026-12-09T05:00:00Z"),
          reversalReason: "收款金额有误冲销"
        },
        {
          id: "noi-hist-1",
          code: "YYW-20261115-001",
          accountId: "acc-cash",
          openingTreatment: "included_in_opening",
          status: "confirmed",
          projectId: "proj-hist-noi",
          projectNameSnapshot: null,
          incomeCategory: "insurance_claim",
          payerName: "人保财险",
          amountCents: 1200000n,
          receivedOn: "2026-11-15",
          evidenceReference: "理赔结案通知书",
          note: "接管前设备保险理赔款",
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-09T01:45:00Z"),
          createdAt: new Date("2026-12-09T01:40:00Z"),
          reversedAt: null,
          reversalReason: null
        }
      ],
      project: [
        { id: "proj-1", name: "一号项目" },
        { id: "proj-hist-cr", name: "历史回流项目" },
        { id: "proj-hist-adv", name: "历史垫资项目" },
        { id: "proj-hist-noi", name: "历史理赔项目" }
      ],
      user: [
        { id: "u-cashier", name: "梁出纳" },
        { id: "u-fin-dir", name: "王主管" }
      ]
    });

    const baseReg = {
      accountId: "acc-cash", approvalInstanceId: null, coveredExecutionIds: [], transferId: null,
      asOfDate: "2026-12-08", evidenceReference: "ref", reconciliationNote: "note", reason: "reason",
      payloadFingerprint: "fp", createdByUserId: "u-keeper", confirmedByUserId: "u-keeper",
      reviewNote: null, closedByUserId: null, closedAt: null, closeReason: null, sources: []
    };

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-cash",
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          registrations: [
            { ...baseReg, id: "reg-open", version: 1, kind: "opening", status: "confirmed", previousRegistrationId: null, balanceYuan: dec("10000.0000"), idempotencyKey: "1", confirmedAt: new Date("2026-12-08T01:00:00Z"), createdAt: new Date("2026-12-08T01:00:00Z") },
            { ...baseReg, id: "reg-adv-in", version: 2, kind: "advance_receipt", status: "confirmed", previousRegistrationId: "reg-open", balanceYuan: dec("15000.0000"), idempotencyKey: "2", confirmedAt: new Date("2026-12-09T02:00:00Z"), createdAt: new Date("2026-12-09T02:00:00Z") },
            { ...baseReg, id: "reg-adv-rev", version: 3, kind: "advance_reversal", status: "confirmed", previousRegistrationId: "reg-adv-in", balanceYuan: dec("10000.0000"), idempotencyKey: "3", confirmedAt: new Date("2026-12-09T03:00:00Z"), createdAt: new Date("2026-12-09T03:00:00Z") },
            { ...baseReg, id: "reg-noi-in", version: 4, kind: "non_operating_income_receipt", status: "confirmed", previousRegistrationId: "reg-adv-rev", balanceYuan: dec("13000.0000"), idempotencyKey: "4", confirmedAt: new Date("2026-12-09T04:00:00Z"), createdAt: new Date("2026-12-09T04:00:00Z") },
            { ...baseReg, id: "reg-noi-rev", version: 5, kind: "non_operating_income_reversal", status: "confirmed", previousRegistrationId: "reg-noi-in", balanceYuan: dec("10000.0000"), idempotencyKey: "5", confirmedAt: new Date("2026-12-09T05:00:00Z"), createdAt: new Date("2026-12-09T05:00:00Z") }
          ]
        }
      ],
      scopes: [{ scopeKey: "public_cash", name: "公共现金", companyEntityId: null, kind: "public_cash", active: true }],
      companies: [],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "杨颖",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["comprehensive_director"],
      actorUserId: "u-keeper"
    });

    const rows = result.ledgerEntriesByScope.get("public_cash") ?? [];
    const byId = new Map(rows.map(row => [row.id, row]));

    // None of the new kinds may fall back to "correction"
    expect(rows.filter(row => row.businessKind === "correction")).toHaveLength(0);
    // Pending historical cash return must NOT leak into ledger
    expect(byId.has("cash-return:cr-hist-pending")).toBe(false);

    expect(byId.get("reg:reg-adv-rev")).toMatchObject({
      businessKind: "advance_reversal",
      businessKindLabel: "垫资/借款冲销",
      affectsBalance: true,
      direction: "outflow",
      changeYuan: "-5000.0000",
      balanceAfterYuan: "10000.0000",
      businessCode: "DZJK-20261209-001",
      payerName: "公共现金",
      payeeName: "林总",
      reason: "录错账号冲销",
      detailPath: "/资金账户/垫资借款/adv-post-1",
      detailActionLabel: "查看原单"
    });

    expect(byId.get("reg:reg-noi-in")).toMatchObject({
      businessKind: "non_operating_income",
      businessKindLabel: "营业外收入",
      affectsBalance: true,
      direction: "inflow",
      changeYuan: "+3000.0000",
      balanceAfterYuan: "13000.0000",
      businessCode: "YYW-20261209-001",
      projectName: "一号项目",
      payerName: "废钢回收公司",
      payeeName: "公共现金",
      detailPath: "/资金账户/营业外收入/noi-post-1",
      detailActionLabel: "查看原单"
    });

    expect(byId.get("reg:reg-noi-rev")).toMatchObject({
      businessKind: "non_operating_income_reversal",
      businessKindLabel: "营业外收入冲销",
      affectsBalance: true,
      direction: "outflow",
      changeYuan: "-3000.0000",
      balanceAfterYuan: "10000.0000",
      businessCode: "YYW-20261209-001",
      payerName: "公共现金",
      payeeName: "废钢回收公司",
      reason: "收款金额有误冲销",
      detailPath: "/资金账户/营业外收入/noi-post-1",
      detailActionLabel: "查看原单"
    });

    expect(byId.get("cash-return:cr-hist-1")).toMatchObject({
      entrySource: "cash_return",
      businessKind: "cash_return_receipt",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "9800.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-11-20",
      businessCode: "XJHL-20261120-001",
      projectName: "历史回流项目",
      payerName: "历史供应商",
      payeeName: "公共现金",
      actorName: "梁出纳",
      confirmedByName: "王主管",
      detailPath: "/资金账户/项目现金回流/cr-hist-1",
      detailActionLabel: "查看原单"
    });

    expect(byId.get("advance:adv-hist-1")).toMatchObject({
      entrySource: "advance_receipt",
      businessKind: "advance_receipt",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "20000.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-11-18",
      businessCode: "DZJK-20261118-001",
      projectName: "历史垫资项目",
      payerName: "王股东",
      payeeName: "公共现金",
      actorName: "梁出纳",
      confirmedByName: "王主管",
      detailPath: "/资金账户/垫资借款/adv-hist-1",
      detailActionLabel: "查看原单"
    });

    expect(byId.get("non-operating-income:noi-hist-1")).toMatchObject({
      entrySource: "non_operating_income",
      businessKind: "non_operating_income",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "12000.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-11-15",
      businessCode: "YYW-20261115-001",
      projectName: "历史理赔项目",
      payerName: "人保财险",
      payeeName: "公共现金",
      actorName: "梁出纳",
      confirmedByName: "王主管",
      detailPath: "/资金账户/营业外收入/noi-hist-1",
      detailActionLabel: "查看原单"
    });
  });

  it("输出已含期初（included_in_opening）的 BX/LXFY/LXFK 运营实付与 JK 暂支放款，且不改变实时余额", async () => {
    const tx = makeFakeTx({
      registeredOperationalPayment: [
        {
          id: "op-lxfy-1",
          accountId: "acc-cash",
          registrationId: null,
          openingTreatment: "included_in_opening",
          openingReason: "12月7日前公共现金已线下付清",
          openingEvidence: "现金收据01",
          expenseExecutionId: "exec-lxfy-1",
          spotExecutionId: null,
          projectId: "proj-1",
          originalDebtorCompanyId: "co-1",
          actualPayerCompanyId: null,
          actualPayerName: "公共现金",
          actorUserId: "u-keeper",
          amountCents: 60000n,
          paidAt: new Date("2026-11-03T00:00:00.000Z"),
          createdAt: new Date("2026-12-10T10:00:00.000Z")
        },
        {
          id: "op-lxfk-1",
          accountId: "acc-cash",
          registrationId: null,
          openingTreatment: "included_in_opening",
          openingReason: "12月7日前零星材料现金付讫",
          openingEvidence: null,
          expenseExecutionId: null,
          spotExecutionId: "spot-exec-1",
          projectId: "proj-1",
          originalDebtorCompanyId: null,
          actualPayerCompanyId: null,
          actualPayerName: "公共现金",
          actorUserId: "u-keeper",
          amountCents: 120000n,
          paidAt: new Date("2026-11-08T00:00:00.000Z"),
          createdAt: new Date("2026-12-10T10:05:00.000Z")
        }
      ],
      expenseClaimPaymentExecution: [
        {
          id: "exec-lxfy-1",
          expenseClaimId: "claim-lxfy-1",
          amountCents: 60000n,
          paidAt: new Date("2026-11-03T00:00:00.000Z"),
          note: "历史线下核销",
          recordedByUserId: "u-keeper"
        }
      ],
      spotProcurementPaymentExecution: [
        {
          id: "spot-exec-1",
          paymentId: "spot-pay-1",
          amountCents: 120000n,
          paidAt: new Date("2026-11-08T00:00:00.000Z"),
          executedByUserId: "u-keeper"
        }
      ],
      spotProcurementPayment: [
        {
          id: "spot-pay-1",
          code: "LXFK-20261108-001",
          projectId: "proj-1",
          procurementId: "proc-1",
          merchantNameSnapshot: "五金建材店",
          payeeNameSnapshot: "五金建材店",
          paymentNote: "施工辅材",
          originalDebtorCompanyId: null
        }
      ],
      spotProcurement: [{ id: "proc-1", code: "LXCG-001" }],
      employeeProjectLoanEntry: [
        {
          id: "loan-entry-1",
          loanAccountId: "loan-acc-1",
          entryType: "disbursement",
          amountCents: 500000n,
          sourceExpenseClaimId: "claim-jk-1",
          sourceRepaymentId: null,
          fundAccountId: "acc-cash",
          fundRegistrationId: null,
          openingTreatment: "included_in_opening",
          openingReason: "12月7日前现金借支核销",
          openingEvidence: "借条第02号",
          occurredAt: new Date("2026-11-12T00:00:00.000Z"),
          createdAt: new Date("2026-12-10T10:10:00.000Z"),
          createdByUserId: "u-keeper",
          note: "备用金"
        }
      ],
      employeeProjectLoanAccount: [
        { id: "loan-acc-1", userId: "u-emp", projectId: "proj-1", companyEntityId: null }
      ],
      expenseClaim: [
        {
          id: "claim-lxfy-1",
          code: "LXFY-20261103-001",
          claimType: "incidental_expense",
          projectId: "proj-1",
          applicantNameSnapshot: "王经办",
          payeeNameSnapshot: "保洁服务部",
          reason: "工地临时清理费",
          companyEntityId: "co-1",
          companyEntityNameSnapshot: "甲公司"
        },
        {
          id: "claim-jk-1",
          code: "JK-20261112-001",
          claimType: "loan",
          projectId: "proj-1",
          applicantNameSnapshot: "赵现场",
          payeeNameSnapshot: null,
          reason: "项目备用金",
          companyEntityId: null,
          companyEntityNameSnapshot: null
        }
      ],
      project: [{ id: "proj-1", name: "测试工程项目" }],
      user: [
        { id: "u-keeper", name: "杨保管" },
        { id: "u-emp", name: "赵现场" }
      ]
    });

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-cash",
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          registrations: [
            {
              id: "reg-1",
              accountId: "acc-cash",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              approvalInstanceId: null,
              balanceYuan: dec("10000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-07",
              evidenceReference: "盘点表",
              reconciliationNote: "已核对",
              reason: "期初核对",
              idempotencyKey: "k-1",
              payloadFingerprint: "fp-1",
              createdByUserId: "u-keeper",
              confirmedByUserId: "u-keeper",
              confirmedAt: new Date("2026-12-07T08:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-07T08:00:00.000Z"),
              sources: []
            }
          ]
        }
      ],
      scopes: [{ scopeKey: "public_cash", name: "公共现金", companyEntityId: null, kind: "public_cash", active: true }],
      companies: [{ id: "co-1", name: "甲公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: (id) => (id === "u-keeper" ? "杨保管" : "未知"),
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["comprehensive_director"],
      actorUserId: "u-keeper"
    });

    const entries = result.ledgerEntriesByScope.get("public_cash") ?? [];
    const byId = new Map(entries.map(e => [e.id, e]));

    expect(byId.get("op-opening:op-lxfy-1")).toMatchObject({
      entrySource: "operational_payment",
      businessKind: "incidental_expense",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "600.0000",
      balanceAfterYuan: null,
      businessCode: "LXFY-20261103-001",
      detailPath: "/费用与报销/claim-lxfy-1",
      detailActionLabel: "查看原单"
    });

    expect(byId.get("op-opening:op-lxfk-1")).toMatchObject({
      entrySource: "operational_payment",
      businessKind: "spot_procurement_payment",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "1200.0000",
      balanceAfterYuan: null,
      businessCode: "LXFK-20261108-001",
      detailPath: "/零星材料付款/spot-pay-1",
      detailActionLabel: "查看原单"
    });

    expect(byId.get("loan-opening:loan-entry-1")).toMatchObject({
      entrySource: "employee_loan",
      businessKind: "employee_loan_disbursement",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "5000.0000",
      balanceAfterYuan: null,
      businessCode: "JK-20261112-001",
      payeeName: "赵现场",
      detailPath: "/费用与报销/claim-jk-1",
      detailActionLabel: "查看原单"
    });

    // Running balance on opening baseline remains 10000.0000 untouched
    expect(byId.get("reg:reg-1")?.balanceAfterYuan).toBe("10000.0000");
  });

  it("maps company_transfer_out/in and reversal registrations to fund account ledger entries with deep links", async () => {
    const srcAccountId = "acc-company-a";
    const dstAccountId = "acc-company-b";
    const transferId = "ct-v2-100";
    const execId = "ct-exec-100";

    const mockTx = {
      registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
      employeeProjectLoanEntry: { findMany: jest.fn().mockResolvedValue([]) },
      employeeLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
      projectCashReturnRegistration: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAdvanceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnPayment: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      offlinePaidBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
      nonOperatingIncomeRegistration: { findMany: jest.fn().mockResolvedValue([]) },
      projectUpstreamFundFact: { findMany: jest.fn().mockResolvedValue([]) },
      registeredCompanyTransferExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: execId,
            transferId,
            sourceAccountId: srcAccountId,
            destinationAccountId: dstAccountId,
            sourceRegistrationId: "reg-a-out",
            destinationRegistrationId: "reg-b-in",
            sourceReversalRegistrationId: "reg-a-out-rev",
            destinationReversalRegistrationId: "reg-b-in-rev",
            amountCents: 250000n,
            paidOn: "2026-12-14",
            status: "reversed",
            executedByUserId: "u-cashier",
            executedAsDirectorProxy: false,
            directorProxyReason: null,
            reversedAt: new Date("2026-12-14T10:00:00.000Z"),
            reversedByUserId: "u-director",
            reversalReason: "银行退票冲销"
          }
        ])
      },
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: transferId,
            code: "HZ-20261214-ABCD1234",
            kind: "loan",
            reason: "临时工程周转调剂",
            sourceCompanyId: "comp-a",
            destinationCompanyId: "comp-b",
            sourceProjectId: null,
            destinationProjectId: "proj-1",
            frozenParties: {
              source: { name: "甲建工有限公司" },
              destination: { name: "乙建工有限公司" }
            }
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-cashier", name: "张出纳" },
          { id: "u-director", name: "王主管" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一号标段" }])
      }
    };

    const mkReg = (
      id: string,
      accountId: string,
      version: number,
      kind: string,
      balanceYuan: string,
      previousRegistrationId: string | null,
      createdByUserId: string
    ) => ({
      id,
      accountId,
      version,
      kind,
      status: "confirmed",
      previousRegistrationId,
      approvalInstanceId: null,
      balanceYuan: new Prisma.Decimal(balanceYuan),
      coveredExecutionIds: [],
      transferId: null,
      asOfDate: "2026-12-01",
      evidenceReference: "HZ-20261214-ABCD1234",
      reconciliationNote: kind,
      reason: "公司互转",
      idempotencyKey: `idem-${id}`,
      payloadFingerprint: "a".repeat(64),
      createdByUserId,
      confirmedByUserId: createdByUserId,
      confirmedAt: new Date(`2026-12-14T0${version}:00:00.000Z`),
      reviewNote: null,
      closedByUserId: null,
      closedAt: null,
      closeReason: null,
      createdAt: new Date(`2026-12-14T0${version}:00:00.000Z`),
      sources: [
        {
          id: `src-${id}`,
          registrationId: id,
          lineNo: 1,
          amountYuan: new Prisma.Decimal(balanceYuan),
          sourceStatus: "known",
          sourceName: "自有资金",
          projectStatus: "pending",
          projectId: null,
          previousSourceBatchId: null,
          receivedTransferLineId: null
        }
      ]
    });

    const result = await buildFundAccountHistoryDetails({
      tx: mockTx as never,
      persisted: [
        {
          id: srcAccountId,
          scopeKey: "company:comp-a",
          kind: "company",
          companyEntityId: "comp-a",
          registrations: [
            mkReg("reg-a-open", srcAccountId, 1, "opening", "10000.0000", null, "u-director"),
            mkReg("reg-a-out", srcAccountId, 2, "company_transfer_out", "7500.0000", "reg-a-open", "u-cashier"),
            mkReg("reg-a-out-rev", srcAccountId, 3, "company_transfer_out_reversal", "10000.0000", "reg-a-out", "u-director")
          ]
        },
        {
          id: dstAccountId,
          scopeKey: "company:comp-b",
          kind: "company",
          companyEntityId: "comp-b",
          registrations: [
            mkReg("reg-b-open", dstAccountId, 1, "opening", "5000.0000", null, "u-director"),
            mkReg("reg-b-in", dstAccountId, 2, "company_transfer_in", "7500.0000", "reg-b-open", "u-cashier"),
            mkReg("reg-b-in-rev", dstAccountId, 3, "company_transfer_in_reversal", "5000.0000", "reg-b-in", "u-director")
          ]
        }
      ],
      scopes: [
        { scopeKey: "company:comp-a", name: "甲建工有限公司", companyEntityId: "comp-a", kind: "company", active: true },
        { scopeKey: "company:comp-b", name: "乙建工有限公司", companyEntityId: "comp-b", kind: "company", active: true }
      ],
      companies: [
        { id: "comp-a", name: "甲建工有限公司" },
        { id: "comp-b", name: "乙建工有限公司" }
      ],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "系统",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_director"],
      actorUserId: "u-director"
    });

    const entriesA = new Map((result.ledgerEntriesByScope.get("company:comp-a") ?? []).map(e => [e.id, e]));
    const entriesB = new Map((result.ledgerEntriesByScope.get("company:comp-b") ?? []).map(e => [e.id, e]));

    expect(entriesA.get("reg:reg-a-out")).toMatchObject({
      businessKind: "company_transfer_out",
      businessKindLabel: "公司互转转出",
      direction: "outflow",
      changeYuan: "-2500.0000",
      balanceAfterYuan: "7500.0000",
      businessCode: "HZ-20261214-ABCD1234",
      payerName: "甲建工有限公司",
      payeeName: "乙建工有限公司",
      detailPath: `/公司互转台账?recordId=${transferId}`,
      detailActionLabel: "查看互转单"
    });
    expect(entriesA.get("reg:reg-a-out-rev")).toMatchObject({
      businessKind: "company_transfer_out_reversal",
      businessKindLabel: "公司互转转出冲销",
      direction: "inflow",
      changeYuan: "+2500.0000",
      balanceAfterYuan: "10000.0000",
      reason: "银行退票冲销",
      detailPath: `/公司互转台账?recordId=${transferId}`
    });
    expect(entriesB.get("reg:reg-b-in")).toMatchObject({
      businessKind: "company_transfer_in",
      businessKindLabel: "公司互转转入",
      direction: "inflow",
      changeYuan: "+2500.0000",
      balanceAfterYuan: "7500.0000",
      projectId: "proj-1",
      projectName: "一号标段",
      payerName: "甲建工有限公司",
      payeeName: "乙建工有限公司",
      detailPath: `/公司互转台账?recordId=${transferId}`
    });
    expect(entriesB.get("reg:reg-b-in-rev")).toMatchObject({
      businessKind: "company_transfer_in_reversal",
      businessKindLabel: "公司互转转入冲销",
      direction: "outflow",
      changeYuan: "-2500.0000",
      balanceAfterYuan: "5000.0000",
      reason: "银行退票冲销",
      detailPath: `/公司互转台账?recordId=${transferId}`
    });
  });

  it("映射对上合同工程款到账 / 更正 / 冲减及已含期初折叠记录（含施工企业、项目、合同结算发票摘要与项目总览跳转路径，且绝不跌落 correction）", async () => {
    const tx = makeFakeTx({
      projectUpstreamFundFact: [
        {
          id: "upward-in-1",
          projectId: "proj-up-1",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-12-10T02:00:00.000Z"),
          amountCents: 20000000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-1",
          affiliateCompanyContractId: "aff-con-1",
          affiliateSettlementFactId: "aff-set-1",
          invoiceRecordId: "inv-1",
          affiliateNameSnapshot: "华建施工有限公司",
          description: "一期主体进度款转我方",
          evidenceReference: "网银回单-20261210-001",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-up",
          fundRegistrationId: "reg-up-in",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-cashier",
          confirmedByUserId: "u-cashier",
          confirmedAt: new Date("2026-12-10T02:10:00.000Z"),
          createdAt: new Date("2026-12-10T02:05:00.000Z")
        },
        {
          id: "upward-corr-1",
          projectId: "proj-up-1",
          factType: "affiliate_remittance_to_company",
          entryKind: "correction",
          adjustsFactId: "upward-in-1",
          effectDirection: "increase",
          occurredAt: new Date("2026-12-11T02:00:00.000Z"),
          amountCents: 18500000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-1",
          affiliateCompanyContractId: "aff-con-1",
          affiliateSettlementFactId: "aff-set-1",
          invoiceRecordId: "inv-1",
          affiliateNameSnapshot: "华建施工有限公司",
          description: "核对银行回单金额调减 15000 元",
          evidenceReference: "网银回单-20261211-002",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-up",
          fundRegistrationId: "reg-up-corr",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-11T02:10:00.000Z"),
          createdAt: new Date("2026-12-11T02:05:00.000Z")
        },
        {
          id: "upward-rev-1",
          projectId: "proj-up-1",
          factType: "affiliate_remittance_to_company",
          entryKind: "reversal",
          adjustsFactId: "upward-corr-1",
          effectDirection: "decrease",
          occurredAt: new Date("2026-12-12T02:00:00.000Z"),
          amountCents: 18500000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-1",
          affiliateCompanyContractId: "aff-con-1",
          affiliateSettlementFactId: "aff-set-1",
          invoiceRecordId: "inv-1",
          affiliateNameSnapshot: "华建施工有限公司",
          description: "换收款公司整笔红冲",
          evidenceReference: "红冲依据-20261212",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-up",
          fundRegistrationId: "reg-up-rev",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-12T02:10:00.000Z"),
          createdAt: new Date("2026-12-12T02:05:00.000Z")
        },
        {
          id: "upward-hist-1",
          projectId: "proj-up-1",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-11-25T02:00:00.000Z"),
          amountCents: 9000000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-1",
          affiliateCompanyContractId: "aff-con-1",
          affiliateSettlementFactId: "aff-set-1",
          invoiceRecordId: "inv-1",
          affiliateNameSnapshot: "华建施工有限公司",
          description: "核对日前已含期初工程款",
          evidenceReference: "历史回单-20261125",
          fundOpeningTreatment: "included_in_opening",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-up",
          fundRegistrationId: null,
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-10T03:00:00.000Z"),
          createdAt: new Date("2026-12-10T03:00:00.000Z")
        }
      ],
      projectAffiliateCompanyContract: [
        { id: "aff-con-1", contractReference: "DSHT-2026-01", contractName: "高新产业园施工协议" }
      ],
      projectAffiliateSettlementFact: [
        { id: "aff-set-1", periodLabel: "2026年12月第一期结算" }
      ],
      invoiceRecord: [
        { id: "inv-1", invoiceCode: "0510026", invoiceNumber: "88990011", externalIdentifier: null }
      ],
      project: [{ id: "proj-up-1", name: "高新产业园项目" }],
      user: [
        { id: "u-cashier", name: "陈出纳" },
        { id: "u-fin-dir", name: "王财务主管" }
      ]
    });

    const baseReg = {
      accountId: "acc-co-up",
      approvalInstanceId: null,
      coveredExecutionIds: [],
      transferId: null,
      asOfDate: "2026-12-01",
      evidenceReference: "ref",
      reconciliationNote: "note",
      reason: "reason",
      payloadFingerprint: "fp",
      createdByUserId: "u-cashier",
      confirmedByUserId: "u-cashier",
      reviewNote: null,
      closedByUserId: null,
      closedAt: null,
      closeReason: null
    };

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-co-up",
          scopeKey: "company:co-up-1",
          kind: "company",
          companyEntityId: "co-up-1",
          registrations: [
            {
              ...baseReg,
              id: "reg-open",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              balanceYuan: dec("100000.0000"),
              idempotencyKey: "k-open",
              confirmedAt: new Date("2026-12-01T01:00:00.000Z"),
              createdAt: new Date("2026-12-01T01:00:00.000Z"),
              sources: [
                {
                  id: "src-base",
                  registrationId: "reg-open",
                  lineNo: 1,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("100000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-up-in",
              version: 2,
              kind: "upward_remittance_receipt",
              status: "confirmed",
              previousRegistrationId: "reg-open",
              balanceYuan: dec("300000.0000"),
              idempotencyKey: "k-up-in",
              confirmedAt: new Date("2026-12-10T02:10:00.000Z"),
              createdAt: new Date("2026-12-10T02:10:00.000Z"),
              sources: [
                {
                  id: "src-base-2",
                  registrationId: "reg-up-in",
                  lineNo: 1,
                  previousSourceBatchId: "src-base",
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("100000.0000")
                },
                {
                  id: "src-up-1",
                  registrationId: "reg-up-in",
                  lineNo: 2,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "施工企业工程款 · 华建施工有限公司",
                  projectStatus: "project",
                  projectId: "proj-up-1",
                  amountYuan: dec("200000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-up-corr",
              version: 3,
              kind: "upward_remittance_correction",
              status: "confirmed",
              previousRegistrationId: "reg-up-in",
              balanceYuan: dec("285000.0000"),
              idempotencyKey: "k-up-corr",
              createdByUserId: "u-fin-dir",
              confirmedByUserId: "u-fin-dir",
              confirmedAt: new Date("2026-12-11T02:10:00.000Z"),
              createdAt: new Date("2026-12-11T02:10:00.000Z"),
              sources: [
                {
                  id: "src-base-3",
                  registrationId: "reg-up-corr",
                  lineNo: 1,
                  previousSourceBatchId: "src-base-2",
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("100000.0000")
                },
                {
                  id: "src-up-2",
                  registrationId: "reg-up-corr",
                  lineNo: 2,
                  previousSourceBatchId: "src-up-1",
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "施工企业工程款 · 华建施工有限公司",
                  projectStatus: "project",
                  projectId: "proj-up-1",
                  amountYuan: dec("185000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-up-rev",
              version: 4,
              kind: "upward_remittance_reversal",
              status: "confirmed",
              previousRegistrationId: "reg-up-corr",
              balanceYuan: dec("100000.0000"),
              idempotencyKey: "k-up-rev",
              createdByUserId: "u-fin-dir",
              confirmedByUserId: "u-fin-dir",
              confirmedAt: new Date("2026-12-12T02:10:00.000Z"),
              createdAt: new Date("2026-12-12T02:10:00.000Z"),
              sources: [
                {
                  id: "src-base-4",
                  registrationId: "reg-up-rev",
                  lineNo: 1,
                  previousSourceBatchId: "src-base-3",
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("100000.0000")
                },
                {
                  id: "src-up-3",
                  registrationId: "reg-up-rev",
                  lineNo: 2,
                  previousSourceBatchId: "src-up-2",
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "施工企业工程款 · 华建施工有限公司",
                  projectStatus: "project",
                  projectId: "proj-up-1",
                  amountYuan: dec("0.0000")
                }
              ]
            }
          ]
        }
      ],
      scopes: [{ scopeKey: "company:co-up-1", name: "甲建工公司", companyEntityId: "co-up-1", kind: "company", active: true }],
      companies: [{ id: "co-up-1", name: "甲建工公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: (id) => (id === "u-fin-dir" ? "王财务主管" : "陈出纳"),
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_accountant"],
      actorUserId: "u-acc"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-up-1") ?? [];
    const byId = new Map(entries.map(row => [row.id, row]));

    // None of the upward remittance rows may fall back to "correction"
    expect(entries.filter(row => row.businessKind === "correction")).toHaveLength(0);

    expect(byId.get("reg:reg-up-in")).toMatchObject({
      businessKind: "upward_remittance_receipt",
      businessKindLabel: "对上合同工程款到账",
      affectsBalance: true,
      includedInOpening: false,
      direction: "inflow",
      changeYuan: "+200000.0000",
      balanceAfterYuan: "300000.0000",
      occurredDate: "2026-12-10",
      businessCode: "DSHT-2026-01",
      projectId: "proj-up-1",
      projectName: "高新产业园项目",
      payerName: "华建施工有限公司",
      payeeName: "甲建工公司",
      evidenceReference: "网银回单-20261210-001",
      detailPath: "/项目经营?projectId=proj-up-1",
      detailActionLabel: "查看项目总览"
    });
    expect(byId.get("reg:reg-up-in")?.summary).toContain("合同 DSHT-2026-01（高新产业园施工协议）");
    expect(byId.get("reg:reg-up-in")?.summary).toContain("结算 2026年12月第一期结算");
    expect(byId.get("reg:reg-up-in")?.summary).toContain("发票 88990011");

    expect(byId.get("reg:reg-up-corr")).toMatchObject({
      businessKind: "upward_remittance_correction",
      businessKindLabel: "对上合同工程款更正",
      affectsBalance: true,
      includedInOpening: false,
      direction: "outflow",
      changeYuan: "-15000.0000",
      balanceAfterYuan: "285000.0000",
      occurredDate: "2026-12-11",
      businessCode: "DSHT-2026-01",
      projectId: "proj-up-1",
      projectName: "高新产业园项目",
      payerName: "华建施工有限公司",
      payeeName: "甲建工公司",
      detailPath: "/项目经营?projectId=proj-up-1",
      detailActionLabel: "查看项目总览"
    });
    expect(byId.get("reg:reg-up-corr")?.summary).toContain("对上合同工程款更正（差额 -15000.00 元）");

    expect(byId.get("reg:reg-up-rev")).toMatchObject({
      businessKind: "upward_remittance_reversal",
      businessKindLabel: "对上合同工程款冲减",
      affectsBalance: true,
      includedInOpening: false,
      direction: "outflow",
      changeYuan: "-185000.0000",
      balanceAfterYuan: "100000.0000",
      occurredDate: "2026-12-12",
      businessCode: "DSHT-2026-01",
      projectId: "proj-up-1",
      projectName: "高新产业园项目",
      payerName: "甲建工公司",
      payeeName: "华建施工有限公司",
      detailPath: "/项目经营?projectId=proj-up-1",
      detailActionLabel: "查看项目总览"
    });

    expect(byId.get("upward:upward-hist-1")).toMatchObject({
      entrySource: "upward_remittance",
      businessKind: "upward_remittance_receipt",
      businessKindLabel: "对上合同工程款到账",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "90000.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-11-25",
      businessCode: "DSHT-2026-01",
      projectId: "proj-up-1",
      projectName: "高新产业园项目",
      payerName: "华建施工有限公司",
      payeeName: "甲建工公司",
      actorName: "王财务主管",
      confirmedByName: "王财务主管",
      detailPath: "/项目经营?projectId=proj-up-1",
      detailActionLabel: "查看项目总览"
    });
  });

  it("对上合同工程款回退查询主合同表 Contract、常规/期初结算 Settlement 与已签结算 SignedContractSettlement（含核对日后加余额与核对日前已含期初）", async () => {
    const tx = makeFakeTx({
      projectUpstreamFundFact: [
        {
          id: "upward-main-takeover",
          projectId: "proj-up-main",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-12-10T02:00:00.000Z"),
          amountCents: 12000000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-main",
          affiliateCompanyContractId: "con-main-1",
          affiliateSettlementFactId: "set-takeover-1",
          invoiceRecordId: null,
          affiliateNameSnapshot: "华建施工有限公司",
          description: "历史接管对上合同期初结算回款",
          evidenceReference: "网银回单-TK-001",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-up-main",
          fundRegistrationId: "reg-up-main-1",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-cashier",
          confirmedByUserId: "u-cashier",
          confirmedAt: new Date("2026-12-10T02:10:00.000Z"),
          createdAt: new Date("2026-12-10T02:05:00.000Z")
        },
        {
          id: "upward-main-temp-code",
          projectId: "proj-up-main",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-12-11T02:00:00.000Z"),
          amountCents: 8000000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-main",
          affiliateCompanyContractId: "con-main-temp",
          affiliateSettlementFactId: "set-code-fallback",
          invoiceRecordId: null,
          affiliateNameSnapshot: "华建施工有限公司",
          description: "临时编号合同常规结算回款",
          evidenceReference: "网银回单-TK-002",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-up-main",
          fundRegistrationId: "reg-up-main-2",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-cashier",
          confirmedByUserId: "u-cashier",
          confirmedAt: new Date("2026-12-11T02:10:00.000Z"),
          createdAt: new Date("2026-12-11T02:05:00.000Z")
        },
        {
          id: "upward-main-signed",
          projectId: "proj-up-main",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-12-12T02:00:00.000Z"),
          amountCents: 5000000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-main",
          affiliateCompanyContractId: "con-main-nonum",
          affiliateSettlementFactId: "signed-set-1",
          invoiceRecordId: null,
          affiliateNameSnapshot: "华建施工有限公司",
          description: "已签结算回款",
          evidenceReference: "网银回单-YQ-003",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-up-main",
          fundRegistrationId: "reg-up-main-3",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-cashier",
          confirmedByUserId: "u-cashier",
          confirmedAt: new Date("2026-12-12T02:10:00.000Z"),
          createdAt: new Date("2026-12-12T02:05:00.000Z")
        },
        {
          id: "upward-hist-settlement",
          projectId: "proj-up-main",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-11-20T02:00:00.000Z"),
          amountCents: 6000000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-main",
          affiliateCompanyContractId: "con-main-1",
          affiliateSettlementFactId: "set-regular-1",
          invoiceRecordId: null,
          affiliateNameSnapshot: "华建施工有限公司",
          description: "核对日前历史回款（常规结算）",
          evidenceReference: "历史回单-20261120",
          fundOpeningTreatment: "included_in_opening",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-up-main",
          fundRegistrationId: null,
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-10T03:00:00.000Z"),
          createdAt: new Date("2026-12-10T03:00:00.000Z")
        },
        {
          id: "upward-hist-signed-nonum",
          projectId: "proj-up-main",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-11-25T02:00:00.000Z"),
          amountCents: 4000000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-main",
          affiliateCompanyContractId: "con-main-temp",
          affiliateSettlementFactId: "signed-set-nonum",
          invoiceRecordId: null,
          affiliateNameSnapshot: "华建施工有限公司",
          description: "核对日前历史回款（无编号已签结算）",
          evidenceReference: "历史回单-20261125",
          fundOpeningTreatment: "included_in_opening",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-up-main",
          fundRegistrationId: null,
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-10T03:05:00.000Z"),
          createdAt: new Date("2026-12-10T03:05:00.000Z")
        }
      ],
      projectAffiliateCompanyContract: [],
      projectAffiliateSettlementFact: [],
      contract: [
        { id: "con-main-1", code: "HT-DS-2026-001", temporaryCode: "LS-IGNORED", name: "历史接管对上施工合同" },
        { id: "con-main-temp", code: null, temporaryCode: "LS-DS-2026-002", name: "临时编号对上分包合同" },
        { id: "con-main-nonum", code: null, temporaryCode: null, name: "无编号历史对上合同" }
      ],
      settlement: [
        { id: "set-takeover-1", periodLabel: "历史接管期初结算", code: "JS-TK-001" },
        { id: "set-code-fallback", periodLabel: "", code: "JS-2026-002" },
        { id: "set-regular-1", periodLabel: "2026年11月进度结算", code: "JS-2026-011" }
      ],
      signedContractSettlement: [
        { id: "signed-set-1", number: "YQJS-2026-003" },
        { id: "signed-set-nonum", number: null }
      ],
      project: [{ id: "proj-up-main", name: "城北综合管廊项目" }],
      user: [
        { id: "u-cashier", name: "陈出纳" },
        { id: "u-fin-dir", name: "王财务主管" }
      ]
    });

    const baseReg = {
      accountId: "acc-co-up-main",
      approvalInstanceId: null,
      coveredExecutionIds: [],
      transferId: null,
      asOfDate: "2026-12-01",
      evidenceReference: "ref",
      reconciliationNote: "note",
      reason: "reason",
      payloadFingerprint: "fp",
      createdByUserId: "u-cashier",
      confirmedByUserId: "u-cashier",
      reviewNote: null,
      closedByUserId: null,
      closedAt: null,
      closeReason: null
    };

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-co-up-main",
          scopeKey: "company:co-up-main",
          kind: "company",
          companyEntityId: "co-up-main",
          registrations: [
            {
              ...baseReg,
              id: "reg-open-main",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              balanceYuan: dec("100000.0000"),
              idempotencyKey: "k-open-main",
              confirmedAt: new Date("2026-12-01T01:00:00.000Z"),
              createdAt: new Date("2026-12-01T01:00:00.000Z"),
              sources: [
                {
                  id: "src-main-base",
                  registrationId: "reg-open-main",
                  lineNo: 1,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("100000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-up-main-1",
              version: 2,
              kind: "upward_remittance_receipt",
              status: "confirmed",
              previousRegistrationId: "reg-open-main",
              balanceYuan: dec("220000.0000"),
              idempotencyKey: "k-up-main-1",
              confirmedAt: new Date("2026-12-10T02:10:00.000Z"),
              createdAt: new Date("2026-12-10T02:10:00.000Z"),
              sources: [
                {
                  id: "src-main-1",
                  registrationId: "reg-up-main-1",
                  lineNo: 1,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "施工企业工程款 · 华建施工有限公司",
                  projectStatus: "project",
                  projectId: "proj-up-main",
                  amountYuan: dec("120000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-up-main-2",
              version: 3,
              kind: "upward_remittance_receipt",
              status: "confirmed",
              previousRegistrationId: "reg-up-main-1",
              balanceYuan: dec("300000.0000"),
              idempotencyKey: "k-up-main-2",
              confirmedAt: new Date("2026-12-11T02:10:00.000Z"),
              createdAt: new Date("2026-12-11T02:10:00.000Z"),
              sources: [
                {
                  id: "src-main-2",
                  registrationId: "reg-up-main-2",
                  lineNo: 1,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "施工企业工程款 · 华建施工有限公司",
                  projectStatus: "project",
                  projectId: "proj-up-main",
                  amountYuan: dec("80000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-up-main-3",
              version: 4,
              kind: "upward_remittance_receipt",
              status: "confirmed",
              previousRegistrationId: "reg-up-main-2",
              balanceYuan: dec("350000.0000"),
              idempotencyKey: "k-up-main-3",
              confirmedAt: new Date("2026-12-12T02:10:00.000Z"),
              createdAt: new Date("2026-12-12T02:10:00.000Z"),
              sources: [
                {
                  id: "src-main-3",
                  registrationId: "reg-up-main-3",
                  lineNo: 1,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "施工企业工程款 · 华建施工有限公司",
                  projectStatus: "project",
                  projectId: "proj-up-main",
                  amountYuan: dec("50000.0000")
                }
              ]
            }
          ]
        }
      ],
      scopes: [{ scopeKey: "company:co-up-main", name: "甲建工公司", companyEntityId: "co-up-main", kind: "company", active: true }],
      companies: [{ id: "co-up-main", name: "甲建工公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: (id) => (id === "u-fin-dir" ? "王财务主管" : "陈出纳"),
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_accountant"],
      actorUserId: "u-acc"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-up-main") ?? [];
    const byId = new Map(entries.map(row => [row.id, row]));

    // 1. 核对日后加余额：Contract(code) + Settlement(历史接管期初结算)
    expect(byId.get("reg:reg-up-main-1")).toMatchObject({
      businessKind: "upward_remittance_receipt",
      affectsBalance: true,
      includedInOpening: false,
      businessCode: "HT-DS-2026-001",
      summary: "对上合同工程款到账 · 合同 HT-DS-2026-001（历史接管对上施工合同） · 结算 历史接管期初结算"
    });

    // 2. 核对日后加余额：Contract(temporaryCode) + Settlement(code 回退)
    expect(byId.get("reg:reg-up-main-2")).toMatchObject({
      businessKind: "upward_remittance_receipt",
      affectsBalance: true,
      includedInOpening: false,
      businessCode: "LS-DS-2026-002",
      summary: "对上合同工程款到账 · 合同 LS-DS-2026-002（临时编号对上分包合同） · 结算 JS-2026-002"
    });

    // 3. 核对日后加余额：Contract(仅 name) + SignedContractSettlement(number)
    expect(byId.get("reg:reg-up-main-3")).toMatchObject({
      businessKind: "upward_remittance_receipt",
      affectsBalance: true,
      includedInOpening: false,
      businessCode: "无编号历史对上合同",
      summary: "对上合同工程款到账 · 合同 无编号历史对上合同 · 结算 YQJS-2026-003"
    });

    // 4. 核对日前已含期初：Contract(code) + Settlement(常规结算)
    expect(byId.get("upward:upward-hist-settlement")).toMatchObject({
      entrySource: "upward_remittance",
      businessKind: "upward_remittance_receipt",
      affectsBalance: false,
      includedInOpening: true,
      businessCode: "HT-DS-2026-001",
      summary: "对上合同工程款到账 · 合同 HT-DS-2026-001（历史接管对上施工合同） · 结算 2026年11月进度结算"
    });

    // 5. 核对日前已含期初：Contract(temporaryCode) + SignedContractSettlement(无编号回退「已签结算」)
    expect(byId.get("upward:upward-hist-signed-nonum")).toMatchObject({
      entrySource: "upward_remittance",
      businessKind: "upward_remittance_receipt",
      affectsBalance: false,
      includedInOpening: true,
      businessCode: "LS-DS-2026-002",
      summary: "对上合同工程款到账 · 合同 LS-DS-2026-002（临时编号对上分包合同） · 结算 已签结算"
    });
  });

  it("对上合同工程款回退查询 SignedContractSettlement 遇 42501 或桩缺失时安全降级（通过 SAVEPOINT 保护事务）且保留主合同信息", async () => {
    const baseTables = {
      projectUpstreamFundFact: [
        {
          id: "upward-signed-42501",
          projectId: "proj-up-42501",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-12-10T02:00:00.000Z"),
          amountCents: 3000000n,
          counterpartyName: "华建施工有限公司",
          companyEntityId: "co-up-42501",
          affiliateCompanyContractId: "con-main-42501",
          affiliateSettlementFactId: "signed-set-denied",
          invoiceRecordId: null,
          affiliateNameSnapshot: "华建施工有限公司",
          description: "受限角色读取已签结算降级验证",
          evidenceReference: "网银回单-42501",
          fundOpeningTreatment: "included_in_opening",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-42501",
          fundRegistrationId: null,
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-10T03:00:00.000Z"),
          createdAt: new Date("2026-12-10T03:00:00.000Z")
        }
      ],
      projectAffiliateCompanyContract: [],
      projectAffiliateSettlementFact: [],
      contract: [
        { id: "con-main-42501", code: "HT-DS-42501", temporaryCode: null, name: "受限降级测试对上合同" }
      ],
      settlement: [],
      project: [{ id: "proj-up-42501", name: "受限降级测试项目" }],
      user: [{ id: "u-fin-dir", name: "王财务主管" }]
    };

    const runWithTx = (tx: Prisma.TransactionClient) =>
      buildFundAccountHistoryDetails({
        tx,
        persisted: [
          {
            id: "acc-co-42501",
            scopeKey: "company:co-up-42501",
            kind: "company",
            companyEntityId: "co-up-42501",
            registrations: []
          }
        ],
        scopes: [{ scopeKey: "company:co-up-42501", name: "甲建工公司", companyEntityId: "co-up-42501", kind: "company", active: true }],
        companies: [{ id: "co-up-42501", name: "甲建工公司" }],
        availableByAccount: new Map(),
        approvalLogs: [],
        actorName: () => "王财务主管",
        validPending: new Set(),
        reviewable: new Set(),
        reviewerAvailable: true,
        roles: ["finance_accountant"],
        actorUserId: "u-acc"
      });

    // Case 1: SignedContractSettlement throws PostgreSQL 42501 inside transaction
    const executeRawUnsafe = jest.fn().mockResolvedValue(0);
    const baseTx42501 = makeFakeTx(baseTables);
    const tx42501 = new Proxy(baseTx42501 as unknown as Record<string, unknown>, {
      get(target, prop: string) {
        if (prop === "$executeRawUnsafe") return executeRawUnsafe;
        if (prop === "signedContractSettlement") {
          return {
            findMany: jest.fn().mockRejectedValue(
              new Prisma.PrismaClientKnownRequestError("permission denied for table SignedContractSettlement", {
                code: "P2010",
                clientVersion: "test",
                meta: { code: "42501" }
              })
            )
          };
        }
        return target[prop];
      }
    }) as unknown as Prisma.TransactionClient;

    const result42501 = await runWithTx(tx42501);
    const row42501 = (result42501.ledgerEntriesByScope.get("company:co-up-42501") ?? []).find(
      row => row.id === "upward:upward-signed-42501"
    );
    expect(row42501).toMatchObject({
      businessCode: "HT-DS-42501",
      summary: "对上合同工程款到账 · 合同 HT-DS-42501（受限降级测试对上合同）"
    });
    expect(executeRawUnsafe.mock.calls).toEqual([
      ["SAVEPOINT sp_fund_ledger_signed_settlement_fallback"],
      ["ROLLBACK TO SAVEPOINT sp_fund_ledger_signed_settlement_fallback"],
      ["RELEASE SAVEPOINT sp_fund_ledger_signed_settlement_fallback"]
    ]);

    // Case 2: SignedContractSettlement delegate missing on slim test stub
    const baseTxMissing = makeFakeTx(baseTables);
    const txMissing = new Proxy(baseTxMissing as unknown as Record<string, unknown>, {
      get(target, prop: string) {
        if (prop === "signedContractSettlement") return undefined;
        return target[prop];
      }
    }) as unknown as Prisma.TransactionClient;

    const resultMissing = await runWithTx(txMissing);
    const rowMissing = (resultMissing.ledgerEntriesByScope.get("company:co-up-42501") ?? []).find(
      row => row.id === "upward:upward-signed-42501"
    );
    expect(rowMissing).toMatchObject({
      businessCode: "HT-DS-42501",
      summary: "对上合同工程款到账 · 合同 HT-DS-42501（受限降级测试对上合同）"
    });
  });

  it("映射已归还本金补录（post_opening_deduct、冲销与 included_in_opening 折叠，含第三方代收标注与外部渠道隔离）", async () => {
    const tx = makeFakeTx({
      principalRepaymentBackfillRecord: [
        {
          id: "bf-post-1",
          code: "HKBL-20261212-001",
          status: "confirmed",
          contributorKey: "person:张老板",
          contributorKind: "person",
          contributorId: null,
          contributorNameSnapshot: "张老板",
          amountYuan: dec("5000.0000"),
          paidOn: "2026-12-12",
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          anchorAsOfDate: "2026-12-10",
          accountId: "acc-co-bf",
          companyEntityId: "co-bf-1",
          thirdPartyPayeeEnabled: true,
          actualPayeeName: "深圳星辰商贸有限公司",
          thirdPartyPayeeBasis: "张老板微信委托收款",
          evidenceReference: "网银回单-HKBL-001",
          note: "归还垫资第一笔",
          registrationId: "reg-bf-post",
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-12T04:00:00.000Z"),
          createdAt: new Date("2026-12-12T03:50:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "bf-rev-2",
          code: "HKBL-20261213-002",
          status: "reversed",
          contributorKey: "construction_enterprise:org-1",
          contributorKind: "construction_enterprise",
          contributorId: "org-1",
          contributorNameSnapshot: "华南建工集团",
          amountYuan: dec("2000.0000"),
          paidOn: "2026-12-13",
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          anchorAsOfDate: "2026-12-10",
          accountId: "acc-co-bf",
          companyEntityId: "co-bf-1",
          thirdPartyPayeeEnabled: false,
          actualPayeeName: null,
          thirdPartyPayeeBasis: null,
          evidenceReference: "网银回单-HKBL-002",
          note: null,
          registrationId: "reg-bf-2",
          reversalRegistrationId: "reg-bf-2-rev",
          createdByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-13T02:00:00.000Z"),
          createdAt: new Date("2026-12-13T02:00:00.000Z"),
          reversedByUserId: "u-fin-dir",
          reversedAt: new Date("2026-12-13T06:00:00.000Z"),
          reversalReason: "出资方选错冲销"
        },
        {
          id: "bf-hist-3",
          code: "HKBL-20261120-003",
          status: "confirmed",
          contributorKey: "person:李工",
          contributorKind: "person",
          contributorId: null,
          contributorNameSnapshot: "李工",
          amountYuan: dec("3500.0000"),
          paidOn: "2026-11-20",
          paymentChannel: "company",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-10",
          accountId: "acc-co-bf",
          companyEntityId: "co-bf-1",
          thirdPartyPayeeEnabled: true,
          actualPayeeName: "王芳",
          thirdPartyPayeeBasis: "书面代收授权函",
          evidenceReference: "历史银行回单-003",
          note: "历史已还本金",
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-11T05:00:00.000Z"),
          createdAt: new Date("2026-12-11T04:50:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "bf-ext-4",
          code: "HKBL-20261115-004",
          status: "confirmed",
          contributorKey: "person:体外测试",
          contributorKind: "person",
          contributorId: null,
          contributorNameSnapshot: "体外测试",
          amountYuan: dec("999.0000"),
          paidOn: "2026-11-15",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: null,
          accountId: null,
          companyEntityId: null,
          thirdPartyPayeeEnabled: false,
          actualPayeeName: null,
          thirdPartyPayeeBasis: null,
          evidenceReference: "体外收据",
          note: null,
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-11T05:00:00.000Z"),
          createdAt: new Date("2026-12-11T05:00:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        }
      ],
      user: [
        { id: "u-cashier", name: "陈出纳" },
        { id: "u-fin-dir", name: "王财务主管" }
      ]
    });

    const baseReg = {
      accountId: "acc-co-bf",
      approvalInstanceId: null,
      coveredExecutionIds: [],
      transferId: null,
      asOfDate: "2026-12-10",
      evidenceReference: "ref",
      reconciliationNote: "note",
      reason: "reason",
      payloadFingerprint: "fp",
      createdByUserId: "u-fin-dir",
      confirmedByUserId: "u-fin-dir",
      reviewNote: null,
      closedByUserId: null,
      closedAt: null,
      closeReason: null
    };

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-co-bf",
          scopeKey: "company:co-bf-1",
          kind: "company",
          companyEntityId: "co-bf-1",
          registrations: [
            {
              ...baseReg,
              id: "reg-open",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              balanceYuan: dec("50000.0000"),
              idempotencyKey: "k-open",
              confirmedAt: new Date("2026-12-10T01:00:00.000Z"),
              createdAt: new Date("2026-12-10T01:00:00.000Z"),
              sources: [
                {
                  id: "src-1",
                  registrationId: "reg-open",
                  lineNo: 1,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("50000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-bf-post",
              version: 2,
              kind: "principal_repayment_backfill",
              status: "confirmed",
              previousRegistrationId: "reg-open",
              balanceYuan: dec("45000.0000"),
              idempotencyKey: "k-bf-1",
              confirmedAt: new Date("2026-12-12T04:00:00.000Z"),
              createdAt: new Date("2026-12-12T04:00:00.000Z"),
              sources: [
                {
                  id: "src-2",
                  registrationId: "reg-bf-post",
                  lineNo: 1,
                  previousSourceBatchId: "src-1",
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("45000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-bf-2",
              version: 3,
              kind: "principal_repayment_backfill",
              status: "confirmed",
              previousRegistrationId: "reg-bf-post",
              balanceYuan: dec("43000.0000"),
              idempotencyKey: "k-bf-2",
              confirmedAt: new Date("2026-12-13T02:00:00.000Z"),
              createdAt: new Date("2026-12-13T02:00:00.000Z"),
              sources: [
                {
                  id: "src-3",
                  registrationId: "reg-bf-2",
                  lineNo: 1,
                  previousSourceBatchId: "src-2",
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("43000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-bf-2-rev",
              version: 4,
              kind: "principal_repayment_backfill_reversal",
              status: "confirmed",
              previousRegistrationId: "reg-bf-2",
              balanceYuan: dec("45000.0000"),
              idempotencyKey: "k-bf-2-rev",
              confirmedAt: new Date("2026-12-13T06:00:00.000Z"),
              createdAt: new Date("2026-12-13T06:00:00.000Z"),
              sources: [
                {
                  id: "src-4",
                  registrationId: "reg-bf-2-rev",
                  lineNo: 1,
                  previousSourceBatchId: "src-3",
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("45000.0000")
                }
              ]
            }
          ]
        }
      ],
      scopes: [{ scopeKey: "company:co-bf-1", name: "测试甲建工", companyEntityId: "co-bf-1", kind: "company", active: true }],
      companies: [{ id: "co-bf-1", name: "测试甲建工" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: (id) => (id === "u-fin-dir" ? "王财务主管" : "陈出纳"),
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_accountant"],
      actorUserId: "u-acc"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-bf-1") ?? [];
    const byId = new Map(entries.map(row => [row.id, row]));

    expect(entries.filter(row => row.businessKind === "correction")).toHaveLength(0);
    expect(byId.get("principal-backfill:bf-ext-4")).toBeUndefined();

    expect(byId.get("reg:reg-bf-post")).toMatchObject({
      businessKind: "principal_repayment_backfill",
      businessKindLabel: "已归还本金补录",
      affectsBalance: true,
      includedInOpening: false,
      direction: "outflow",
      changeYuan: "-5000.0000",
      balanceAfterYuan: "45000.0000",
      occurredDate: "2026-12-12",
      businessCode: "HKBL-20261212-001",
      payerName: "测试甲建工",
      payeeName: "深圳星辰商贸有限公司（原出资方指定代收）",
      evidenceReference: "网银回单-HKBL-001",
      detailPath: "/资金账户/已归还本金补录/bf-post-1",
      detailActionLabel: "查看原单",
      canConfirm: false,
      canWithdraw: false
    });
    expect(byId.get("reg:reg-bf-post")?.summary).toContain("冲抵出资方：张老板");
    expect(byId.get("reg:reg-bf-post")?.summary).toContain("实际收款方：深圳星辰商贸有限公司（原出资方指定代收）");
    expect(byId.get("reg:reg-bf-post")?.summary).toContain("代收依据：张老板微信委托收款");

    expect(byId.get("reg:reg-bf-2-rev")).toMatchObject({
      businessKind: "principal_repayment_backfill_reversal",
      businessKindLabel: "已归还本金补录冲销",
      affectsBalance: true,
      includedInOpening: false,
      direction: "inflow",
      changeYuan: "+2000.0000",
      balanceAfterYuan: "45000.0000",
      occurredDate: "2026-12-13",
      businessCode: "HKBL-20261213-002",
      payerName: "华南建工集团",
      payeeName: "测试甲建工",
      reason: "出资方选错冲销"
    });
    expect(byId.get("reg:reg-bf-2-rev")?.summary).toContain("冲销作废 · 已归还本金补录 · 冲抵出资方：华南建工集团");

    expect(byId.get("principal-backfill:bf-hist-3")).toMatchObject({
      entrySource: "principal_repayment_backfill",
      kind: "principal_repayment_backfill",
      businessKind: "principal_repayment_backfill",
      businessKindLabel: "已归还本金补录",
      status: "confirmed",
      statusLabel: "已含核对余额（不重复扣减）",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "3500.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-11-20",
      businessCode: "HKBL-20261120-003",
      payerName: "测试甲建工",
      payeeName: "王芳（原出资方指定代收）",
      actorName: "陈出纳",
      confirmedByName: "王财务主管",
      detailPath: "/资金账户/已归还本金补录/bf-hist-3"
    });
    expect(byId.get("principal-backfill:bf-hist-3")?.summary).toContain("历史已归还本金（不动余额） · 冲抵出资方：李工");
    expect(byId.get("principal-backfill:bf-hist-3")?.summary).toContain("实际收款方：王芳（原出资方指定代收）");
  });

  it("映射随单与独立银行手续费（bank_fee / bank_fee_reversal / 已含期初），附原单跳转链接且保持合同实付相邻余额连续", async () => {
    const tx = makeFakeTx({
      registeredPaymentFunding: [
        {
          executionId: "pay-exec-1",
          accountId: "acc-co-bf",
          balanceRegistrationId: "reg-open",
          actualPayerKind: "participating_company",
          actualPayerId: "co-bf",
          openingTreatment: "not_included",
          openingReason: "核对日后合同实付",
          openingEvidence: "网银回单-FK"
        }
      ],
      paymentExecution: [
        {
          id: "pay-exec-1",
          paymentRequestId: "pay-req-1",
          companyEntityIdSnapshot: "co-bf",
          companyEntityNameSnapshot: "测试甲建工",
          amountCents: 200000n,
          paidAt: new Date("2026-12-14T00:00:00.000Z"),
          executedByUserId: "u-cashier",
          createdAt: new Date("2026-12-14T02:00:00.000Z")
        }
      ],
      paymentRequest: [
        {
          id: "pay-req-1",
          code: "FK-20261214-001",
          projectId: "proj-1",
          contractId: "con-1",
          affiliateContractFactId: null,
          paymentMatter: "工程进度款",
          amountCalculationExplanation: null
        }
      ],
      contract: [
        {
          id: "con-1",
          code: "HT-001",
          name: "钢材采购合同",
          counterparty: "成都钢铁厂"
        }
      ],
      expenseClaimPaymentBatch: [
        {
          id: "batch-1",
          code: "HBFK-20261214-001",
          claimCount: 2,
          totalAmountCents: 180000n
        }
      ],
      bankFeeRegistration: [
        {
          id: "bf-attached-contract",
          code: "SXF20261214-001",
          status: "confirmed",
          entryMode: "attached_to_payment",
          feeCategory: "transfer_fee",
          accountId: "acc-co-bf",
          openingTreatment: "post_opening_deduct",
          amountCents: 1500n,
          occurredOn: "2026-12-14",
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "pay-exec-1",
          sourceBusinessCodeSnapshot: "FK-20261214-001",
          evidenceReference: "随单合同实付手续费 · 关联单据 FK-20261214-001",
          note: null,
          registrationId: "reg-bf-1",
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-cashier",
          confirmedAt: new Date("2026-12-14T02:00:01.000Z"),
          createdAt: new Date("2026-12-14T02:00:01.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "bf-attached-batch",
          code: "SXF20261214-002",
          status: "reversed",
          entryMode: "attached_to_payment",
          feeCategory: "transfer_fee",
          accountId: "acc-co-bf",
          openingTreatment: "post_opening_deduct",
          amountCents: 500n,
          occurredOn: "2026-12-14",
          sourceBusinessType: "expense_claim_payment_batch",
          sourceBusinessId: "batch-1",
          sourceBusinessCodeSnapshot: "HBFK-20261214-001",
          evidenceReference: "随单批量报销付款手续费 · 关联单据 HBFK-20261214-001",
          note: null,
          registrationId: "reg-bf-2",
          reversalRegistrationId: "reg-bf-2-rev",
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-cashier",
          confirmedAt: new Date("2026-12-14T03:00:00.000Z"),
          createdAt: new Date("2026-12-14T03:00:00.000Z"),
          reversedByUserId: "u-director",
          reversedAt: new Date("2026-12-14T04:00:00.000Z"),
          reversalReason: "录错手续费金额冲销"
        },
        {
          id: "bf-hist-1",
          code: "SXF20261120-001",
          status: "confirmed",
          entryMode: "standalone",
          feeCategory: "online_banking_fee",
          accountId: "acc-co-bf",
          openingTreatment: "included_in_opening",
          amountCents: 12000n,
          occurredOn: "2026-11-20",
          sourceBusinessType: null,
          sourceBusinessId: null,
          sourceBusinessCodeSnapshot: null,
          evidenceReference: "2026年度网银年费",
          note: "核对日前已扣",
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-director",
          confirmedAt: new Date("2026-12-14T05:00:00.000Z"),
          createdAt: new Date("2026-12-14T04:50:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "bf-attached-backfill",
          code: "SXF20261118-002",
          status: "confirmed",
          entryMode: "attached_to_payment",
          feeCategory: "transfer_fee",
          accountId: "acc-co-bf",
          openingTreatment: "included_in_opening",
          amountCents: 800n,
          occurredOn: "2026-11-18",
          sourceBusinessType: "offline_paid_backfill",
          sourceBusinessId: "ob-hist-1",
          sourceBusinessCodeSnapshot: "BL-20261118-001",
          evidenceReference: "随单线下已付补录手续费 · 关联单据 BL-20261118-001",
          note: null,
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-director",
          confirmedByUserId: "u-director",
          confirmedAt: new Date("2026-12-14T05:10:00.000Z"),
          createdAt: new Date("2026-12-14T05:10:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        }
      ],
      project: [{ id: "proj-1", name: "示范项目" }],
      user: [
        { id: "u-cashier", name: "陈出纳" },
        { id: "u-director", name: "王财务主管" }
      ]
    });

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-co-bf",
          scopeKey: "company:co-bf",
          kind: "company",
          companyEntityId: "co-bf",
          registrations: [
            {
              id: "reg-open",
              accountId: "acc-co-bf",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              approvalInstanceId: null,
              balanceYuan: dec("10000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-01",
              evidenceReference: "期初对账单",
              reconciliationNote: "期初",
              reason: "期初登记",
              idempotencyKey: "k-open",
              payloadFingerprint: "fp-open",
              createdByUserId: "u-director",
              confirmedByUserId: "u-director",
              confirmedAt: new Date("2026-12-01T08:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-01T08:00:00.000Z"),
              sources: [
                {
                  id: "sb-1",
                  registrationId: "reg-open",
                  lineNo: 1,
                  amountYuan: dec("10000.0000"),
                  sourceStatus: "known",
                  sourceName: "自有资金",
                  projectStatus: "company_daily",
                  projectId: null,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null
                }
              ]
            },
            {
              id: "reg-bf-1",
              accountId: "acc-co-bf",
              version: 2,
              kind: "bank_fee",
              status: "confirmed",
              previousRegistrationId: "reg-open",
              approvalInstanceId: null,
              balanceYuan: dec("9985.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-01",
              evidenceReference: "随单合同实付手续费 · 关联单据 FK-20261214-001",
              reconciliationNote: "期初",
              reason: "随单银行手续费实扣",
              idempotencyKey: "k-bf-1",
              payloadFingerprint: "fp-bf-1",
              createdByUserId: "u-cashier",
              confirmedByUserId: "u-cashier",
              confirmedAt: new Date("2026-12-14T02:00:01.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-14T02:00:01.000Z"),
              sources: [
                {
                  id: "sb-2",
                  registrationId: "reg-bf-1",
                  lineNo: 1,
                  amountYuan: dec("9985.0000"),
                  sourceStatus: "known",
                  sourceName: "自有资金",
                  projectStatus: "company_daily",
                  projectId: null,
                  previousSourceBatchId: "sb-1",
                  receivedTransferLineId: null
                }
              ]
            },
            {
              id: "reg-bf-2",
              accountId: "acc-co-bf",
              version: 3,
              kind: "bank_fee",
              status: "confirmed",
              previousRegistrationId: "reg-bf-1",
              approvalInstanceId: null,
              balanceYuan: dec("9980.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-01",
              evidenceReference: "随单批量报销付款手续费 · 关联单据 HBFK-20261214-001",
              reconciliationNote: "期初",
              reason: "随单银行手续费实扣",
              idempotencyKey: "k-bf-2",
              payloadFingerprint: "fp-bf-2",
              createdByUserId: "u-cashier",
              confirmedByUserId: "u-cashier",
              confirmedAt: new Date("2026-12-14T03:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-14T03:00:00.000Z"),
              sources: [
                {
                  id: "sb-3",
                  registrationId: "reg-bf-2",
                  lineNo: 1,
                  amountYuan: dec("9980.0000"),
                  sourceStatus: "known",
                  sourceName: "自有资金",
                  projectStatus: "company_daily",
                  projectId: null,
                  previousSourceBatchId: "sb-2",
                  receivedTransferLineId: null
                }
              ]
            },
            {
              id: "reg-bf-2-rev",
              accountId: "acc-co-bf",
              version: 4,
              kind: "bank_fee_reversal",
              status: "confirmed",
              previousRegistrationId: "reg-bf-2",
              approvalInstanceId: null,
              balanceYuan: dec("9985.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-01",
              evidenceReference: "冲销银行手续费 SXF20261214-002",
              reconciliationNote: "期初",
              reason: "银行手续费冲销回补",
              idempotencyKey: "k-bf-2-rev",
              payloadFingerprint: "fp-bf-2-rev",
              createdByUserId: "u-director",
              confirmedByUserId: "u-director",
              confirmedAt: new Date("2026-12-14T04:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-14T04:00:00.000Z"),
              sources: [
                {
                  id: "sb-4",
                  registrationId: "reg-bf-2-rev",
                  lineNo: 1,
                  amountYuan: dec("9985.0000"),
                  sourceStatus: "known",
                  sourceName: "自有资金",
                  projectStatus: "company_daily",
                  projectId: null,
                  previousSourceBatchId: "sb-3",
                  receivedTransferLineId: null
                }
              ]
            }
          ]
        }
      ],
      scopes: [{ scopeKey: "company:co-bf", name: "测试甲建工", companyEntityId: "co-bf", kind: "company", active: true }],
      companies: [{ id: "co-bf", name: "测试甲建工" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: (id) => (id === "u-cashier" ? "陈出纳" : id === "u-director" ? "王财务主管" : "未知"),
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_accountant"],
      actorUserId: "u-acc"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-bf") ?? [];
    const byId = new Map(entries.map((row) => [row.id, row]));

    // Contract payment & attached bank fee appear as adjacent rows with exact continuous running balance
    expect(byId.get("pay:pay-exec-1")).toMatchObject({
      businessKind: "contract_payment",
      changeYuan: "-2000.0000",
      balanceAfterYuan: "8000.0000"
    });
    expect(byId.get("reg:reg-bf-1")).toMatchObject({
      businessKind: "bank_fee",
      businessKindLabel: "银行手续费",
      affectsBalance: true,
      includedInOpening: false,
      direction: "outflow",
      changeYuan: "-15.0000",
      balanceAfterYuan: "7985.0000",
      occurredDate: "2026-12-14",
      businessCode: "SXF20261214-001",
      projectId: null,
      projectName: "公司日常 / 财务费用",
      payerName: "测试甲建工",
      payeeName: "开户银行",
      detailPath: "/付款管理/pay-req-1",
      detailActionLabel: "查看关联付款单"
    });
    expect(byId.get("reg:reg-bf-1")!.sequenceOrder).toBe(byId.get("pay:pay-exec-1")!.sequenceOrder + 1);

    // Batch payment attached bank fee + reversal
    expect(byId.get("reg:reg-bf-2")).toMatchObject({
      businessKind: "bank_fee",
      changeYuan: "-5.0000",
      balanceAfterYuan: "7980.0000",
      projectName: "公司日常 / 财务费用",
      detailPath: "/资金账户/银行扣费/bf-attached-batch",
      paymentBatch: {
        id: "batch-1",
        code: "HBFK-20261214-001",
        claimCount: 2,
        totalAmountYuan: "1800.0000"
      }
    });
    expect(byId.get("reg:reg-bf-2-rev")).toMatchObject({
      businessKind: "bank_fee_reversal",
      businessKindLabel: "银行手续费冲销",
      direction: "inflow",
      changeYuan: "+5.0000",
      balanceAfterYuan: "7985.0000",
      payerName: "开户银行",
      payeeName: "测试甲建工",
      reason: "录错手续费金额冲销"
    });

    // Historical included_in_opening bank fees (standalone & attached offline backfill)
    expect(byId.get("bank-fee:bf-hist-1")).toMatchObject({
      entrySource: "bank_fee",
      businessKind: "bank_fee",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "120.0000",
      balanceAfterYuan: null,
      projectName: "公司日常 / 财务费用",
      detailPath: "/资金账户/银行扣费/bf-hist-1",
      detailActionLabel: "查看原单"
    });
    expect(byId.get("bank-fee:bf-attached-backfill")).toMatchObject({
      entrySource: "bank_fee",
      businessKind: "bank_fee",
      affectsBalance: false,
      includedInOpening: true,
      originalAmountYuan: "8.0000",
      detailPath: "/线下已付补录/ob-hist-1",
      detailActionLabel: "查看关联补录单"
    });
  });

  it("完整映射对外出借 4 类流水与已含期初历史记录（含借款人、第三方代还标注、随单手续费路由及绝不跌落 correction）", async () => {
    const tx = makeFakeTx({
      outboundLoan: [
        {
          id: "ol-app-1",
          code: "DWJ-20261215-001",
          entryMode: "approval",
          status: "disbursed",
          borrowerKind: "person",
          borrowerNameSnapshot: "赵包工头",
          projectId: "proj-1",
          projectNameSnapshot: "昆明东站市政工程",
          amountYuan: dec("20000.0000"),
          disbursedOn: null,
          fundingChannel: null,
          openingTreatment: null,
          accountId: null,
          externalChannelLabel: null,
          reason: "临时工程周转借款",
          interestNote: null,
          note: null,
          evidenceReference: null,
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: null,
          confirmedAt: null,
          createdAt: new Date("2026-12-15T01:00:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "ol-bf-post",
          code: "DWJBL-20261215-002",
          entryMode: "backfill",
          status: "reversed",
          borrowerKind: "other",
          borrowerNameSnapshot: "星海建材有限公司",
          projectId: null,
          projectNameSnapshot: null,
          amountYuan: dec("6000.0000"),
          disbursedOn: "2026-12-13",
          fundingChannel: "company",
          openingTreatment: "post_opening_deduct",
          accountId: "acc-ol-1",
          externalChannelLabel: null,
          reason: "紧急线下垫付借出",
          interestNote: null,
          note: "财务主管密码确认补录",
          evidenceReference: "网银回单-BF-002",
          registrationId: "reg-ol-bf-post",
          reversalRegistrationId: "reg-ol-bf-post-rev",
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-13T04:00:00.000Z"),
          createdAt: new Date("2026-12-13T03:00:00.000Z"),
          reversedByUserId: "u-fin-dir",
          reversedAt: new Date("2026-12-13T08:00:00.000Z"),
          reversalReason: "收款户名录错冲销"
        },
        {
          id: "ol-bf-hist",
          code: "DWJBL-20261120-003",
          entryMode: "backfill",
          status: "confirmed",
          borrowerKind: "person",
          borrowerNameSnapshot: "孙老板",
          projectId: "proj-1",
          projectNameSnapshot: "昆明东站市政工程",
          amountYuan: dec("15000.0000"),
          disbursedOn: "2026-11-20",
          fundingChannel: "company",
          openingTreatment: "included_in_opening",
          accountId: "acc-ol-1",
          externalChannelLabel: null,
          reason: "启用前历史出借补录",
          interestNote: null,
          note: "旧账已含期初",
          evidenceReference: "历史借条-003",
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-15T02:00:00.000Z"),
          createdAt: new Date("2026-12-15T01:30:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "ol-bf-ext",
          code: "DWJBL-20261110-004",
          entryMode: "backfill",
          status: "confirmed",
          borrowerKind: "person",
          borrowerNameSnapshot: "外部渠道借款人",
          projectId: null,
          projectNameSnapshot: null,
          amountYuan: dec("9000.0000"),
          disbursedOn: "2026-11-10",
          fundingChannel: "external_channel",
          openingTreatment: "included_in_opening",
          accountId: "acc-ol-1",
          externalChannelLabel: "老微信零钱",
          reason: "体外渠道旧账",
          interestNote: null,
          note: null,
          evidenceReference: "微信记录-004",
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-15T02:10:00.000Z"),
          createdAt: new Date("2026-12-15T02:05:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        }
      ],
      outboundLoanDisbursement: [
        {
          id: "old-1",
          code: "DWJFK-20261212-001",
          outboundLoanId: "ol-app-1",
          status: "confirmed",
          fundingChannel: "company",
          openingTreatment: "post_opening_deduct",
          accountId: "acc-ol-1",
          amountYuan: dec("20000.0000"),
          paidOn: "2026-12-12",
          paymentMethod: "bank_transfer",
          directorProxyReason: null,
          evidenceReference: "网银回单-FK-001",
          note: "首笔全额放款",
          registrationId: "reg-ol-disb-1",
          reversalRegistrationId: null,
          executedByUserId: "u-cashier",
          executedAt: new Date("2026-12-12T04:00:00.000Z"),
          createdAt: new Date("2026-12-12T04:00:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        }
      ],
      outboundLoanRepayment: [
        {
          id: "olr-post-1",
          code: "DWJHK-20261214-001",
          status: "reversed",
          borrowerKind: "person",
          borrowerNameSnapshot: "赵包工头",
          projectId: null,
          projectNameSnapshot: null,
          amountYuan: dec("8000.0000"),
          receivedOn: "2026-12-14",
          receiptChannel: "company",
          openingTreatment: "post_opening_add",
          accountId: "acc-ol-1",
          externalChannelLabel: null,
          thirdPartyPayerEnabled: true,
          actualPayerName: "云泰建筑劳务有限公司",
          thirdPartyPayerBasis: "赵包工头出具代还确认函",
          evidenceReference: "收款回单-HK-001",
          note: "收回部分本金",
          registrationId: "reg-ol-repay-1",
          reversalRegistrationId: "reg-ol-repay-1-rev",
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-14T04:00:00.000Z"),
          createdAt: new Date("2026-12-14T03:00:00.000Z"),
          reversedByUserId: "u-fin-dir",
          reversedAt: new Date("2026-12-14T09:00:00.000Z"),
          reversalReason: "收款日期填错冲销重录"
        },
        {
          id: "olr-hist-2",
          code: "DWJHK-20261125-002",
          status: "confirmed",
          borrowerKind: "person",
          borrowerNameSnapshot: "孙老板",
          projectId: null,
          projectNameSnapshot: null,
          amountYuan: dec("4500.0000"),
          receivedOn: "2026-11-25",
          receiptChannel: "company",
          openingTreatment: "included_in_opening",
          accountId: "acc-ol-1",
          externalChannelLabel: null,
          thirdPartyPayerEnabled: true,
          actualPayerName: "孙妻个人卡",
          thirdPartyPayerBasis: "家属微信代还",
          evidenceReference: "历史收款回单-002",
          note: null,
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-15T03:00:00.000Z"),
          createdAt: new Date("2026-12-15T02:30:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "olr-ext-3",
          code: "DWJHK-20261118-003",
          status: "confirmed",
          borrowerKind: "person",
          borrowerNameSnapshot: "外部还款人",
          projectId: null,
          projectNameSnapshot: null,
          amountYuan: dec("2000.0000"),
          receivedOn: "2026-11-18",
          receiptChannel: "external_channel",
          openingTreatment: "included_in_opening",
          accountId: "acc-ol-1",
          externalChannelLabel: "体外支付宝",
          thirdPartyPayerEnabled: false,
          actualPayerName: null,
          thirdPartyPayerBasis: null,
          evidenceReference: "支付宝凭证-003",
          note: null,
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-15T03:10:00.000Z"),
          createdAt: new Date("2026-12-15T03:05:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        }
      ],
      bankFeeRegistration: [
        {
          id: "bf-ol-disb",
          code: "SXF20261212-099",
          status: "confirmed",
          entryMode: "attached_to_payment",
          feeCategory: "transfer_fee",
          accountId: "acc-ol-1",
          openingTreatment: "included_in_opening",
          amountCents: 1200n,
          occurredOn: "2026-12-12",
          sourceBusinessType: "outbound_loan_disbursement",
          sourceBusinessId: "old-1",
          sourceBusinessCodeSnapshot: "DWJFK-20261212-001",
          evidenceReference: "手续费-FK-001",
          note: null,
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-cashier",
          confirmedAt: new Date("2026-12-12T04:01:00.000Z"),
          createdAt: new Date("2026-12-12T04:01:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "bf-ol-bf",
          code: "SXF20261213-099",
          status: "confirmed",
          entryMode: "attached_to_payment",
          feeCategory: "transfer_fee",
          accountId: "acc-ol-1",
          openingTreatment: "included_in_opening",
          amountCents: 800n,
          occurredOn: "2026-12-13",
          sourceBusinessType: "outbound_loan_backfill",
          sourceBusinessId: "ol-bf-post",
          sourceBusinessCodeSnapshot: "DWJBL-20261215-002",
          evidenceReference: "手续费-BF-002",
          note: null,
          registrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-cashier",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-13T04:01:00.000Z"),
          createdAt: new Date("2026-12-13T04:01:00.000Z"),
          reversedByUserId: null,
          reversedAt: null,
          reversalReason: null
        }
      ],
      project: [{ id: "proj-1", name: "昆明东站市政工程" }],
      user: [
        { id: "u-cashier", name: "陈出纳" },
        { id: "u-fin-dir", name: "王财务主管" }
      ]
    });

    const baseReg = {
      accountId: "acc-ol-1",
      approvalInstanceId: null,
      coveredExecutionIds: [],
      transferId: null,
      asOfDate: "2026-12-10",
      evidenceReference: "网银核对",
      reconciliationNote: "已核对",
      reason: "系统联动登记",
      payloadFingerprint: "fp",
      createdByUserId: "u-fin-dir",
      confirmedByUserId: "u-fin-dir",
      reviewNote: null,
      closedByUserId: null,
      closedAt: null,
      closeReason: null
    };
    const mkSource = (id: string, regId: string, prevId: string | null, amount: string) => [
      {
        id,
        registrationId: regId,
        lineNo: 1,
        previousSourceBatchId: prevId,
        receivedTransferLineId: null,
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: dec(amount)
      }
    ];

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-ol-1",
          scopeKey: "company:co-ol-1",
          kind: "company",
          companyEntityId: "co-ol-1",
          registrations: [
            {
              ...baseReg,
              id: "reg-open",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              balanceYuan: dec("100000.0000"),
              idempotencyKey: "k-open",
              confirmedAt: new Date("2026-12-10T02:00:00.000Z"),
              createdAt: new Date("2026-12-10T02:00:00.000Z"),
              sources: mkSource("s1", "reg-open", null, "100000.0000")
            },
            {
              ...baseReg,
              id: "reg-ol-disb-1",
              version: 2,
              kind: "outbound_loan_disbursement",
              status: "confirmed",
              previousRegistrationId: "reg-open",
              balanceYuan: dec("80000.0000"),
              idempotencyKey: "k-disb-1",
              confirmedAt: new Date("2026-12-12T04:00:00.000Z"),
              createdAt: new Date("2026-12-12T04:00:00.000Z"),
              sources: mkSource("s2", "reg-ol-disb-1", "s1", "80000.0000")
            },
            {
              ...baseReg,
              id: "reg-ol-bf-post",
              version: 3,
              kind: "outbound_loan_disbursement",
              status: "confirmed",
              previousRegistrationId: "reg-ol-disb-1",
              balanceYuan: dec("74000.0000"),
              idempotencyKey: "k-bf-post",
              confirmedAt: new Date("2026-12-13T04:00:00.000Z"),
              createdAt: new Date("2026-12-13T04:00:00.000Z"),
              sources: mkSource("s3", "reg-ol-bf-post", "s2", "74000.0000")
            },
            {
              ...baseReg,
              id: "reg-ol-bf-post-rev",
              version: 4,
              kind: "outbound_loan_disbursement_reversal",
              status: "confirmed",
              previousRegistrationId: "reg-ol-bf-post",
              balanceYuan: dec("80000.0000"),
              idempotencyKey: "k-bf-post-rev",
              confirmedAt: new Date("2026-12-13T08:00:00.000Z"),
              createdAt: new Date("2026-12-13T08:00:00.000Z"),
              sources: mkSource("s4", "reg-ol-bf-post-rev", "s3", "80000.0000")
            },
            {
              ...baseReg,
              id: "reg-ol-repay-1",
              version: 5,
              kind: "outbound_loan_repayment",
              status: "confirmed",
              previousRegistrationId: "reg-ol-bf-post-rev",
              balanceYuan: dec("88000.0000"),
              idempotencyKey: "k-repay-1",
              confirmedAt: new Date("2026-12-14T04:00:00.000Z"),
              createdAt: new Date("2026-12-14T04:00:00.000Z"),
              sources: mkSource("s5", "reg-ol-repay-1", "s4", "88000.0000")
            },
            {
              ...baseReg,
              id: "reg-ol-repay-1-rev",
              version: 6,
              kind: "outbound_loan_repayment_reversal",
              status: "confirmed",
              previousRegistrationId: "reg-ol-repay-1",
              balanceYuan: dec("80000.0000"),
              idempotencyKey: "k-repay-1-rev",
              confirmedAt: new Date("2026-12-14T09:00:00.000Z"),
              createdAt: new Date("2026-12-14T09:00:00.000Z"),
              sources: mkSource("s6", "reg-ol-repay-1-rev", "s5", "80000.0000")
            }
          ]
        }
      ],
      scopes: [{ scopeKey: "company:co-ol-1", name: "测试甲建工", companyEntityId: "co-ol-1", kind: "company", active: true }],
      companies: [{ id: "co-ol-1", name: "测试甲建工" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: (id) => (id === "u-fin-dir" ? "王财务主管" : "陈出纳"),
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_accountant"],
      actorUserId: "u-acc"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-ol-1") ?? [];
    const byId = new Map(entries.map((row) => [row.id, row]));

    // 严禁跌落为 correction，且 external_channel 绝不入系统账户明细账
    expect(entries.filter((row) => row.businessKind === "correction")).toHaveLength(0);
    expect(byId.get("outbound-loan-backfill:ol-bf-ext")).toBeUndefined();
    expect(byId.get("outbound-loan-repayment:olr-ext-3")).toBeUndefined();

    // 1. 审批型对外出借放款
    expect(byId.get("reg:reg-ol-disb-1")).toMatchObject({
      businessKind: "outbound_loan_disbursement",
      businessKindLabel: "对外出借放款",
      affectsBalance: true,
      includedInOpening: false,
      direction: "outflow",
      changeYuan: "-20000.0000",
      balanceAfterYuan: "80000.0000",
      occurredDate: "2026-12-12",
      businessCode: "DWJFK-20261212-001",
      projectId: "proj-1",
      projectName: "昆明东站市政工程",
      payerName: "测试甲建工",
      payeeName: "赵包工头",
      detailPath: "/借款总台账/对外出借/ol-app-1",
      detailActionLabel: "查看对外出借"
    });
    expect(byId.get("reg:reg-ol-disb-1")?.summary).toContain("借款人：赵包工头");

    // 2. 补录已出借（post_opening_deduct）及冲销回补
    expect(byId.get("reg:reg-ol-bf-post")).toMatchObject({
      businessKind: "outbound_loan_disbursement",
      businessKindLabel: "对外出借放款",
      direction: "outflow",
      changeYuan: "-6000.0000",
      balanceAfterYuan: "74000.0000",
      businessCode: "DWJBL-20261215-002",
      projectName: "公司层面出借",
      payerName: "测试甲建工",
      payeeName: "星海建材有限公司",
      detailPath: "/借款总台账/补录已出借/ol-bf-post"
    });
    expect(byId.get("reg:reg-ol-bf-post-rev")).toMatchObject({
      businessKind: "outbound_loan_disbursement_reversal",
      businessKindLabel: "对外出借冲销回补",
      direction: "inflow",
      changeYuan: "+6000.0000",
      balanceAfterYuan: "80000.0000",
      payerName: "星海建材有限公司",
      payeeName: "测试甲建工",
      reason: "收款户名录错冲销",
      detailPath: "/借款总台账/补录已出借/ol-bf-post"
    });

    // 3. 收回出借本金（第三方代还）及收回冲销
    expect(byId.get("reg:reg-ol-repay-1")).toMatchObject({
      businessKind: "outbound_loan_repayment",
      businessKindLabel: "对外出借收回本金",
      direction: "inflow",
      changeYuan: "+8000.0000",
      balanceAfterYuan: "88000.0000",
      occurredDate: "2026-12-14",
      businessCode: "DWJHK-20261214-001",
      payerName: "云泰建筑劳务有限公司（第三方代还）",
      payeeName: "测试甲建工",
      detailPath: "/借款总台账/收回本金/olr-post-1"
    });
    expect(byId.get("reg:reg-ol-repay-1")?.summary).toContain("借款人：赵包工头");
    expect(byId.get("reg:reg-ol-repay-1")?.summary).toContain("实际付款方：云泰建筑劳务有限公司（第三方代还）");
    expect(byId.get("reg:reg-ol-repay-1")?.summary).toContain("代还依据：赵包工头出具代还确认函");

    expect(byId.get("reg:reg-ol-repay-1-rev")).toMatchObject({
      businessKind: "outbound_loan_repayment_reversal",
      businessKindLabel: "对外出借收回本金冲销",
      direction: "outflow",
      changeYuan: "-8000.0000",
      balanceAfterYuan: "80000.0000",
      payerName: "测试甲建工",
      payeeName: "云泰建筑劳务有限公司（第三方代还）",
      reason: "收款日期填错冲销重录",
      detailPath: "/借款总台账/收回本金/olr-post-1"
    });

    // 4. 历史 included_in_opening 补录已出借 & 收回本金（默认折叠：affectsBalance=false, includedInOpening=true）
    expect(byId.get("outbound-loan-backfill:ol-bf-hist")).toMatchObject({
      entrySource: "outbound_loan",
      kind: "outbound_loan_disbursement",
      businessKind: "outbound_loan_disbursement",
      businessKindLabel: "对外出借放款",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "15000.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-11-20",
      businessCode: "DWJBL-20261120-003",
      payerName: "测试甲建工",
      payeeName: "孙老板",
      detailPath: "/借款总台账/补录已出借/ol-bf-hist"
    });
    expect(byId.get("outbound-loan-backfill:ol-bf-hist")?.summary).toContain("借款人：孙老板");

    expect(byId.get("outbound-loan-repayment:olr-hist-2")).toMatchObject({
      entrySource: "outbound_loan_repayment",
      kind: "outbound_loan_repayment",
      businessKind: "outbound_loan_repayment",
      businessKindLabel: "对外出借收回本金",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "4500.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-11-25",
      businessCode: "DWJHK-20261125-002",
      payerName: "孙妻个人卡（第三方代还）",
      payeeName: "测试甲建工",
      detailPath: "/借款总台账/收回本金/olr-hist-2"
    });
    expect(byId.get("outbound-loan-repayment:olr-hist-2")?.summary).toContain("实际付款方：孙妻个人卡（第三方代还）");

    // 5. 随单银行手续费精确跳转至对外出借 / 补录已出借详情
    expect(byId.get("bank-fee:bf-ol-disb")).toMatchObject({
      detailPath: "/借款总台账/对外出借/ol-app-1",
      detailActionLabel: "查看关联对外出借"
    });
    expect(byId.get("bank-fee:bf-ol-bf")).toMatchObject({
      detailPath: "/借款总台账/补录已出借/ol-bf-post",
      detailActionLabel: "查看关联补录已出借"
    });
  });

  it("非系统内人员暂支放款、余款退回/冲销、历史已含期初暂支及线下补录均安全展示姓名与非系统内人员标识且不以 null 查 User 表", async () => {
    const tx = makeFakeTx({
      employeeProjectLoanEntry: [
        {
          id: "le-ext-disb",
          loanAccountId: "la-ext-1",
          entryType: "disbursement",
          amountCents: 150000n,
          sourceExpenseClaimId: "claim-ext-loan",
          sourceRepaymentId: null,
          fundAccountId: "acc-cash",
          fundRegistrationId: "reg-ext-disb",
          openingTreatment: "not_included",
          openingReason: null,
          openingEvidence: null,
          occurredAt: new Date("2026-12-09T01:00:00.000Z"),
          createdAt: new Date("2026-12-09T01:00:00.000Z"),
          createdByUserId: "u-keeper",
          note: "外部施工队备用金"
        },
        {
          id: "le-ext-repay",
          loanAccountId: "la-ext-1",
          entryType: "repayment",
          amountCents: 50000n,
          sourceExpenseClaimId: "claim-ext-loan",
          sourceRepaymentId: "repay-ext-1",
          fundAccountId: "acc-cash",
          fundRegistrationId: "reg-ext-repay",
          openingTreatment: "not_included",
          openingReason: null,
          openingEvidence: null,
          occurredAt: new Date("2026-12-09T02:00:00.000Z"),
          createdAt: new Date("2026-12-09T02:00:00.000Z"),
          createdByUserId: "u-keeper",
          note: "退回多余备用金"
        },
        {
          id: "le-ext-repay-rev",
          loanAccountId: "la-ext-2-unnamed",
          entryType: "reversal",
          amountCents: 50000n,
          sourceExpenseClaimId: null,
          sourceRepaymentId: "repay-ext-2",
          fundAccountId: "acc-cash",
          fundRegistrationId: "reg-ext-repay-rev",
          openingTreatment: "not_included",
          openingReason: null,
          openingEvidence: null,
          occurredAt: new Date("2026-12-09T03:00:00.000Z"),
          createdAt: new Date("2026-12-09T03:00:00.000Z"),
          createdByUserId: "u-keeper",
          note: "退回冲销"
        },
        {
          id: "le-ext-hist",
          loanAccountId: "la-ext-1",
          entryType: "disbursement",
          amountCents: 80000n,
          sourceExpenseClaimId: "claim-ext-loan",
          sourceRepaymentId: null,
          fundAccountId: "acc-cash",
          fundRegistrationId: null,
          openingTreatment: "included_in_opening",
          openingReason: "期初前现金借支",
          openingEvidence: "借条-ext-01",
          occurredAt: new Date("2026-11-28T00:00:00.000Z"),
          createdAt: new Date("2026-12-09T00:30:00.000Z"),
          createdByUserId: "u-keeper",
          note: "历史外部备用金"
        }
      ],
      employeeLoanRepayment: [
        {
          id: "repay-ext-1",
          loanAccountId: "la-ext-1",
          amountCents: 50000n,
          repaidAt: new Date("2026-12-09T02:00:00.000Z"),
          confirmationNote: "现金退回余款",
          reversalReason: null,
          reversedAt: null,
          fundRegistrationId: "reg-ext-repay",
          reversalFundRegistrationId: null
        },
        {
          id: "repay-ext-2",
          loanAccountId: "la-ext-2-unnamed",
          amountCents: 50000n,
          repaidAt: new Date("2026-12-09T02:30:00.000Z"),
          confirmationNote: null,
          reversalReason: "退回录错冲销",
          reversedAt: new Date("2026-12-09T03:00:00.000Z"),
          fundRegistrationId: null,
          reversalFundRegistrationId: "reg-ext-repay-rev"
        }
      ],
      employeeProjectLoanAccount: [
        {
          id: "la-ext-1",
          userId: null,
          borrowerKind: "external_person",
          borrowerKey: "external:老王",
          borrowerNameSnapshot: "老王",
          projectId: "proj-1",
          companyEntityId: null
        },
        {
          id: "la-ext-2-unnamed",
          userId: null,
          borrowerKind: "external_person",
          borrowerKey: "external:未知",
          borrowerNameSnapshot: null,
          projectId: null,
          companyEntityId: null
        }
      ],
      expenseClaim: [
        {
          id: "claim-ext-loan",
          code: "JK-20261209-001",
          claimType: "loan",
          projectId: "proj-1",
          applicantNameSnapshot: "老王",
          payeeNameSnapshot: null,
          reason: "外部人员工地备用金",
          companyEntityId: null,
          companyEntityNameSnapshot: null
        }
      ],
      offlinePaidBackfillRecord: [
        {
          id: "ob-ext-post",
          code: "BL-20261209-010",
          accountId: "acc-cash",
          businessType: "employee_loan",
          openingTreatment: "post_opening_deduct",
          status: "confirmed",
          paidAmountCents: 60000n,
          projectId: "proj-1",
          projectNameSnapshot: "示范项目",
          payeeName: "老王",
          loanBorrowerUserId: null,
          loanBorrowerNameSnapshot: "老王",
          paidOn: "2026-12-09",
          summary: "线下已付外部备用金补录",
          reason: "工地临时借支",
          offlineDocumentNo: "JT-010",
          paymentRegistrationId: "reg-ext-ob",
          reversalRegistrationId: null,
          createdByUserId: "u-keeper",
          confirmedByUserId: "u-keeper",
          confirmedAt: new Date("2026-12-09T04:00:00Z"),
          createdAt: new Date("2026-12-09T04:00:00Z"),
          reversedAt: null,
          reversalReason: null
        },
        {
          id: "ob-ext-hist",
          code: "BL-20261205-011",
          accountId: "acc-cash",
          businessType: "employee_loan",
          openingTreatment: "included_in_opening",
          status: "confirmed",
          paidAmountCents: 40000n,
          projectId: "proj-1",
          projectNameSnapshot: "示范项目",
          payeeName: "老王",
          loanBorrowerUserId: null,
          loanBorrowerNameSnapshot: "老王",
          paidOn: "2026-12-05",
          summary: "历史外部备用金补录",
          reason: "已含期初余额",
          offlineDocumentNo: "JT-011",
          paymentRegistrationId: null,
          reversalRegistrationId: null,
          createdByUserId: "u-keeper",
          confirmedByUserId: "u-keeper",
          confirmedAt: new Date("2026-12-09T04:30:00Z"),
          createdAt: new Date("2026-12-09T04:30:00Z"),
          reversedAt: null,
          reversalReason: null
        }
      ],
      project: [{ id: "proj-1", name: "示范项目" }],
      user: [{ id: "u-keeper", name: "杨颖" }]
    });
    const userFindManySpy = jest.spyOn(tx.user, "findMany");

    const baseReg = {
      accountId: "acc-cash", approvalInstanceId: null, coveredExecutionIds: [], transferId: null,
      asOfDate: "2026-12-08", evidenceReference: "ref", reconciliationNote: "note", reason: "reason",
      payloadFingerprint: "fp", createdByUserId: "u-keeper", confirmedByUserId: "u-keeper",
      reviewNote: null, closedByUserId: null, closedAt: null, closeReason: null, sources: []
    };

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-cash",
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          registrations: [
            { ...baseReg, id: "reg-open", version: 1, kind: "opening", status: "confirmed", previousRegistrationId: null, balanceYuan: dec("10000.0000"), idempotencyKey: "1", confirmedAt: new Date("2026-12-08T01:00:00Z"), createdAt: new Date("2026-12-08T01:00:00Z") },
            { ...baseReg, id: "reg-ext-disb", version: 2, kind: "employee_loan_disbursement", status: "confirmed", previousRegistrationId: "reg-open", balanceYuan: dec("8500.0000"), idempotencyKey: "2", confirmedAt: new Date("2026-12-09T01:00:00Z"), createdAt: new Date("2026-12-09T01:00:00Z") },
            { ...baseReg, id: "reg-ext-repay", version: 3, kind: "employee_loan_repayment", status: "confirmed", previousRegistrationId: "reg-ext-disb", balanceYuan: dec("9000.0000"), idempotencyKey: "3", confirmedAt: new Date("2026-12-09T02:00:00Z"), createdAt: new Date("2026-12-09T02:00:00Z") },
            { ...baseReg, id: "reg-ext-repay-rev", version: 4, kind: "employee_loan_repayment_reversal", status: "confirmed", previousRegistrationId: "reg-ext-repay", balanceYuan: dec("8500.0000"), idempotencyKey: "4", confirmedAt: new Date("2026-12-09T03:00:00Z"), createdAt: new Date("2026-12-09T03:00:00Z") },
            { ...baseReg, id: "reg-ext-ob", version: 5, kind: "offline_backfill_payment", status: "confirmed", previousRegistrationId: "reg-ext-repay-rev", balanceYuan: dec("7900.0000"), idempotencyKey: "5", confirmedAt: new Date("2026-12-09T04:00:00Z"), createdAt: new Date("2026-12-09T04:00:00Z") }
          ]
        }
      ],
      scopes: [{ scopeKey: "public_cash", name: "公共现金", companyEntityId: null, kind: "public_cash", active: true }],
      companies: [],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "杨颖",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["comprehensive_director"],
      actorUserId: "u-keeper"
    });

    // 确保 tx.user.findMany 只传入非 null 的 userId
    for (const call of userFindManySpy.mock.calls) {
      const ids = (call[0] as { where?: { id?: { in?: unknown[] } } })?.where?.id?.in ?? [];
      expect(ids.every(id => typeof id === "string" && id.length > 0)).toBe(true);
    }

    const rows = result.ledgerEntriesByScope.get("public_cash") ?? [];
    const byId = new Map(rows.map(row => [row.id, row]));

    expect(byId.get("reg:reg-ext-disb")).toMatchObject({
      businessKind: "employee_loan_disbursement",
      payerName: "公共现金",
      payeeName: "老王（非系统内人员）",
      businessCode: "JK-20261209-001",
      detailPath: "/费用与报销/claim-ext-loan"
    });
    expect(byId.get("reg:reg-ext-repay")).toMatchObject({
      businessKind: "employee_loan_repayment",
      payerName: "老王（非系统内人员）",
      payeeName: "公共现金"
    });
    expect(byId.get("reg:reg-ext-repay-rev")).toMatchObject({
      businessKind: "employee_loan_repayment_reversal",
      payerName: "公共现金",
      payeeName: "非系统内人员"
    });
    expect(byId.get("loan-opening:le-ext-hist")).toMatchObject({
      businessKind: "employee_loan_disbursement",
      includedInOpening: true,
      payerName: "公共现金",
      payeeName: "老王（非系统内人员）"
    });
    expect(byId.get("reg:reg-ext-ob")).toMatchObject({
      businessKind: "offline_backfill_payment",
      payerName: "公共现金",
      payeeName: "老王（非系统内人员）",
      detailPath: "/线下已付补录/ob-ext-post"
    });
    expect(byId.get("offline:ob-ext-hist")).toMatchObject({
      businessKind: "offline_backfill_payment",
      includedInOpening: true,
      payerName: "公共现金",
      payeeName: "老王（非系统内人员）",
      detailPath: "/线下已付补录/ob-ext-hist"
    });
  });

  it("完整渲染自营总包业主直接工程款到账/更正/冲减及核对日前已含期初折叠记录（明示业主与项目并跳转项目收支）", async () => {
    const tx = makeFakeTx({
      projectUpstreamFundFact: [
        {
          id: "od-in-1",
          projectId: "proj-self-1",
          factType: "owner_payment_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-12-10T02:00:00.000Z"),
          amountCents: 30000000n,
          counterpartyName: "市水务局",
          companyEntityId: "co-gc-1",
          affiliateCompanyContractId: null,
          affiliateSettlementFactId: null,
          invoiceRecordId: null,
          affiliateNameSnapshot: "甲总包建工有限公司",
          description: "水务局运维首笔预付款",
          evidenceReference: "网银回单-YZ-20261210",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-gc",
          fundRegistrationId: "reg-od-in",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-cashier",
          confirmedByUserId: "u-cashier",
          confirmedAt: new Date("2026-12-10T02:10:00.000Z"),
          createdAt: new Date("2026-12-10T02:05:00.000Z")
        },
        {
          id: "od-corr-1",
          projectId: "proj-self-1",
          factType: "owner_payment_to_company",
          entryKind: "correction",
          adjustsFactId: "od-in-1",
          effectDirection: "increase",
          occurredAt: new Date("2026-12-11T02:00:00.000Z"),
          amountCents: 28000000n,
          counterpartyName: "市水务局",
          companyEntityId: "co-gc-1",
          affiliateCompanyContractId: null,
          affiliateSettlementFactId: null,
          invoiceRecordId: null,
          affiliateNameSnapshot: "甲总包建工有限公司",
          description: "更正业主直付金额调减 20000 元",
          evidenceReference: "更正回单-YZ-20261211",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-gc",
          fundRegistrationId: "reg-od-corr",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-11T03:00:00.000Z"),
          createdAt: new Date("2026-12-11T02:55:00.000Z")
        },
        {
          id: "od-rev-1",
          projectId: "proj-self-1",
          factType: "owner_payment_to_company",
          entryKind: "reversal",
          adjustsFactId: "od-corr-1",
          effectDirection: "decrease",
          occurredAt: new Date("2026-12-12T02:00:00.000Z"),
          amountCents: 28000000n,
          counterpartyName: "市水务局",
          companyEntityId: "co-gc-1",
          affiliateCompanyContractId: null,
          affiliateSettlementFactId: null,
          invoiceRecordId: null,
          affiliateNameSnapshot: "甲总包建工有限公司",
          description: "业主直付录错冲减",
          evidenceReference: "冲减回单-YZ-20261212",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-gc",
          fundRegistrationId: "reg-od-rev",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-12T03:00:00.000Z"),
          createdAt: new Date("2026-12-12T02:55:00.000Z")
        },
        {
          id: "od-hist-1",
          projectId: "proj-self-1",
          factType: "owner_payment_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-11-20T02:00:00.000Z"),
          amountCents: 15000000n,
          counterpartyName: "市水务局",
          companyEntityId: "co-gc-1",
          affiliateCompanyContractId: null,
          affiliateSettlementFactId: null,
          invoiceRecordId: null,
          affiliateNameSnapshot: "甲总包建工有限公司",
          description: "核对日前已含期初业主直付",
          evidenceReference: "历史回单-YZ-20261120",
          fundOpeningTreatment: "included_in_opening",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-gc",
          fundRegistrationId: null,
          fundBalanceSkippedReason: "included_in_opening",
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-13T01:00:00.000Z"),
          createdAt: new Date("2026-12-13T00:55:00.000Z")
        },
        {
          id: "od-hist-rev-1",
          projectId: "proj-self-1",
          factType: "owner_payment_to_company",
          entryKind: "reversal",
          adjustsFactId: "od-hist-1",
          effectDirection: "decrease",
          occurredAt: new Date("2026-11-21T02:00:00.000Z"),
          amountCents: 5000000n,
          counterpartyName: "市水务局",
          companyEntityId: "co-gc-1",
          affiliateCompanyContractId: null,
          affiliateSettlementFactId: null,
          invoiceRecordId: null,
          affiliateNameSnapshot: "甲总包建工有限公司",
          description: "核对日前历史业主直付冲减",
          evidenceReference: "历史冲减-YZ-20261121",
          fundOpeningTreatment: "included_in_opening",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: null,
          fundRegistrationId: null,
          fundBalanceSkippedReason: "included_in_opening",
          status: "confirmed",
          recordedByUserId: "u-fin-dir",
          confirmedByUserId: "u-fin-dir",
          confirmedAt: new Date("2026-12-13T02:00:00.000Z"),
          createdAt: new Date("2026-12-13T01:55:00.000Z")
        }
      ],
      project: [{ id: "proj-self-1", name: "水务局运维项目" }],
      user: [
        { id: "u-cashier", name: "陈出纳" },
        { id: "u-fin-dir", name: "王财务主管" }
      ]
    });

    const baseReg = {
      accountId: "acc-co-gc",
      approvalInstanceId: null,
      coveredExecutionIds: [],
      transferId: null,
      asOfDate: "2026-12-01",
      evidenceReference: "ref",
      reconciliationNote: "note",
      reason: "reason",
      payloadFingerprint: "fp",
      createdByUserId: "u-cashier",
      confirmedByUserId: "u-cashier",
      reviewNote: null,
      closedByUserId: null,
      closedAt: null,
      closeReason: null
    };

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-co-gc",
          scopeKey: "company:co-gc-1",
          kind: "company",
          companyEntityId: "co-gc-1",
          registrations: [
            {
              ...baseReg,
              id: "reg-open",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              balanceYuan: dec("100000.0000"),
              idempotencyKey: "k-open",
              confirmedAt: new Date("2026-12-01T01:00:00.000Z"),
              createdAt: new Date("2026-12-01T01:00:00.000Z"),
              sources: [
                {
                  id: "src-base",
                  registrationId: "reg-open",
                  lineNo: 1,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("100000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-od-in",
              version: 2,
              kind: "owner_direct_receipt",
              status: "confirmed",
              previousRegistrationId: "reg-open",
              balanceYuan: dec("400000.0000"),
              idempotencyKey: "k-od-in",
              confirmedAt: new Date("2026-12-10T02:10:00.000Z"),
              createdAt: new Date("2026-12-10T02:10:00.000Z"),
              sources: [
                {
                  id: "src-base-2",
                  registrationId: "reg-od-in",
                  lineNo: 1,
                  previousSourceBatchId: "src-base",
                  receivedTransferLineId: null,
                  sourceStatus: "pending",
                  sourceName: null,
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: dec("100000.0000")
                },
                {
                  id: "src-od-1",
                  registrationId: "reg-od-in",
                  lineNo: 2,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "业主工程款 · 市水务局",
                  projectStatus: "project",
                  projectId: "proj-self-1",
                  amountYuan: dec("300000.0000")
                }
              ]
            },
            {
              ...baseReg,
              id: "reg-od-corr",
              version: 3,
              kind: "owner_direct_correction",
              status: "confirmed",
              previousRegistrationId: "reg-od-in",
              balanceYuan: dec("380000.0000"),
              idempotencyKey: "k-od-corr",
              createdByUserId: "u-fin-dir",
              confirmedByUserId: "u-fin-dir",
              confirmedAt: new Date("2026-12-11T03:00:00.000Z"),
              createdAt: new Date("2026-12-11T03:00:00.000Z"),
              sources: []
            },
            {
              ...baseReg,
              id: "reg-od-rev",
              version: 4,
              kind: "owner_direct_reversal",
              status: "confirmed",
              previousRegistrationId: "reg-od-corr",
              balanceYuan: dec("100000.0000"),
              idempotencyKey: "k-od-rev",
              createdByUserId: "u-fin-dir",
              confirmedByUserId: "u-fin-dir",
              confirmedAt: new Date("2026-12-12T03:00:00.000Z"),
              createdAt: new Date("2026-12-12T03:00:00.000Z"),
              sources: []
            }
          ]
        }
      ],
      scopes: [
        {
          scopeKey: "company:co-gc-1",
          name: "甲总包建工有限公司",
          companyEntityId: "co-gc-1",
          kind: "company",
          active: true
        }
      ],
      companies: [{ id: "co-gc-1", name: "甲总包建工有限公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: (id) => (id === "u-fin-dir" ? "王财务主管" : "陈出纳"),
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_accountant"],
      actorUserId: "u-acc"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-gc-1") ?? [];
    const byId = new Map(entries.map(row => [row.id, row]));

    // None of the owner_direct_* rows may fall back to "correction"
    expect(entries.filter(row => row.businessKind === "correction")).toHaveLength(0);

    expect(byId.get("reg:reg-od-in")).toMatchObject({
      businessKind: "owner_direct_receipt",
      businessKindLabel: "业主直接工程款到账",
      affectsBalance: true,
      includedInOpening: false,
      direction: "inflow",
      changeYuan: "+300000.0000",
      balanceAfterYuan: "400000.0000",
      occurredDate: "2026-12-10",
      projectId: "proj-self-1",
      projectName: "水务局运维项目",
      payerName: "市水务局",
      payeeName: "甲总包建工有限公司",
      evidenceReference: "网银回单-YZ-20261210",
      detailPath: "/项目经营?projectId=proj-self-1&tab=operations",
      detailActionLabel: "查看项目收支"
    });
    expect(byId.get("reg:reg-od-in")?.summary).toContain("市水务局");
    expect(byId.get("reg:reg-od-in")?.summary).toContain("水务局运维项目");

    expect(byId.get("reg:reg-od-corr")).toMatchObject({
      businessKind: "owner_direct_correction",
      businessKindLabel: "业主直接收款更正",
      affectsBalance: true,
      includedInOpening: false,
      direction: "outflow",
      changeYuan: "-20000.0000",
      balanceAfterYuan: "380000.0000",
      occurredDate: "2026-12-11",
      projectId: "proj-self-1",
      projectName: "水务局运维项目",
      payerName: "市水务局",
      payeeName: "甲总包建工有限公司",
      detailPath: "/项目经营?projectId=proj-self-1&tab=operations",
      detailActionLabel: "查看项目收支"
    });
    expect(byId.get("reg:reg-od-corr")?.summary).toContain("业主直接收款更正（差额 -20000.00 元）");
    expect(byId.get("reg:reg-od-corr")?.summary).toContain("市水务局");
    expect(byId.get("reg:reg-od-corr")?.summary).toContain("水务局运维项目");

    expect(byId.get("reg:reg-od-rev")).toMatchObject({
      businessKind: "owner_direct_reversal",
      businessKindLabel: "业主直接收款冲减",
      affectsBalance: true,
      includedInOpening: false,
      direction: "outflow",
      changeYuan: "-280000.0000",
      balanceAfterYuan: "100000.0000",
      occurredDate: "2026-12-12",
      projectId: "proj-self-1",
      projectName: "水务局运维项目",
      payerName: "甲总包建工有限公司",
      payeeName: "市水务局",
      detailPath: "/项目经营?projectId=proj-self-1&tab=operations",
      detailActionLabel: "查看项目收支"
    });
    expect(byId.get("reg:reg-od-rev")?.summary).toContain("市水务局");
    expect(byId.get("reg:reg-od-rev")?.summary).toContain("水务局运维项目");

    expect(byId.get("owner-direct:od-hist-1")).toMatchObject({
      entrySource: "owner_direct_receipt",
      businessKind: "owner_direct_receipt",
      businessKindLabel: "业主直接工程款到账",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "150000.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-11-20",
      projectId: "proj-self-1",
      projectName: "水务局运维项目",
      payerName: "市水务局",
      payeeName: "甲总包建工有限公司",
      detailPath: "/项目经营?projectId=proj-self-1&tab=operations",
      detailActionLabel: "查看项目收支"
    });
    expect(byId.get("owner-direct:od-hist-1")?.summary).toContain("市水务局");
    expect(byId.get("owner-direct:od-hist-1")?.summary).toContain("水务局运维项目");

    expect(byId.get("owner-direct:od-hist-rev-1")).toMatchObject({
      entrySource: "owner_direct_receipt",
      businessKind: "owner_direct_reversal",
      businessKindLabel: "业主直接收款冲减",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "50000.0000",
      balanceAfterYuan: null,
      occurredDate: "2026-11-21",
      payerName: "甲总包建工有限公司",
      payeeName: "市水务局",
      detailPath: "/项目经营?projectId=proj-self-1&tab=operations",
      detailActionLabel: "查看项目收支"
    });
  });

  it("folds both 'included' and 'included_in_opening' contract payments without deducting balance, and deducts only cashPaidCents for mixed outbound-loan offset payments (P0-1 & P0-2)", async () => {
    const tx = makeFakeTx({
      registeredPaymentFunding: [
        {
          executionId: "exec-opening-short",
          accountId: "acc-p0",
          balanceRegistrationId: "reg-open",
          actualPayerKind: "participating_company",
          actualPayerId: "co-p0",
          openingTreatment: "included",
          openingReason: "期初前已实付",
          openingEvidence: "银行历史回单-01"
        },
        {
          executionId: "exec-opening-long",
          accountId: "acc-p0",
          balanceRegistrationId: "reg-open",
          actualPayerKind: "participating_company",
          actualPayerId: "co-p0",
          openingTreatment: "included_in_opening",
          openingReason: "兼容旧口径已含期初",
          openingEvidence: "银行历史回单-02"
        },
        {
          executionId: "exec-mixed-offset",
          accountId: "acc-p0",
          balanceRegistrationId: "reg-open",
          actualPayerKind: "participating_company",
          actualPayerId: "co-p0",
          openingTreatment: "not_included",
          openingReason: "核对日后正常实付",
          openingEvidence: "FK-MIX-001"
        }
      ],
      paymentExecution: [
        {
          id: "exec-opening-short",
          paymentRequestId: "pr-1",
          companyEntityIdSnapshot: "co-p0",
          companyEntityNameSnapshot: "甲建工公司",
          amountCents: 30_000n,
          paidAt: new Date("2026-11-20T00:00:00.000Z"),
          executedByUserId: "u-cashier",
          createdAt: new Date("2026-12-02T01:00:00.000Z")
        },
        {
          id: "exec-opening-long",
          paymentRequestId: "pr-2",
          companyEntityIdSnapshot: "co-p0",
          companyEntityNameSnapshot: "甲建工公司",
          amountCents: 20_000n,
          paidAt: new Date("2026-11-21T00:00:00.000Z"),
          executedByUserId: "u-cashier",
          createdAt: new Date("2026-12-02T02:00:00.000Z")
        },
        {
          id: "exec-mixed-offset",
          paymentRequestId: "pr-3",
          companyEntityIdSnapshot: "co-p0",
          companyEntityNameSnapshot: "甲建工公司",
          amountCents: 100_000n, // ¥1,000.00 total: ¥600.00 cash + ¥400.00 outbound loan offset
          paidAt: new Date("2026-12-05T00:00:00.000Z"),
          executedByUserId: "u-cashier",
          createdAt: new Date("2026-12-05T03:00:00.000Z")
        }
      ],
      registeredFundPaymentAllocation: [
        {
          executionId: "exec-mixed-offset",
          accountId: "acc-p0",
          sourceBatchId: "src-open-1",
          amountCents: 60_000n
        }
      ],
      paymentExecutionOutboundLoanOffset: [
        {
          paymentExecutionId: "exec-mixed-offset",
          cashPaidCents: 60_000n,
          offsetAmountCents: 40_000n,
          borrowerNameSnapshot: "华兴劳务",
          status: "confirmed"
        }
      ],
      paymentRequest: [
        { id: "pr-1", code: "FK-OPEN-1", projectId: "proj-1", contractId: "con-1", affiliateContractFactId: null, paymentMatter: "历史进度款", amountCalculationExplanation: null },
        { id: "pr-2", code: "FK-OPEN-2", projectId: "proj-1", contractId: "con-1", affiliateContractFactId: null, paymentMatter: "历史进度款2", amountCalculationExplanation: null },
        { id: "pr-3", code: "FK-MIX-001", projectId: "proj-1", contractId: "con-1", affiliateContractFactId: null, paymentMatter: "混合现金与借款抵扣实付", amountCalculationExplanation: null }
      ],
      contract: [
        { id: "con-1", code: "HT-001", name: "钢筋劳务合同", counterparty: "华兴劳务" }
      ],
      project: [{ id: "proj-1", name: "高新项目" }],
      user: [{ id: "u-cashier", name: "陈出纳" }]
    });

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-p0",
          scopeKey: "company:co-p0",
          kind: "company",
          companyEntityId: "co-p0",
          registrations: [
            {
              id: "reg-open",
              accountId: "acc-p0",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              approvalInstanceId: null,
              coveredExecutionIds: [],
              transferId: null,
              balanceYuan: dec("5000.0000"),
              asOfDate: "2026-12-01",
              evidenceReference: "期初对账单",
              reconciliationNote: "核对一致",
              reason: "期初启用",
              idempotencyKey: "open-p0",
              payloadFingerprint: "fp-open",
              createdByUserId: "u-cashier",
              confirmedByUserId: "u-cashier",
              confirmedAt: new Date("2026-12-01T01:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-01T01:00:00.000Z"),
              sources: [
                {
                  id: "src-open-1",
                  registrationId: "reg-open",
                  lineNo: 1,
                  previousSourceBatchId: null,
                  receivedTransferLineId: null,
                  sourceStatus: "known",
                  sourceName: "项目自有款",
                  projectStatus: "project",
                  projectId: "proj-1",
                  amountYuan: dec("5000.0000")
                }
              ]
            }
          ]
        }
      ],
      scopes: [
        {
          scopeKey: "company:co-p0",
          name: "甲建工公司",
          companyEntityId: "co-p0",
          kind: "company",
          active: true
        }
      ],
      companies: [{ id: "co-p0", name: "甲建工公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "陈出纳",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_accountant"],
      actorUserId: "u-acc"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-p0") ?? [];
    const byId = new Map(entries.map(row => [row.id, row]));

    // Both "included" and "included_in_opening" must be folded without affecting running balance
    expect(byId.get("pay:exec-opening-short")).toMatchObject({
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "300.0000",
      balanceAfterYuan: null
    });
    expect(byId.get("pay:exec-opening-long")).toMatchObject({
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "200.0000",
      balanceAfterYuan: null
    });

    // Mixed payment deducts ONLY cash (600.00), NOT full 1000.00, and annotates offset in summary
    const mixed = byId.get("pay:exec-mixed-offset");
    expect(mixed).toMatchObject({
      affectsBalance: true,
      includedInOpening: false,
      direction: "outflow",
      changeYuan: "-600.0000",
      originalAmountYuan: "1000.0000",
      balanceAfterYuan: "4400.0000"
    });
    expect(mixed?.summary).toContain("实打现金 ¥600.00");
    expect(mixed?.summary).toContain("抵扣对外出借 ¥400.00");

    // Verify Excel workbook export subtotals reflect exact cash outflow (600.00) and exclude included payments
    const { buildFundAccountLedgerWorkbookBuffer } = await import("./fund-account-ledger-excel");
    const built = await buildFundAccountLedgerWorkbookBuffer({ entries });
    expect(built.summary.businessCount).toBe(1);
    expect(built.summary.outflowYuan).toBe("600.0000");
    expect(built.summary.netYuan).toBe("-600.0000");
  });

  it("P0-4: 资金明细账与导出正确呈现待补合同暂付款实付、退款回补及已含期初折叠记录", async () => {
    const tx = makeFakeTx({
      temporaryContractAdvanceExecution: [
        {
          id: "tca-exec-post",
          temporaryAdvanceId: "tca-1",
          amountCents: 80000n,
          paidAt: new Date("2026-12-11T00:00:00.000Z"),
          accountId: "acc-co-tca",
          fundRegistrationId: "reg-tca-pay",
          openingTreatment: "not_included",
          note: "机械进场暂付",
          executedByUserId: "u-cashier",
          createdAt: new Date("2026-12-11T03:00:00.000Z")
        },
        {
          id: "tca-exec-opening",
          temporaryAdvanceId: "tca-1",
          amountCents: 30000n,
          paidAt: new Date("2026-12-09T00:00:00.000Z"),
          accountId: "acc-co-tca",
          fundRegistrationId: null,
          openingTreatment: "included_in_opening",
          note: "历史已含期初暂付",
          executedByUserId: "u-cashier",
          createdAt: new Date("2026-12-09T03:00:00.000Z")
        }
      ],
      temporaryContractAdvanceRefund: [
        {
          id: "tca-ref-1",
          temporaryAdvanceId: "tca-1",
          amountCents: 20000n,
          receivedAt: new Date("2026-12-12T00:00:00.000Z"),
          accountId: "acc-co-tca",
          fundRegistrationId: "reg-tca-ref",
          reason: "余款退回",
          recordedByUserId: "u-cashier",
          createdAt: new Date("2026-12-12T03:00:00.000Z")
        }
      ],
      temporaryContractAdvance: [
        {
          id: "tca-1",
          code: "ZF-20261210-001",
          projectId: "proj-1",
          payeeNameSnapshot: "顺达机械租赁部",
          reason: "急用挖机暂付"
        }
      ],
      project: [{ id: "proj-1", name: "示范项目" }]
    });

    const baseReg = {
      accountId: "acc-co-tca",
      approvalInstanceId: null,
      coveredExecutionIds: [],
      transferId: null,
      asOfDate: "2026-12-10",
      evidenceReference: "ref",
      reconciliationNote: "note",
      reason: "reason",
      payloadFingerprint: "fp",
      createdByUserId: "u-cashier",
      confirmedByUserId: "u-cashier",
      reviewNote: null,
      closedByUserId: null,
      closedAt: null,
      closeReason: null,
      sources: []
    };

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-co-tca",
          scopeKey: "company:co-tca",
          kind: "company",
          companyEntityId: "co-tca",
          registrations: [
            {
              ...baseReg,
              id: "reg-open",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              balanceYuan: dec("1000.0000"),
              idempotencyKey: "tca-1",
              confirmedAt: new Date("2026-12-10T01:00:00.000Z"),
              createdAt: new Date("2026-12-10T01:00:00.000Z")
            },
            {
              ...baseReg,
              id: "reg-tca-pay",
              version: 2,
              kind: "temporary_contract_advance_payment",
              status: "confirmed",
              previousRegistrationId: "reg-open",
              balanceYuan: dec("200.0000"),
              idempotencyKey: "tca-2",
              confirmedAt: new Date("2026-12-11T03:00:00.000Z"),
              createdAt: new Date("2026-12-11T03:00:00.000Z")
            },
            {
              ...baseReg,
              id: "reg-tca-ref",
              version: 3,
              kind: "temporary_contract_advance_refund",
              status: "confirmed",
              previousRegistrationId: "reg-tca-pay",
              balanceYuan: dec("400.0000"),
              idempotencyKey: "tca-3",
              confirmedAt: new Date("2026-12-12T03:00:00.000Z"),
              createdAt: new Date("2026-12-12T03:00:00.000Z")
            }
          ]
        }
      ],
      scopes: [
        { scopeKey: "company:co-tca", name: "甲建工公司", companyEntityId: "co-tca", kind: "company", active: true }
      ],
      companies: [{ id: "co-tca", name: "甲建工公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "陈出纳",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_accountant"],
      actorUserId: "u-acc"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-tca") ?? [];
    const byId = new Map(entries.map((row) => [row.id, row]));

    expect(byId.get("reg:reg-tca-pay")).toMatchObject({
      businessKind: "temporary_contract_advance_payment",
      direction: "outflow",
      changeYuan: "-800.0000",
      balanceAfterYuan: "200.0000",
      payeeName: "顺达机械租赁部",
      businessCode: "ZF-20261210-001",
      detailPath: "/待补合同暂付款/tca-1"
    });
    expect(byId.get("reg:reg-tca-ref")).toMatchObject({
      businessKind: "temporary_contract_advance_refund",
      direction: "inflow",
      changeYuan: "+200.0000",
      balanceAfterYuan: "400.0000",
      payerName: "顺达机械租赁部",
      businessCode: "ZF-20261210-001",
      detailPath: "/待补合同暂付款/tca-1"
    });
    expect(byId.get("temp-advance-opening:tca-exec-opening")).toMatchObject({
      businessKind: "temporary_contract_advance_payment",
      affectsBalance: false,
      includedInOpening: true,
      changeYuan: null,
      originalAmountYuan: "300.0000",
      balanceAfterYuan: null
    });

    const { buildFundAccountLedgerWorkbookBuffer } = await import("./fund-account-ledger-excel");
    const built = await buildFundAccountLedgerWorkbookBuffer({ entries });
    expect(built.summary.inflowYuan).toBe("200.0000");
    expect(built.summary.outflowYuan).toBe("800.0000");
    expect(built.summary.netYuan).toBe("-600.0000");
  });

  it("还原统筹资金入账（company_pool_receipt）及冲销与多项目混池现金回流明细并正确汇总 Excel", async () => {
    const tx = makeFakeTx({
      companyPoolReceipt: [
        {
          id: "cpr-1",
          code: "TCRZ-20261215-001",
          status: "confirmed",
          accountId: "acc-co-pool",
          scopeKey: "company:co-pool",
          accountKind: "company",
          accountNameSnapshot: "甲建工公司",
          openingTreatment: "post_opening_add",
          receiptCategory: "legacy_project_collection",
          sourceLabel: "2020年老高速项目尾款",
          payerName: "老甲方单位",
          amountCents: 50_000_000n,
          receivedOn: "2026-12-15",
          evidenceReference: "回单20261215",
          note: "不计入新项目利润",
          registrationId: "reg-pool-in",
          reversalRegistrationId: "reg-pool-rev",
          reversalReason: "测试冲销",
          reversedAt: new Date("2026-12-16T05:00:00.000Z"),
          reversedByUserId: "u-fd",
          createdByUserId: "u-fd",
          confirmedByUserId: "u-fd",
          confirmedAt: new Date("2026-12-15T05:00:00.000Z"),
          createdAt: new Date("2026-12-15T05:00:00.000Z")
        }
      ],
      projectCashReturnRegistration: [
        {
          id: "cr-pool-1",
          code: "XJHL-20261215-002",
          accountId: "acc-cash-pool",
          status: "confirmed",
          attributionScope: "company_pool",
          projectId: null,
          sourceKind: "other",
          counterpartyName: "多项目混池班组",
          grossReturnedAmountCents: 10_000_000n,
          handlingFeeAmountCents: 200_000n,
          netCashReceivedCents: 9_800_000n,
          receivedOn: "2026-12-15",
          openingTreatment: "post_opening_add",
          reduceOriginalCost: false,
          evidenceReference: "混池回流单",
          note: null,
          registrationId: "reg-cr-pool",
          reversalRegistrationId: null,
          createdByUserId: "u-keeper",
          confirmedByUserId: "u-keeper",
          confirmedAt: new Date("2026-12-15T06:00:00.000Z"),
          createdAt: new Date("2026-12-15T06:00:00.000Z"),
          project: null
        }
      ]
    });

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-co-pool",
          scopeKey: "company:co-pool",
          kind: "company",
          companyEntityId: "co-pool",
          registrations: [
            {
              id: "reg-pool-0",
              accountId: "acc-co-pool",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              approvalInstanceId: null,
              balanceYuan: dec("100000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-10",
              evidenceReference: "期初",
              reconciliationNote: "期初",
              reason: "期初",
              idempotencyKey: "k-0",
              payloadFingerprint: "fp-0",
              createdByUserId: "u-fd",
              confirmedByUserId: "u-fd",
              confirmedAt: new Date("2026-12-10T05:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-10T05:00:00.000Z"),
              sources: []
            },
            {
              id: "reg-pool-in",
              accountId: "acc-co-pool",
              version: 2,
              kind: "company_pool_receipt",
              status: "confirmed",
              previousRegistrationId: "reg-pool-0",
              approvalInstanceId: null,
              balanceYuan: dec("600000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-10",
              evidenceReference: "回单20261215",
              reconciliationNote: "统筹资金入账",
              reason: "统筹资金入账",
              idempotencyKey: "k-1",
              payloadFingerprint: "fp-1",
              createdByUserId: "u-fd",
              confirmedByUserId: "u-fd",
              confirmedAt: new Date("2026-12-15T05:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-15T05:00:00.000Z"),
              sources: []
            },
            {
              id: "reg-pool-rev",
              accountId: "acc-co-pool",
              version: 3,
              kind: "company_pool_receipt_reversal",
              status: "confirmed",
              previousRegistrationId: "reg-pool-in",
              approvalInstanceId: null,
              balanceYuan: dec("100000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-10",
              evidenceReference: "回单20261215",
              reconciliationNote: "冲销",
              reason: "冲销",
              idempotencyKey: "k-2",
              payloadFingerprint: "fp-2",
              createdByUserId: "u-fd",
              confirmedByUserId: "u-fd",
              confirmedAt: new Date("2026-12-16T05:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-16T05:00:00.000Z"),
              sources: []
            }
          ]
        },
        {
          id: "acc-cash-pool",
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          registrations: [
            {
              id: "reg-cr-0",
              accountId: "acc-cash-pool",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              approvalInstanceId: null,
              balanceYuan: dec("10000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-10",
              evidenceReference: "期初",
              reconciliationNote: "期初",
              reason: "期初",
              idempotencyKey: "kc-0",
              payloadFingerprint: "fpc-0",
              createdByUserId: "u-keeper",
              confirmedByUserId: "u-keeper",
              confirmedAt: new Date("2026-12-10T05:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-10T05:00:00.000Z"),
              sources: []
            },
            {
              id: "reg-cr-pool",
              accountId: "acc-cash-pool",
              version: 2,
              kind: "cash_return_receipt",
              status: "confirmed",
              previousRegistrationId: "reg-cr-0",
              approvalInstanceId: null,
              balanceYuan: dec("108000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-10",
              evidenceReference: "混池回流单",
              reconciliationNote: "混池现金回流",
              reason: "混池现金回流",
              idempotencyKey: "kc-1",
              payloadFingerprint: "fpc-1",
              createdByUserId: "u-keeper",
              confirmedByUserId: "u-keeper",
              confirmedAt: new Date("2026-12-15T06:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-15T06:00:00.000Z"),
              sources: []
            }
          ]
        }
      ],
      scopes: [
        { scopeKey: "company:co-pool", name: "甲建工公司", companyEntityId: "co-pool", kind: "company", active: true },
        { scopeKey: "public_cash", name: "公共现金", companyEntityId: null, kind: "public_cash", active: true }
      ],
      companies: [{ id: "co-pool", name: "甲建工公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "财务主管",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_director"],
      actorUserId: "u-fd"
    });

    const coEntries = result.ledgerEntriesByScope.get("company:co-pool") ?? [];
    const byCoId = new Map(coEntries.map(row => [row.id, row]));
    expect(byCoId.get("reg:reg-pool-in")).toMatchObject({
      businessKind: "company_pool_receipt",
      direction: "inflow",
      changeYuan: "+500000.0000",
      payerName: "老甲方单位",
      businessCode: "TCRZ-20261215-001",
      detailPath: "/资金账户/统筹资金入账/cpr-1"
    });
    expect(byCoId.get("reg:reg-pool-rev")).toMatchObject({
      businessKind: "company_pool_receipt_reversal",
      direction: "outflow",
      changeYuan: "-500000.0000",
      businessCode: "TCRZ-20261215-001"
    });

    const cashEntries = result.ledgerEntriesByScope.get("public_cash") ?? [];
    const crEntry = cashEntries.find(row => row.id === "reg:reg-cr-pool");
    expect(crEntry).toMatchObject({
      businessKind: "cash_return_receipt",
      direction: "inflow",
      changeYuan: "+98000.0000",
      projectName: "多项目混池（公司统筹）"
    });

    const { buildFundAccountLedgerWorkbookBuffer } = await import("./fund-account-ledger-excel");
    const built = await buildFundAccountLedgerWorkbookBuffer({ entries: [...coEntries, ...cashEntries] });
    expect(built.summary.inflowYuan).toBe("598000.0000");
    expect(built.summary.outflowYuan).toBe("500000.0000");
  });

  it("buildUpwardRemittanceReferenceSummary 与资金明细账在无结算/无发票场景下展示干净，无 null/undefined 或多余分隔符残留", async () => {
    const contract = { contractReference: "HT-UP-001", contractName: "主体施工对上合同" };
    const settlement = { periodLabel: "2026年12月累计结算" };
    const invoice = { invoiceCode: "031001", invoiceNumber: "88990011", externalIdentifier: null };

    expect(buildUpwardRemittanceReferenceSummary(contract, undefined, undefined)).toBe(
      "合同 HT-UP-001（主体施工对上合同）"
    );
    expect(buildUpwardRemittanceReferenceSummary(contract, settlement, undefined)).toBe(
      "合同 HT-UP-001（主体施工对上合同） · 结算 2026年12月累计结算"
    );
    expect(buildUpwardRemittanceReferenceSummary(contract, undefined, invoice)).toBe(
      "合同 HT-UP-001（主体施工对上合同） · 发票 88990011"
    );
    expect(buildUpwardRemittanceReferenceSummary(contract, settlement, invoice)).toBe(
      "合同 HT-UP-001（主体施工对上合同） · 结算 2026年12月累计结算 · 发票 88990011"
    );
    expect(buildUpwardRemittanceReferenceSummary(undefined, undefined, undefined)).toBe("");

    const tx = makeFakeTx({
      projectUpstreamFundFact: [
        {
          id: "upward-prepay-1",
          projectId: "proj-up-pre",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-12-16T02:00:00.000Z"),
          amountCents: 12000000n,
          counterpartyName: "甲建工公司",
          companyEntityId: "co-pre-1",
          affiliateCompanyContractId: "aff-con-pre-1",
          affiliateSettlementFactId: null,
          invoiceRecordId: null,
          affiliateNameSnapshot: "华建施工有限公司",
          description: "无结算无发票预付款入账",
          evidenceReference: "网银回单-PRE-001",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-pre",
          fundRegistrationId: "reg-up-pre",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "u-cashier",
          confirmedByUserId: "u-cashier",
          confirmedAt: new Date("2026-12-16T02:10:00.000Z"),
          createdAt: new Date("2026-12-16T02:05:00.000Z")
        }
      ],
      projectAffiliateCompanyContract: [
        {
          id: "aff-con-pre-1",
          contractReference: "HT-UP-001",
          contractName: "主体施工对上合同"
        }
      ],
      project: [{ id: "proj-up-pre", name: "预付款示范项目" }],
      user: [{ id: "u-cashier", name: "张出纳" }]
    });

    const result = await buildFundAccountHistoryDetails({
      tx,
      persisted: [
        {
          id: "acc-co-pre",
          scopeKey: "company:co-pre-1",
          kind: "company",
          companyEntityId: "co-pre-1",
          registrations: [
            {
              id: "reg-pre-0",
              accountId: "acc-co-pre",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              approvalInstanceId: null,
              balanceYuan: dec("100000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-01",
              evidenceReference: "期初",
              reconciliationNote: "期初",
              reason: "期初",
              idempotencyKey: "k-pre-0",
              payloadFingerprint: "fp-pre-0",
              createdByUserId: "u-cashier",
              confirmedByUserId: "u-cashier",
              confirmedAt: new Date("2026-12-01T00:00:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-01T00:00:00.000Z"),
              sources: []
            },
            {
              id: "reg-up-pre",
              accountId: "acc-co-pre",
              version: 2,
              kind: "upward_remittance_receipt",
              status: "confirmed",
              previousRegistrationId: "reg-pre-0",
              approvalInstanceId: null,
              balanceYuan: dec("220000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-01",
              evidenceReference: "网银回单-PRE-001",
              reconciliationNote: "对上收款",
              reason: "无结算无发票预付款入账",
              idempotencyKey: "k-pre-1",
              payloadFingerprint: "fp-pre-1",
              createdByUserId: "u-cashier",
              confirmedByUserId: "u-cashier",
              confirmedAt: new Date("2026-12-16T02:10:00.000Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-16T02:05:00.000Z"),
              sources: []
            }
          ]
        }
      ],
      scopes: [
        { scopeKey: "company:co-pre-1", name: "甲建工公司", companyEntityId: "co-pre-1", kind: "company", active: true }
      ],
      companies: [{ id: "co-pre-1", name: "甲建工公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "张出纳",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_staff"],
      actorUserId: "u-cashier"
    });

    const entry = (result.ledgerEntriesByScope.get("company:co-pre-1") ?? []).find(
      row => row.id === "reg:reg-up-pre"
    );
    expect(entry).toBeDefined();
    expect(entry?.summary).toBe("对上合同工程款到账 · 合同 HT-UP-001（主体施工对上合同）");
    expect(entry?.summary).not.toContain("null");
    expect(entry?.summary).not.toContain("undefined");
    expect(entry?.summary).not.toContain("结算");
    expect(entry?.summary).not.toContain("发票");
  });
});
