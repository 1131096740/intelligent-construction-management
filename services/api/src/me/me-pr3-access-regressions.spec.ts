jest.mock("../contract-ledger/contract-handling-workitems", () => ({ contractHandlingWorkItems: jest.fn(async () => []) }));

import { MeService } from "./me.service";

function makeBasePrisma(overrides: Record<string, unknown> = {}) {
  const prisma: Record<string, unknown> = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "u-1", name: "测试员", isActive: true }),
      findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "测试员" }])
    },
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
    position: { findMany: jest.fn().mockResolvedValue([]) },
    project: { findMany: jest.fn().mockResolvedValue([]) },
    contract: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    contractVersion: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    settlement: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    contractSealTask: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    paymentPlan: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    expenseClaim: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
    approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
    approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
    ...overrides
  };
  prisma.$transaction = async (run: (tx: unknown) => Promise<unknown>) => run(prisma);
  return prisma;
}

describe("PR 3 Phase 3b: MeService actual_purchase_batch_correction, handledApprovalWorkItems & startedByMe", () => {
  const now = new Date("2026-12-28T08:00:00Z");

  it("exposes actual_purchase_batch_correction todos (project & company-level) to finance_director and excludes super_admin", async () => {
    const instances = [
      {
        id: "inst-apbc-proj",
        businessType: "actual_purchase_batch_correction",
        businessId: "apbc-proj",
        flowType: "actual_purchase_batch_correction.confirm",
        status: "in_progress",
        currentNodeIndex: 0,
        applicantUserId: "u-staff",
        createdAt: now,
        updatedAt: now,
        frozenNodes: [{ name: "财务主管确认实际采购更正", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }]
      },
      {
        id: "inst-apbc-company",
        businessType: "actual_purchase_batch_correction",
        businessId: "apbc-company",
        flowType: "actual_purchase_batch_correction.confirm",
        status: "in_progress",
        currentNodeIndex: 0,
        applicantUserId: "u-staff",
        createdAt: now,
        updatedAt: now,
        frozenNodes: [{ name: "财务主管确认实际采购更正", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }]
      }
    ];
    const makeTxForRole = (roleKey: string) =>
      makeBasePrisma({
        userPosition: {
          findMany: jest.fn().mockImplementation(({ where }: { where: { projectId?: unknown } }) =>
            where.projectId === null ? [{ positionId: `pos-${roleKey}`, projectId: null }] : []
          )
        },
        position: { findMany: jest.fn().mockResolvedValue([{ id: `pos-${roleKey}`, key: roleKey }]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "一号项目", isActive: true }]) },
        approvalInstance: {
          findMany: jest.fn().mockImplementation(({ where }: { where?: { applicantUserId?: string } }) =>
            where?.applicantUserId ? [] : instances
          )
        },
        actualPurchaseBatchCorrection: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "apbc-proj",
              batchId: "b-1",
              correctedTotalAmountCents: 150_00n,
              reason: "项目材料单价更正",
              createdAt: now,
              batch: { id: "b-1", projectId: "p-1", supplierName: "甲建材", status: "recorded" }
            },
            {
              id: "apbc-company",
              batchId: "b-2",
              correctedTotalAmountCents: 88_00n,
              reason: "公司日常办公采购更正",
              createdAt: now,
              batch: { id: "b-2", projectId: null, supplierName: "乙商贸", status: "recorded" }
            }
          ])
        }
      });

    const fdService = new MeService(makeTxForRole("finance_director") as never, {} as never);
    const fdItems = await fdService.getWorkItems("u-fd", { fresh: true });
    expect(fdItems.approvalCenter.pendingApproval.map((item) => item.id).sort()).toEqual([
      "approval:inst-apbc-company",
      "approval:inst-apbc-proj"
    ]);
    const fdSummary = await fdService.getWorkbenchSummary("u-fd");
    const approvalCard = fdSummary.cards.find((card) => card.id === "approval_todo");
    expect(approvalCard?.count).toBe(2);
    expect(approvalCard?.description).toContain("实际采购更正 2");

    // super_admin MUST NOT receive actual_purchase_batch_correction approval todos
    const saService = new MeService(makeTxForRole("super_admin") as never, {} as never);
    const saItems = await saService.getWorkItems("u-sa", { fresh: true });
    expect(saItems.approvalCenter.pendingApproval).toEqual([]);
  });

  it("includes the 4 previously omitted approval types and company-level projectId=null records in handledApprovalWorkItems", async () => {
    const handledLogs = [
      { id: "log-ct", approvalInstanceId: "inst-ct", action: "approve", createdAt: new Date("2026-12-28T07:00:00Z") },
      { id: "log-fbr", approvalInstanceId: "inst-fbr", action: "approve", createdAt: new Date("2026-12-28T06:50:00Z") },
      { id: "log-rpr", approvalInstanceId: "inst-rpr", action: "approve", createdAt: new Date("2026-12-28T06:40:00Z") },
      { id: "log-apbc", approvalInstanceId: "inst-apbc", action: "approve", createdAt: new Date("2026-12-28T06:30:00Z") },
      { id: "log-gp", approvalInstanceId: "inst-gp", action: "approve", createdAt: new Date("2026-12-28T06:20:00Z") },
      { id: "log-ol", approvalInstanceId: "inst-ol", action: "approve", createdAt: new Date("2026-12-28T06:10:00Z") },
      { id: "log-olwo", approvalInstanceId: "inst-olwo", action: "approve", createdAt: new Date("2026-12-28T06:00:00Z") },
      { id: "log-hidden-proj", approvalInstanceId: "inst-hidden-proj", action: "approve", createdAt: new Date("2026-12-28T05:50:00Z") }
    ];
    const handledInstances = [
      { id: "inst-ct", businessType: "company_transfer", businessId: "ct-1", flowType: "company_transfer.approve", status: "approved", currentNodeIndex: 1, frozenNodes: [], applicantUserId: "u-init", createdAt: now, updatedAt: now },
      { id: "inst-fbr", businessType: "fund_account_balance_registration", businessId: "fbr-1", flowType: "fund_account.balance.review", status: "approved", currentNodeIndex: 1, frozenNodes: [], applicantUserId: "u-init", createdAt: now, updatedAt: now },
      { id: "inst-rpr", businessType: "registered_principal_return", businessId: "rpr-1", flowType: "registered_principal_return.approve", status: "approved", currentNodeIndex: 1, frozenNodes: [], applicantUserId: "u-init", createdAt: now, updatedAt: now },
      { id: "inst-apbc", businessType: "actual_purchase_batch_correction", businessId: "apbc-1", flowType: "actual_purchase_batch_correction.confirm", status: "approved", currentNodeIndex: 1, frozenNodes: [], applicantUserId: "u-init", createdAt: now, updatedAt: now },
      { id: "inst-gp", businessType: "general_procurement", businessId: "gp-1", flowType: "general_procurement.approve", status: "approved", currentNodeIndex: 1, frozenNodes: [], applicantUserId: "u-init", createdAt: now, updatedAt: now },
      { id: "inst-ol", businessType: "outbound_loan", businessId: "ol-1", flowType: "outbound_loan.approve", status: "approved", currentNodeIndex: 1, frozenNodes: [], applicantUserId: "u-init", createdAt: now, updatedAt: now },
      { id: "inst-olwo", businessType: "outbound_loan_write_off", businessId: "olwo-1", flowType: "outbound_loan_write_off.approve", status: "approved", currentNodeIndex: 1, frozenNodes: [], applicantUserId: "u-init", createdAt: now, updatedAt: now },
      { id: "inst-hidden-proj", businessType: "outbound_loan", businessId: "ol-hidden", flowType: "outbound_loan.approve", status: "approved", currentNodeIndex: 1, frozenNodes: [], applicantUserId: "u-init", createdAt: now, updatedAt: now }
    ];
    const prisma = makeBasePrisma({
      approvalActionLog: { findMany: jest.fn().mockResolvedValue(handledLogs) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue(handledInstances) },
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ct-1", code: "HZ-001", reason: "公司间调拨", amountCents: 100_00n, frozenParties: null, sourceProjectId: null, destinationProjectId: null, protocolVersion: 2, requiresParallelRepaymentApproval: false, createdAt: now }
        ])
      },
      fundAccountBalanceRegistration: {
        findMany: jest.fn().mockResolvedValue([
          { id: "fbr-1", balanceYuan: "5000.0000", reason: "盘点核对", createdAt: now, account: { kind: "public_cash", company: null } }
        ])
      },
      registeredPrincipalReturnApplication: {
        findMany: jest.fn().mockResolvedValue([
          { id: "rpr-1", projectId: null, contributorName: "张三", requestedYuan: "2000.0000", reason: "归还垫资", createdAt: now }
        ])
      },
      actualPurchaseBatchCorrection: {
        findMany: jest.fn().mockResolvedValue([
          { id: "apbc-1", batchId: "b-1", correctedTotalAmountCents: 300_00n, reason: "金额更正", createdAt: now, batch: { id: "b-1", projectId: null, supplierName: "丙供应", status: "recorded" } }
        ])
      },
      generalProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "gp-1", projectId: null, code: "ZHCG-001", category: "office", reason: "公司日常办公用品", requestedAmountCents: 500_00n, estimatedAmount: null, requestProtocolVersion: 2, companyNameSnapshot: "建工总公司", applicantNameSnapshot: "小李", createdAt: now }
        ])
      },
      outboundLoan: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ol-1", code: "CJ-001", projectId: null, projectNameSnapshot: null, borrowerNameSnapshot: "外部借款方", accountNameSnapshot: "建工总公司", fundingChannel: "company", preferredFundingChannel: "company", externalChannelLabel: null, amountYuan: "10000.0000", reason: "公司临时出借" },
          { id: "ol-hidden", code: "CJ-002", projectId: "p-invisible", projectNameSnapshot: "不可见项目", borrowerNameSnapshot: "外部借款方B", accountNameSnapshot: "建工总公司", fundingChannel: "company", preferredFundingChannel: "company", externalChannelLabel: null, amountYuan: "10000.0000", reason: "外项目出借" }
        ])
      },
      outboundLoanWriteOff: {
        findMany: jest.fn().mockResolvedValue([
          { id: "olwo-1", code: "HX-001", projectId: null, projectNameSnapshot: null, borrowerNameSnapshot: "坏账方", fundingChannel: "public_cash", sourceCompanyEntity: null, amountYuan: "500.0000", reason: "公司坏账核销" }
        ])
      }
    });

    const service = new MeService(prisma as never, {} as never) as unknown as {
      handledApprovalWorkItems(scopes: Array<{ projectId: string; roleKeys: string[] }>, userId: string): Promise<Array<{ businessType?: string; businessId?: string }>>;
    };
    const handled = await service.handledApprovalWorkItems([{ projectId: "p-visible", roleKeys: ["finance_director"] }], "u-fd");
    expect(handled.map((row) => `${row.businessType}:${row.businessId}`)).toEqual([
      "company_transfer:ct-1",
      "fund_account_balance_registration:fbr-1",
      "registered_principal_return:rpr-1",
      "actual_purchase_batch_correction:apbc-1",
      "general_procurement:gp-1",
      "outbound_loan:ol-1",
      "outbound_loan_write_off:olwo-1"
    ]);
    // Invisible project item must remain filtered out
    expect(handled.some((row) => row.businessId === "ol-hidden")).toBe(false);
  });

  it("populates missing active independent reviews/archives in startedByMe and computes accurate canWithdraw past 30 rows", async () => {
    // 35 formal started items (32 withdrawable at node 0, 1 already progressed to node 1, 1 with approve log, 1 settlement unsupported)
    const bulkInstances = Array.from({ length: 35 }, (_, idx) => {
      const n = idx + 1;
      if (n === 33) {
        return {
          id: "inst-progressed",
          businessType: "payment_request",
          businessId: "pay-33",
          flowType: "payment.approve",
          status: "in_progress",
          currentNodeIndex: 1,
          applicantUserId: "u-initiator",
          createdAt: now,
          updatedAt: now,
          frozenNodes: [
            { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: ["project_manager"] },
            { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] }
          ]
        };
      }
      if (n === 34) {
        return {
          id: "inst-logged-approve",
          businessType: "payment_request",
          businessId: "pay-34",
          flowType: "payment.approve",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "u-initiator",
          createdAt: now,
          updatedAt: now,
          frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }]
        };
      }
      if (n === 35) {
        return {
          id: "inst-settlement",
          businessType: "settlement",
          businessId: "set-35",
          flowType: "settlement.approve",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "u-initiator",
          createdAt: now,
          updatedAt: now,
          frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }]
        };
      }
      return {
        id: `inst-pay-${n}`,
        businessType: "payment_request",
        businessId: `pay-${n}`,
        flowType: "payment.approve",
        status: "in_progress",
        currentNodeIndex: 0,
        applicantUserId: "u-initiator",
        createdAt: now,
        updatedAt: now,
        frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }]
      };
    });
    const payments = bulkInstances
      .filter((i) => i.businessType === "payment_request")
      .map((i) => ({
        id: i.businessId,
        projectId: "p-1",
        contractId: "c-1",
        contractVersionId: "cv-eff",
        settlementId: null,
        affiliateContractFactId: null,
        sourceType: "settlement",
        paymentSubjectType: "company",
        code: `FK-${i.businessId}`,
        status: i.businessId === "pay-31" ? "approved_pending_payment" : "approval_pending",
        paymentMatter: "工程款",
        amountCalculationExplanation: null,
        requestedAmountCents: 100_00n
      }));

    const prisma = makeBasePrisma({
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-initiator", name: "发起人甲", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-initiator", name: "发起人甲" }])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { projectId?: unknown } }) =>
          where.projectId === null ? [{ positionId: "pos-cs", projectId: null }] : []
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cs", key: "contract_staff" }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "一号项目", isActive: true }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-1", projectId: "p-1", code: "HT-001", temporaryCode: null, name: "主体施工合同", counterparty: "乙公司", companyEntityName: "甲公司", ownerUserId: "u-initiator", voidedAt: null }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-seal-1", contractId: "c-1", status: "approved_pending_seal", amountCents: 500_00n, signingSubjectType: "inside", companyEntityNameSnapshot: "甲公司", affiliateNameSnapshot: null, updatedAt: now },
          { id: "cv-arch-1", contractId: "c-1", status: "pending_archive_confirm", amountCents: 500_00n, signingSubjectType: "inside", companyEntityNameSnapshot: "甲公司", affiliateNameSnapshot: null, updatedAt: now },
          { id: "cv-seal-pending-no-file", contractId: "c-1", status: "seal_approved_pending_archive", amountCents: 500_00n, signingSubjectType: "inside", companyEntityNameSnapshot: "甲公司", affiliateNameSnapshot: null, updatedAt: now }
        ])
      },
      settlement: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { id?: { in?: string[] } } }) => {
          if (where?.id?.in) {
            return [{ id: "set-35", projectId: "p-1", contractId: "c-1", contractVersionId: "cv-eff", code: "JS-35", periodLabel: "2026-12", amountCents: 200_00n }];
          }
          return [
            { id: "set-arch-1", projectId: "p-1", contractId: "c-1", code: "JS-ARCH-1", periodLabel: "2026-12", status: "pending_archive_confirm", amountCents: 300_00n, preparedByUserId: "u-initiator", updatedAt: now },
            { id: "set-arch-upload", projectId: "p-1", contractId: "c-1", code: "JS-ARCH-2", periodLabel: "2026-12", status: "approved_pending_archive", amountCents: 300_00n, preparedByUserId: "u-initiator", updatedAt: now }
          ];
        })
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "sp-open", status: "approved_in_progress" },
          { id: "sp-closed", status: "closed" }
        ])
      },
      spotProcurementReceipt: {
        findMany: jest.fn().mockResolvedValue([
          { id: "rec-open", projectId: "p-1", procurementId: "sp-open", status: "submitted", note: "材料到货", handlerUserId: "u-initiator", submittedByUserId: "u-initiator", firstSubmittedAt: now, updatedAt: now },
          { id: "rec-closed", projectId: "p-1", procurementId: "sp-closed", status: "submitted", note: "已关闭采购", handlerUserId: "u-initiator", submittedByUserId: "u-initiator", firstSubmittedAt: now, updatedAt: now }
        ])
      },
      contractBusinessTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "cbt-1", versionNo: 2, status: "submitted", submittedByUserId: "u-initiator", updatedAt: now }])
      },
      standardClauseVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "sc-1", versionNo: 3, status: "submitted", submittedByUserId: "u-initiator", updatedAt: now }])
      },
      settlementTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "st-1", versionNo: 1, status: "submitted", submittedByUserId: "u-initiator", updatedAt: now }])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spp-bal", projectId: "p-1", procurementId: "sp-open", code: "ZCFK-1", status: "approval_pending", handlerUserId: "u-initiator", supplierBalanceAmountCents: 500_00n, settlementAmountCents: 500_00n, paymentNote: "货款", payeeNameSnapshot: "甲建材", createdAt: now }
        ])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue(payments), count: jest.fn().mockResolvedValue(0) },
      approvalInstance: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { applicantUserId?: string; id?: { in?: string[] } } }) => {
          if (where?.applicantUserId === "u-initiator") {
            return [
              ...bulkInstances,
              {
                id: "inst-spp-bal",
                businessType: "spot_procurement_payment",
                businessId: "spp-bal",
                flowType: "spot_procurement_payment.approve",
                status: "in_progress",
                currentNodeIndex: 0,
                applicantUserId: "u-initiator",
                createdAt: now,
                updatedAt: now,
                frozenNodes: [{ name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] }]
              }
            ];
          }
          if (where?.id?.in?.includes("inst-ct-started")) {
            return [{
              id: "inst-ct-started",
              businessType: "company_transfer",
              businessId: "ct-started-1",
              flowType: "company_transfer.approve",
              status: "in_progress",
              currentNodeIndex: 0,
              applicantUserId: "u-initiator",
              createdAt: now,
              updatedAt: now,
              frozenNodes: [{ name: "董事长审批", mode: "any", roleKeys: ["chairman"], approvedRoleKeys: [] }]
            }];
          }
          return [];
        })
      },
      approvalActionLog: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { action?: string } }) => {
          if (where?.action === "approve") {
            return [{ approvalInstanceId: "inst-logged-approve", action: "approve" }];
          }
          return [];
        })
      },
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ct-started-1",
            code: "HZ-S1",
            reason: "公司调拨",
            status: "submitted",
            amountCents: 100_00n,
            frozenParties: null,
            sourceProjectId: null,
            destinationProjectId: null,
            protocolVersion: 2,
            approvalInstanceId: "inst-ct-started",
            requiresParallelRepaymentApproval: false,
            createdAt: now
          }
        ])
      },
      projectCashReturnRegistration: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pcr-1", code: "HL-001", status: "pending_review", projectId: "p-1", counterpartyName: "业主甲", linkedCompanyNameSnapshot: "甲公司", netCashReceivedCents: 80_00n, createdByUserId: "u-initiator", createdAt: now, updatedAt: now }
        ])
      },
      contractEconomicReview: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cer-1", projectId: "p-1", status: "pending_review", reason: "履约范围核对", preparedByUserId: "u-initiator", createdAt: now }
        ])
      },
      registeredFundTransfer: {
        findMany: jest.fn().mockResolvedValue([
          { id: "rft-1", status: "pending_receipt", amountYuan: "1200.0000", evidenceReference: "ZK-001", createdByUserId: "u-initiator", createdAt: now, sourceAccount: { kind: "public_cash", company: null }, destinationAccount: { kind: "company", company: { name: "甲公司" } } }
        ])
      },
      companyTransferOriginalDebtCorrection: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ctodc-1", outgoingEventId: "ev-1", reason: "原债公司更正", status: "pending", requestedByUserId: "u-initiator", requestedAt: now }
        ])
      }
    });

    const service = new MeService(prisma as never, {} as never);
    const workItems = await service.getWorkItems("u-initiator", { fresh: true });
    const started = workItems.approvalCenter.startedByMe;

    // 32nd formal payment request (past page 1 = 30 rows!) MUST have canWithdraw=true and progressInstanceId
    const row32 = started.find((item) => item.id === "approval:inst-pay-32");
    expect(row32).toMatchObject({
      canWithdraw: true,
      progressInstanceId: "inst-pay-32",
      withdrawHint: expect.stringContaining("释放")
    });
    // P1-5: Non-withdrawable business status (approved_pending_payment) MUST have canWithdraw=false
    expect(started.find((item) => item.id === "approval:inst-pay-31")?.canWithdraw).toBe(false);
    // P1-5: spot_procurement_payment with supplierBalanceAmountCents > 0n gets supplier-balance-release withdrawHint
    expect(started.find((item) => item.id === "approval:inst-spp-bal")).toMatchObject({
      canWithdraw: true,
      withdrawHint: "撤回后本次零采付款占用的供应商余额预留将立即释放。"
    });
    // Progressed serial node (currentNodeIndex=1) -> canWithdraw=false
    expect(started.find((item) => item.id === "approval:inst-progressed")?.canWithdraw).toBe(false);
    // Approve log exists -> canWithdraw=false
    expect(started.find((item) => item.id === "approval:inst-logged-approve")?.canWithdraw).toBe(false);
    // Settlement (unsupported for unified withdraw) -> canWithdraw=false
    expect(started.find((item) => item.id === "approval:inst-settlement")?.canWithdraw).toBe(false);
    // Company transfer V2 started -> canWithdraw=true & progressInstanceId populated
    expect(started.find((item) => item.id === "company-transfer-started:ct-started-1")).toMatchObject({
      canWithdraw: true,
      progressInstanceId: "inst-ct-started",
      targetPath: "/公司互转台账?recordId=ct-started-1"
    });

    // P1-1 & P2-3: SpotProcurementReceipt uses status="submitted" and filters closed parent procurement
    expect(started).toContainEqual(
      expect.objectContaining({
        id: "started:receipt_review:rec-open",
        progressInstanceId: "independent:receipt_review:rec-open",
        canWithdraw: false
      })
    );
    expect(started.some((item) => item.id === "started:receipt_review:rec-closed")).toBe(false);

    // P1-3: Exact valid template routes (zero invalid /合同模板管理 or /费用与报销 routes)
    expect(started.find((item) => item.id === "started:contract_template:cbt-1")?.targetPath).toBe("/合同模板库");
    expect(started.find((item) => item.id === "started:standard_clause:sc-1")?.targetPath).toBe("/合同模板库/标准条款");
    expect(started.find((item) => item.id === "started:settlement_template:st-1")?.targetPath).toBe("/结算模板工作台");

    // P1-4: NEVER synthesize 404-causing independent:* progressInstanceId for pre-upload archive stages
    const noFileSealArchive = started.find((item) => item.id === "started:contract-archive:cv-seal-pending-no-file");
    expect(noFileSealArchive).toBeDefined();
    expect(noFileSealArchive?.progressInstanceId).toBeUndefined();
    const uploadSettlementArchive = started.find((item) => item.id === "started:settlement-archive:set-arch-upload");
    expect(uploadSettlementArchive).toBeDefined();
    expect(uploadSettlementArchive?.progressInstanceId).toBeUndefined();

    // Newly included active independent reviews & archives in startedByMe (all with canWithdraw=false & independent progressInstanceId)
    for (const expected of [
      { id: "started:project_cash_return:pcr-1", progressInstanceId: "independent:project_cash_return:pcr-1" },
      { id: "started:contract_economic_review:cer-1", progressInstanceId: "independent:contract_economic_review:cer-1" },
      { id: "started:registered_fund_transfer:rft-1", progressInstanceId: "independent:registered_fund_transfer:rft-1" },
      { id: "started:contract-seal:cv-seal-1", progressInstanceId: "independent:contract_seal:cv-seal-1" },
      { id: "started:contract-archive:cv-arch-1", progressInstanceId: "independent:contract_archive:cv-arch-1" },
      { id: "started:settlement-archive:set-arch-1", progressInstanceId: "independent:settlement_archive:set-arch-1" },
      { id: "started:company_transfer_correction:ctodc-1", progressInstanceId: "independent:company_transfer_original_debt_correction:ctodc-1" }
    ]) {
      expect(started).toContainEqual(
        expect.objectContaining({
          id: expected.id,
          progressInstanceId: expected.progressInstanceId,
          canHandle: false,
          canWithdraw: false
        })
      );
    }
  });

  it("loads withdraw business snapshots with schema-valid selects for contract_version, spot_procurement_version, fund_execution_case (by caseKey/highest revision) and blocks external_contract_archive seal_approved_pending_archive progressId", async () => {
    const contractVersionFindMany = jest.fn().mockResolvedValue([
      { id: "cv-ok", status: "in_approval", contractId: "c-active" },
      { id: "cv-voided", status: "in_approval", contractId: "c-voided" }
    ]);
    const contractFindMany = jest.fn().mockResolvedValue([
      { id: "c-active", voidedAt: null },
      { id: "c-voided", voidedAt: now }
    ]);
    const spotVersionFindMany = jest.fn().mockResolvedValue([
      { id: "spv-ok", status: "approval_pending", procurementId: "sp-pending" },
      { id: "spv-closed", status: "approval_pending", procurementId: "sp-ended" }
    ]);
    const spotFindMany = jest.fn().mockResolvedValue([
      { id: "sp-pending", status: "approval_pending" },
      { id: "sp-ended", status: "abandoned" }
    ]);
    const fundCaseFindMany = jest.fn().mockResolvedValue([
      { caseKey: "case-key-1", revision: 1, status: "returned", approvalInstanceId: "inst-fec-old", submittedByUserId: "u-init" },
      { caseKey: "case-key-1", revision: 2, status: "submitted", approvalInstanceId: "inst-fec-1", submittedByUserId: "u-init" }
    ]);

    const prisma = makeBasePrisma({
      contractVersion: { findMany: contractVersionFindMany },
      contract: { findMany: contractFindMany },
      spotProcurementVersion: { findMany: spotVersionFindMany },
      spotProcurement: { findMany: spotFindMany },
      fundExecutionCase: { findMany: fundCaseFindMany },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          { id: "inst-cv-ok", businessType: "contract_version", businessId: "cv-ok", flowType: "contract.approve", status: "in_progress", currentNodeIndex: 0, applicantUserId: "u-init", frozenNodes: [] },
          { id: "inst-cv-voided", businessType: "contract_version", businessId: "cv-voided", flowType: "contract.approve", status: "in_progress", currentNodeIndex: 0, applicantUserId: "u-init", frozenNodes: [] },
          { id: "inst-spv-ok", businessType: "spot_procurement_version", businessId: "spv-ok", flowType: "spot_procurement.approve", status: "in_progress", currentNodeIndex: 0, applicantUserId: "u-init", frozenNodes: [] },
          { id: "inst-spv-closed", businessType: "spot_procurement_version", businessId: "spv-closed", flowType: "spot_procurement.approve", status: "in_progress", currentNodeIndex: 0, applicantUserId: "u-init", frozenNodes: [] },
          { id: "inst-fec-1", businessType: "fund_execution_case", businessId: "case-key-1", flowType: "fund_execution_case.approve", status: "in_progress", currentNodeIndex: 0, applicantUserId: "u-init", frozenNodes: [] }
        ])
      }
    });

    const service = new MeService(prisma as never, {} as never) as unknown as {
      attachStartedWithdrawFlags(started: Array<Record<string, unknown>>, userId: string): Promise<void>;
    };
    const startedItems: Array<Record<string, unknown>> = [
      { id: "approval:inst-cv-ok", businessType: "contract_version", businessId: "cv-ok", currentNode: "项目经理" },
      { id: "approval:inst-cv-voided", businessType: "contract_version", businessId: "cv-voided", currentNode: "项目经理" },
      { id: "approval:inst-spv-ok", businessType: "spot_procurement_version", businessId: "spv-ok", currentNode: "材料主管" },
      { id: "approval:inst-spv-closed", businessType: "spot_procurement_version", businessId: "spv-closed", currentNode: "材料主管" },
      { id: "approval:inst-fec-1", businessType: "fund_execution_case", businessId: "case-key-1", currentNode: "财务主管" },
      {
        id: "external-contract-archive-upload:ext-1",
        businessType: "external_contract_application",
        businessId: "ext-1",
        businessStatus: "seal_approved_pending_archive",
        currentNode: "待上传归档件"
      }
    ];

    await service.attachStartedWithdrawFlags(startedItems, "u-init");

    // Verify no invalid relation selects were passed on ContractVersion or SpotProcurementVersion
    expect(contractVersionFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["cv-ok", "cv-voided"] } },
      select: { id: true, status: true, contractId: true }
    });
    expect(spotVersionFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["spv-ok", "spv-closed"] } },
      select: { id: true, status: true, procurementId: true }
    });
    expect(fundCaseFindMany).toHaveBeenCalledWith({
      where: { caseKey: { in: ["case-key-1"] } },
      orderBy: { revision: "desc" },
      select: {
        caseKey: true,
        revision: true,
        status: true,
        approvalInstanceId: true,
        submittedByUserId: true
      }
    });

    expect(startedItems[0]?.canWithdraw).toBe(true);
    expect(startedItems[1]?.canWithdraw).toBe(false);
    expect(startedItems[2]?.canWithdraw).toBe(true);
    expect(startedItems[3]?.canWithdraw).toBe(false);
    expect(startedItems[4]?.canWithdraw).toBe(true);
    // P2-4: external_contract_archive in seal_approved_pending_archive MUST NOT synthesize 404 progressInstanceId
    expect(startedItems[5]?.canWithdraw).toBe(false);
    expect(startedItems[5]?.progressInstanceId).toBeUndefined();
  });
});
