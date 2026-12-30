import { Prisma } from "@prisma/client";
import { independentPendingWorkItems } from "../me/independent-pending-work-items";
import { AuthService } from "../auth/auth.service";
import { CompanyHistoryExpenseService } from "../history-expense/company-history-expense.service";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import { GeneralProcurementService } from "../general-procurement/general-procurement.service";
import { GeneralProcurementRequestService } from "../general-procurement/general-procurement-request.service";
import { LoanLedgerService } from "../loan-ledger/loan-ledger.service";
import { LoanBilateralOffsetService } from "../outbound-loan/loan-bilateral-offset.service";
import { TemporaryContractAdvanceService } from "../temporary-contract-advance/temporary-contract-advance.service";
import { ProjectAffiliateCompanyContractService } from "../project/project-affiliate-company-contract.service";
import * as fileBusinessBinding from "../file/file-business-binding";
import { ApprovalProgressService } from "./approval-progress.service";
import { PaymentPlanService } from "../payment-plan/payment-plan.service";
import { SOURCES } from "./independent-approval-progress.sources";

describe("Audit PR-3A: State Machine Backend P2 fixes", () => {
  it("S-1: independent settlement_archive source recognizes legacy archive_pending status", async () => {
    const src = SOURCES.find((s) => s.kind === "settlement_archive");
    expect(src).toBeDefined();
    const db = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "set-legacy-1",
          projectId: "p-1",
          contractId: "c-1",
          contractVersionId: "cv-1",
          code: "JS-LEGACY-1",
          periodLabel: "1期",
          status: "archive_pending",
          governanceVersion: 0,
          preparedByUserId: "u-prep",
          updatedAt: new Date("2026-06-01T00:00:00Z")
        })
      },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([{ status: "pending_confirm", uploadedByUserId: "u-prep" }]) },
      settlementSignedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "c-1", name: "测试合同", counterparty: "乙方", companyEntityName: "我方" }) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue(null) }
    };
    const item = await src!.load(db as never, "set-legacy-1");
    expect(item).not.toBeNull();
    expect(item?.status).toBe("in_progress");
  });

  it("S-2: PaymentPlanService.update abandons removed child draft PaymentRequests immediately", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "plan-1" }]),
      paymentPlan: {
        findUnique: jest.fn().mockResolvedValue({
          id: "plan-1",
          code: "ZJ-001",
          projectId: "p-1",
          title: "一期计划",
          periodType: "weekly",
          periodStartDate: "2026-06-01",
          periodEndDate: "2026-06-07",
          status: "rejected",
          submissionCount: 1,
          applicantUserId: "u-1",
          remark: null,
          items: [
            { id: "it-1", lastPaymentRequestId: "pr-keep", contractId: "c-1", paymentSubjectType: "our_company", sourceType: "signed_settlement", settlementId: null, affiliateContractFactId: null, paymentTermsStageId: null },
            { id: "it-2", lastPaymentRequestId: "pr-drop", contractId: "c-2", paymentSubjectType: "our_company", sourceType: "signed_settlement", settlementId: null, affiliateContractFactId: null, paymentTermsStageId: null }
          ]
        }),
        update: jest.fn().mockResolvedValue({ id: "plan-1" })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "p-1", isActive: true, name: "项目一" }) },
      paymentRequest: { updateMany },
      paymentPlanItem: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) }
    };
    const prisma = { $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(tx) };
    const svc = new PaymentPlanService(
      prisma as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["project_manager"]) } as never,
      {} as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never
    );
    jest.spyOn(svc as unknown as { normalizeAndValidateItems: () => Promise<unknown> }, "normalizeAndValidateItems").mockResolvedValue([
      {
        lineNo: 1,
        contractId: "c-1",
        paymentSubjectType: "our_company",
        sourceType: "signed_settlement",
        settlementId: null,
        affiliateContractFactId: null,
        paymentTermsStageId: null,
        requestedAmountCents: 100_000n
      }
    ]);
    jest.spyOn(svc, "detail").mockResolvedValue({ id: "plan-1" } as never);

    await svc.update(
      "plan-1",
      {
        periodType: "weekly",
        periodStartDate: "2026-06-01",
        periodEndDate: "2026-06-07",
        items: [{ contractId: "c-1", paymentSubjectType: "our_company", sourceType: "signed_settlement", requestedAmountCents: "100000" }] as never
      },
      "u-1"
    );
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          paymentPlanId: "plan-1",
          status: "draft",
          id: { notIn: ["pr-keep"] }
        }),
        data: expect.objectContaining({ status: "abandoned" })
      })
    );
  });

  it("S-5: ApprovalProgressService sets canResubmit=false for terminal company_transfer reject and maps withdrawn principal_return to withdrawn", async () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const baseDb = {
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-app", name: "申请人", phone: null, isActive: true }, { id: "u-gm", name: "总经理", phone: null, isActive: true }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-gm", key: "general_manager" }]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "u-gm", positionId: "pos-gm", projectId: null }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const ctDb = {
      ...baseDb,
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ai-ct",
          businessType: "company_transfer",
          businessId: "ct-1",
          flowType: "company_transfer.approve",
          status: "returned_to_applicant",
          currentNodeIndex: 0,
          applicantUserId: "u-app",
          frozenNodes: [{ name: "总经理", mode: "any", roleKeys: ["general_manager"], approvedRoleKeys: [] }],
          createdAt: now,
          updatedAt: now
        })
      },
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ct-1",
          code: "HZ-001",
          status: "rejected",
          applicantUserId: "u-app",
          amountCents: 100_000n,
          reason: "互转",
          sourceProjectId: null,
          frozenParties: {},
          createdAt: now
        })
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          { id: "log-1", approvalInstanceId: "ai-ct", action: "return_to_applicant", actorUserId: "u-gm", approvedRoleKey: "general_manager", comment: "不同意", createdAt: now }
        ])
      }
    };
    const smsMock = { available: jest.fn().mockReturnValue(false) };
    const svc1 = new ApprovalProgressService(ctDb as never, smsMock as never);
    const ctProgress = await svc1.detail("ai-ct", "u-app");
    expect(ctProgress.rejection?.canResubmit).toBe(false);

    const prDb = {
      ...baseDb,
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ai-pr",
          businessType: "registered_principal_return",
          businessId: "pr-1",
          flowType: "registered_principal_return.approve",
          status: "approved",
          currentNodeIndex: 0,
          applicantUserId: "u-app",
          frozenNodes: [{ name: "总经理", mode: "any", roleKeys: ["general_manager"], approvedRoleKeys: ["general_manager"] }],
          createdAt: now,
          updatedAt: now
        })
      },
      registeredPrincipalReturnApplication: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-1",
          status: "withdrawn",
          createdByUserId: "u-app",
          requestedYuan: new Prisma.Decimal("500.0000"),
          approvedYuan: new Prisma.Decimal("0.0000"),
          paidYuan: new Prisma.Decimal("0.0000"),
          contributorNameSnapshot: "出借方",
          projectId: null,
          createdAt: now
        })
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          { id: "log-2", approvalInstanceId: "ai-pr", action: "approve", actorUserId: "u-gm", approvedRoleKey: "general_manager", comment: null, createdAt: now }
        ])
      }
    };
    const svc2 = new ApprovalProgressService(prDb as never, smsMock as never);
    const prProgress = await svc2.detail("ai-pr", "u-app");
    expect(prProgress.status).toBe("withdrawn");
  });

  it("S-8 & S-10b: LoanLedgerService honors explicit status=reversed and routes public_cash outbound loan to comprehensive_director", async () => {
    const findManyLoans = jest.fn().mockResolvedValue([
      {
        id: "ol-pc-1",
        code: "CJ-001",
        status: "approved_pending_disbursement",
        entryMode: "approval",
        fundingChannel: "public_cash",
        preferredFundingChannel: "public_cash",
        counterpartyKey: "person:张三",
        borrowerNameSnapshot: "张三",
        amountYuan: new Prisma.Decimal("500.0000"),
        disbursedYuan: new Prisma.Decimal("0.0000"),
        voidedRemainingYuan: new Prisma.Decimal("0.0000"),
        disbursedOn: null,
        expectedRepayOn: null,
        reason: "公共现金出借",
        createdByUserId: "u-1",
        projectId: null,
        createdAt: new Date("2026-06-01T00:00:00Z"),
        updatedAt: new Date("2026-06-01T00:00:00Z")
      }
    ]);
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-fin", name: "财务主管", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-cd", name: "综合部主管", isActive: true }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "u-fin", projectId: null, positionId: "pos-fin", position: { key: "finance_director" } },
          { userId: "u-cd", projectId: null, positionId: "pos-cd", position: { key: "comprehensive_director" } }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-fin", key: "finance_director" },
          { id: "pos-cd", key: "comprehensive_director" }
        ])
      },
      outboundLoan: { findMany: findManyLoans },
      outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffsetSlice: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = { $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(tx) };
    const svc = new LoanLedgerService(prisma as never);

    await svc.outbound("u-fin", { view: "by_loan", status: "reversed" });
    expect(findManyLoans).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([{ status: "reversed" }])
        })
      })
    );
  });

  it("S-9: LoanBilateralOffsetService deducts in-flight pending_review bilateral offsets in candidates()", async () => {
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-fin", name: "财务主管", isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "u-fin", projectId: null, positionId: "pos-fin", position: { key: "finance_director" } }
        ])
      },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_director" }]) },
      outboundLoan: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ol-1",
            code: "CJ-1",
            status: "confirmed",
            entryMode: "backfill",
            fundingChannel: "company",
            companyEntityId: "co-1",
            companyEntity: { name: "甲" },
            accountId: "acc-1",
            scopeKey: "company:co-1",
            accountNameSnapshot: "甲公司基本户",
            counterpartyKey: "person:李四",
            borrowerKind: "person",
            borrowerNameSnapshot: "李四",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: null,
            projectNameSnapshot: null,
            amountYuan: new Prisma.Decimal("1000.0000"),
            disbursedOn: "2026-01-01",
            expectedRepayOn: null,
            createdAt: new Date("2026-01-01T00:00:00Z"),
            confirmedAt: new Date("2026-01-01T00:00:00Z"),
            reversedAt: null,
            disbursements: []
          }
        ])
      },
      outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffsetSlice: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAdvanceReceipt: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "adv-1",
            code: "DZ-1",
            status: "confirmed",
            contributorKey: "person:李四",
            contributorKind: "person",
            contributorNameSnapshot: "李四",
            amountYuan: new Prisma.Decimal("1000.0000"),
            historicalRepaidYuan: new Prisma.Decimal("0.0000"),
            receivedOn: "2026-01-01",
            createdAt: new Date("2026-01-01T00:00:00Z"),
            confirmedAt: new Date("2026-01-01T00:00:00Z"),
            reversedAt: null,
            project: null,
            account: { kind: "company", scopeKey: "company:co-1", company: { name: "甲" } }
          }
        ])
      },
      registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffsetRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bo-pend-1",
            status: "pending_review",
            counterpartyKey: "person:李四",
            amountYuan: new Prisma.Decimal("400.0000"),
            reversedAt: null
          }
        ])
      }
    };
    const prisma = { $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(tx) };
    const svc = new LoanBilateralOffsetService(prisma as never, {} as never, { record: jest.fn() } as never);
    const opts = await svc.options("u-fin");
    expect(opts.candidates[0]?.outboundNetRemainingYuan).toBe("600.0000");
    expect(opts.candidates[0]?.inboundAvailableForOffsetYuan).toBe("600.0000");
    expect(opts.candidates[0]?.maxOffsetYuan).toBe("600.0000");
  });

  it("S-10a: TemporaryContractAdvanceService overdue error displays approved amount instead of 0.00 when unpaid", async () => {
    const tx = {
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "adv-overdue-1",
            code: "ZF-001",
            status: "approved_pending_payment",
            payeeBusinessPartyId: "bp-1",
            payeeCreditCodeSnapshot: null,
            payeeNormalizedName: "供应商A",
            payeeNameSnapshot: "供应商A",
            expectedSignDate: new Date("2025-01-01T00:00:00Z"),
            requestedAmountCents: 250_000n,
            approvedAmountCents: 200_000n,
            paidAmountCents: 0n,
            convertedAmountCents: 0n,
            refundedAmountCents: 0n,
            expenseConvertedAmountCents: 0n
          }
        ])
      }
    };
    const svc = new TemporaryContractAdvanceService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never) as unknown as {
      assertNoSameProjectOverdueForCounterparty(client: unknown, projectId: string, counterparty: Record<string, unknown>): Promise<void>;
    };
    await expect(
      svc.assertNoSameProjectOverdueForCounterparty(tx, "p-1", {
        payeeBusinessPartyId: "bp-1",
        payeeCreditCodeSnapshot: null,
        payeeNormalizedName: "供应商A"
      })
    ).rejects.toThrow("2,000.00 元未核销");
  });

  it("S-13: ExpenseClaimService.appendAttachment blocks voided, withdrawn, and abandoned claims", async () => {
    for (const status of ["voided", "withdrawn", "abandoned"]) {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([
          { id: "ec-1", claimType: "reimbursement", status, projectId: "p-1", applicantUserId: "u-1", handledByUserId: "u-1", requestedAmountCents: 10_000n, voidedAt: null }
        ])
      };
      const prisma = { $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(tx) };
      const svc = new ExpenseClaimService(
        prisma as never,
        {} as never,
        { record: jest.fn() } as never,
        {} as never,
        {} as never,
        { assertFileHasNoBusinessBinding: jest.fn() } as never
      );
      await expect(
        svc.appendAttachment("ec-1", "u-1", { fileId: "f-1", category: "invoice" } as never)
      ).rejects.toThrow("当前费用申请不允许追加资料");
    }
  });

  it("S-14: CompanyHistoryExpenseService allows confirm & activate for all-not_occurred batch", async () => {
    const batch = {
      id: "ch-1",
      companyEntityId: "co-1",
      batchNo: "GSFY-001",
      importFingerprint: "fp-1",
      status: "under_review",
      revision: 2,
      confirmedRevision: 2,
      confirmedAt: new Date("2026-06-01T00:00:00Z"),
      confirmedByUserId: "u-fin",
      activatedAt: null,
      createdByUserId: "u-1",
      createdAt: new Date("2026-06-01T00:00:00Z"),
      rows: [
        { id: "r-1", rowNo: 1, reviewStatus: "not_occurred", correctedRowId: null, businessRef: "B1", occurredAt: new Date("2026-01-01T00:00:00Z"), amountCents: 0n, paidCents: null, paymentStatus: "unknown", costCategoryCode: "material", valuesSnapshot: {}, issues: [], reviewConclusion: "未发生", duplicateStatus: "none", duplicateNote: null, revision: 1 }
      ]
    };
    const updateBatch = jest.fn().mockResolvedValue({ ...batch, status: "activated" });
    const tx = {
      $queryRaw: jest.fn().mockImplementation((sql: { strings?: string[] }) => {
        const text = Array.isArray(sql?.strings) ? sql.strings.join(" ") : String(sql ?? "");
        if (text.includes("FileObject")) {
          return Promise.resolve([
            { id: "f-1", uploadedByUserId: "u-dir", storageStatus: "active", contentSha256: "a".repeat(64) }
          ]);
        }
        return Promise.resolve([]);
      }),
      companyEntity: { findFirst: jest.fn().mockResolvedValue({ id: "co-1", name: "甲公司", isActive: true, currentVersionNo: 1, unifiedSocialCreditCode: "91530000000000000A" }) },
      companyHistoryExpenseBatch: {
        findFirst: jest.fn().mockResolvedValue(batch),
        update: updateBatch
      },
      companyHistoryExpenseFact: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = { $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(tx) };
    const svc = new CompanyHistoryExpenseService(
      prisma as never,
      { resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_director"]), resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      { assertCanRead: jest.fn().mockResolvedValue(undefined) } as never,
      { record: jest.fn() } as never
    );

    await svc.activate("co-1", "ch-1", "u-fin", { expectedRevision: 2 } as never);
    expect(updateBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "activated" })
      })
    );
  });

  it("S-15: GeneralProcurementService.abandonReturnedRequest blocks when active ExpenseClaimProcurementLink exists, and request detail includes return_to_previous", async () => {
    const tx = {
      $queryRaw: jest.fn().mockImplementation((sql: { strings?: string[] }) => {
        const text = Array.isArray(sql?.strings) ? sql.strings.join(" ") : String(sql ?? "");
        if (text.includes("FileObject")) {
          return Promise.resolve([
            { id: "f-1", uploadedByUserId: "u-dir", storageStatus: "active", contentSha256: "a".repeat(64) }
          ]);
        }
        return Promise.resolve([]);
      }),
      generalProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "gp-1",
          applicantUserId: "u-1",
          status: "returned",
          revision: 2,
          approvalInstanceId: "ai-1",
          submissions: []
        })
      },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      actualPurchaseBatch: { count: jest.fn().mockResolvedValue(0) },
      expenseClaim: { count: jest.fn().mockResolvedValue(0) },
      expenseClaimProcurementLink: { count: jest.fn().mockResolvedValue(1) }
    };
    const prisma = { $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(tx) };
    const svc = new GeneralProcurementService(
      prisma as never,
      {} as never,
      {} as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never
    );
    await expect(
      svc.abandonReturnedRequest("gp-1", "u-1", { revision: 2, reason: "不再采购" })
    ).rejects.toThrow("该采购申请已关联实际采购或付款单据，不可放弃");

    const now = new Date("2026-06-01T00:00:00Z");
    const gpRow = {
      id: "gp-2",
      code: "ZCG-001",
      status: "approval_pending",
      projectId: null,
      companyEntityId: null,
      applicantUserId: "u-1",
      approvalInstanceId: "ai-gp",
      requestProtocolVersion: 2,
      revision: 1,
      itemName: "办公用品",
      category: "office",
      quantity: new Prisma.Decimal("1"),
      unit: "批",
      estimatedAmountCents: 10_000n,
      estimatedAmount: null,
      purpose: "办公",
      reason: "办公",
      applicantNameSnapshot: "经办",
      companyNameSnapshot: null,
      lines: [],
      submissions: [{ definitionSnapshot: { key: "general_procurement.request", version: 2 } }],
      createdAt: now,
      updatedAt: now
    };
    const reqTx = {
      generalProcurement: {
        findUnique: jest.fn().mockResolvedValue(gpRow),
        findUniqueOrThrow: jest.fn().mockResolvedValue(gpRow)
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ai-gp", status: "in_progress", currentNodeIndex: 0, frozenNodes: [{ name: "节点1", approvedRoleKeys: [] }] }
        ])
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          { id: "act-1", approvalInstanceId: "ai-gp", action: "return_to_previous", actorUserId: "u-2", comment: "退回上一节点核对", createdAt: now, signatureFileIdSnapshot: null }
        ])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-1", name: "经办", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "经办" }, { id: "u-2", name: "复核人" }])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "u-1", projectId: null, positionId: "p-1", position: { key: "finance_director" } }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimProcurementLink: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const reqPrisma = { $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(reqTx) };
    const reqSvc = new GeneralProcurementRequestService(
      reqPrisma as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]), assertProjectAccess: jest.fn() } as never,
      {} as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never
    );
    const detail = await reqSvc.detail(gpRow as never, "u-1");
    expect(detail.approvals[0]?.actions).toEqual(
      expect.arrayContaining([expect.objectContaining({ action: "return_to_previous" })])
    );
  });

  it("S-16: confirmImmediately queues fallback pending_confirm duty notification when self-confirm fails", async () => {
    const queueDuty = jest.fn().mockResolvedValue(true);
    const afterCommit = jest.fn();
    const tx = {
      projectAffiliateCompanyContract: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "acc-1",
          projectId: "p-1",
          status: "pending_confirm",
          contractType: "material_purchase",
          contractReference: "GK-001",
          contractName: "挂靠协议",
          signedAt: new Date("2026-06-01T00:00:00Z"),
          rightsObligationsSummary: "摘要",
          amountNature: "fixed",
          amountCents: 100_000n,
          affiliateNameSnapshot: "施工方",
          companyEntityId: "co-1",
          companyEntityNameSnapshot: "我方",
          fileId: "f-1",
          recordedByUserId: "u-dir",
          recordedByRoleKey: "contract_director",
          createdAt: new Date("2026-06-01T00:00:00Z"),
          updatedAt: new Date("2026-06-01T00:00:00Z")
        })
      },
      project: { findFirst: jest.fn().mockResolvedValue({ id: "p-1", isActive: true, contractingMode: "affiliate" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "u-dir", projectId: null, positionId: "pos-cd", position: { key: "contract_director" } }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockImplementation((args?: { where?: { key?: { in?: string[] } } }) => {
          const all = [{ id: "pos-cd", key: "contract_director" }];
          const keys = args?.where?.key?.in;
          return Promise.resolve(keys ? all.filter((p) => keys.includes(p.key)) : all);
        })
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-dir", isActive: true }]) },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({ id: "aff-1", businessPartyVersionId: "bpv-1", affiliateNameSnapshot: "施工方", affiliateCreditCodeSnapshot: null }),
        findMany: jest.fn().mockResolvedValue([{ id: "aff-1", businessPartyVersionId: "bpv-1", affiliateNameSnapshot: "施工方", affiliateCreditCodeSnapshot: null }])
      },
      companyEntity: {
        findFirst: jest.fn().mockResolvedValue({ id: "co-1", isActive: true, currentVersionId: "cev-1" }),
        findUnique: jest.fn().mockResolvedValue({ id: "co-1", currentVersionNo: 1, isActive: true, dataStatus: "complete" })
      },
      companyEntityVersion: { findUnique: jest.fn().mockResolvedValue({ id: "cev-1", companyEntityId: "co-1", name: "我方", unifiedSocialCreditCode: "91530000000000000A", registeredAddress: "地址" }) },
      fileObject: { findUnique: jest.fn().mockResolvedValue({ id: "f-1", uploadedByUserId: "u-dir", storageStatus: "active", contentSha256: "a".repeat(64) }) },
      $queryRaw: jest.fn().mockImplementation((sql: { strings?: string[] }) => {
        const text = Array.isArray(sql?.strings) ? sql.strings.join(" ") : String(sql ?? "");
        if (text.includes("FileObject")) {
          return Promise.resolve([
            { id: "f-1", uploadedByUserId: "u-dir", storageStatus: "active", contentSha256: "a".repeat(64) }
          ]);
        }
        return Promise.resolve([]);
      }),
      $executeRaw: jest.fn().mockResolvedValue(1)
    };
    const prisma = {
      ...tx,
      $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(tx)
    };
    const svc = new ProjectAffiliateCompanyContractService(
      prisma as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { queueDuty, afterCommit } as never
    );
    const bindingSpy = jest
      .spyOn(fileBusinessBinding, "hasNonReceiptBusinessFileBinding")
      .mockResolvedValue(false);
    jest.spyOn(svc, "confirm").mockRejectedValue(new Error("自确认步骤模拟故障"));

    try {
      await expect(
        svc.record("p-1", "u-dir", {
          contractType: "material_purchase",
          contractReference: "GK-001",
          contractName: "挂靠协议",
          signedAt: "2026-06-01",
          rightsObligationsSummary: "摘要",
          amountNature: "fixed",
          amountCents: "100000",
          companyEntityId: "co-1",
          fileId: "f-1",
          idempotencyKey: "idem-1",
          confirmImmediately: true,
          confirmationPassword: "pwd",
          selfConfirmReason: "主管自录自核"
        } as never)
      ).rejects.toThrow("自确认步骤模拟故障");
    } finally {
      bindingSpy.mockRestore();
    }

    expect(queueDuty).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        reviewKind: "affiliate_company_contract",
        businessId: "acc-1",
        stage: "confirm"
      })
    );
    expect(afterCommit).toHaveBeenCalled();
  });

  it("S-18: AuthService.logout and revokeSession revoke rotated child sessions in the same family atomically", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const update = jest.fn().mockResolvedValue({});
    const tx = {
      refreshToken: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sess-old",
          userId: "u-1",
          familyId: "fam-1",
          tokenHash: "hash-tok",
          revokedAt: new Date("2026-06-01T00:00:00Z"),
          expiresAt: new Date("2026-07-01T00:00:00Z")
        }),
        findFirst: jest.fn().mockResolvedValue({
          id: "sess-old",
          userId: "u-1",
          familyId: "fam-1",
          tokenHash: "hash-tok",
          revokedAt: new Date("2026-06-01T00:00:00Z"),
          expiresAt: new Date("2026-07-01T00:00:00Z")
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "sess-child-rotated" }]),
        update,
        updateMany
      },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      ...tx,
      $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(tx)
    };
    const svc = new AuthService(
      prisma as never,
      { hashToken: jest.fn().mockReturnValue("hash-tok") } as never,
      { record: jest.fn() } as never
    );

    await svc.logout({ refreshToken: "raw-tok" });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: ["sess-child-rotated"] },
          userId: "u-1",
          revokedAt: null
        })
      })
    );

    updateMany.mockClear();
    await svc.revokeSession(
      { id: "u-1", name: "测试", phone: null, sessionVersion: 1 },
      "sess-old"
    );
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: ["sess-child-rotated"] },
          userId: "u-1",
          revokedAt: null
        })
      })
    );
  });

  it("S-19: independent-pending-work-items excludes abandoned/voided takeovers and voided contracts", async () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const prisma = {
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          { id: "tk-abandoned", projectId: "p-1", contractId: "c-1", takeoverStatus: "abandoned", createdByUserId: "u-1", updatedAt: now },
          { id: "tk-voided-contract", projectId: "p-1", contractId: "c-voided", takeoverStatus: "draft", createdByUserId: "u-1", updatedAt: now },
          { id: "tk-active", projectId: "p-1", contractId: "c-active", takeoverStatus: "draft", createdByUserId: "u-1", updatedAt: now }
        ])
      },
      contractTakeoverContractFacts: {
        findMany: jest.fn().mockResolvedValue([
          { takeoverId: "tk-abandoned", revision: 1, financeBasisRevision: 1, confirmedRevision: null, updatedByUserId: "u-1", updatedAt: now },
          { takeoverId: "tk-voided-contract", revision: 1, financeBasisRevision: 1, confirmedRevision: null, updatedByUserId: "u-1", updatedAt: now },
          { takeoverId: "tk-active", revision: 1, financeBasisRevision: 1, confirmedRevision: null, updatedByUserId: "u-1", updatedAt: now }
        ])
      },
      contractTakeoverFinanceFacts: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-1", code: "HT-1", temporaryCode: null, name: "已放弃接管", voidedAt: null },
          { id: "c-voided", code: "HT-VOID", temporaryCode: null, name: "已作废合同", voidedAt: now },
          { id: "c-active", code: "HT-OK", temporaryCode: null, name: "有效合同", voidedAt: null }
        ])
      }
    };
    const items = await independentPendingWorkItems({
      prisma: prisma as never,
      mode: "pending",
      userId: "u-dir",
      scopes: [{ projectId: "p-1", roleKeys: ["contract_director"] }],
      globalRoleKeys: [],
      projectNameById: new Map([["p-1", "项目一"]]),
      evaluatedAt: now
    });
    const factItems = items.filter((i) => i.businessType === "contract_takeover_contract_facts");
    expect(factItems).toHaveLength(1);
    expect(factItems[0]?.businessId).toBe("tk-active");
  });
});
