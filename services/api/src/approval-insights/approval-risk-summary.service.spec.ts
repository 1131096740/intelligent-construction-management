import { ForbiddenException } from "@nestjs/common";
import { ApprovalRiskSummaryService } from "./approval-risk-summary.service";

describe("ApprovalRiskSummaryService", () => {
  it("computes payment 1-screen risk summary with over-budget danger, missing invoice, bank mismatch, and duplicate radar", async () => {
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-1",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "v-1",
          settlementId: "s-1",
          signedSettlementId: null,
          code: "FK-2026-018",
          status: "approval_pending",
          sourceType: "settlement",
          requestedAmountCents: 6000000n, // 60,000
          approvedAmountCents: null,
          paidAmountCents: 0n,
          paymentMatter: "钢筋进度款"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-old",
            status: "paid",
            requestedAmountCents: 5000000n,
            approvedAmountCents: 5000000n,
            paidAmountCents: 5000000n // 50,000 paid
          }
        ])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "昆明示范项目" }) },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          code: "HT-2026-001",
          name: "钢筋合同",
          counterparty: "昆明钢铁公司"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "v-1",
          amountCents: 10000000n, // 100,000
          amountLimitType: "capped",
          status: "effective",
          draftData: {}
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 10000000n, payableAmountCents: 10000000n } // 100,000 settled
        ])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: {
        findMany: jest.fn().mockResolvedValue([
          {
            roleKey: "party_b",
            snapshot: {
              name: "昆明钢铁公司",
              bankAccountName: "张某个人代收",
              bankName: "工商银行昆明分行",
              bankAccount: "6222021234567890"
            }
          }
        ])
      }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["chairman"], projectRoleKeys: [] })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({
        hasDuplicates: true,
        fileHashMatches: [],
        nearDuplicateMatches: [
          {
            matchKind: "near_duplicate_30d",
            businessType: "payment_request",
            businessId: "pr-dup",
            businessCode: "FK-2026-015",
            counterpartyName: "昆明钢铁公司",
            amountCents: "6000000",
            statusLabel: "审批中",
            occurredAt: "2026-12-08T00:00:00.000Z",
            daysApart: 2,
            reason: "近 30 天内存在同金额付款单"
          }
        ]
      })
    };

    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);
    const result = await service.getRiskSummary("user-chair", "payment_request", "pr-1");

    expect(result.overallRiskLevel).toBe("danger");
    expect(result.amountCents).toBe("6000000");
    expect(result.counterparty?.bankNameMismatch).toBe(true);
    expect(result.completeness.invoiceStatus).toBe("missing");
    expect(result.riskFlags.map((f) => f.code)).toEqual(
      expect.arrayContaining(["over_budget", "missing_invoice", "bank_account_mismatch", "duplicate_warning"])
    );
    expect(result.progress?.percent).toBe(110);
  });

  it("blocks unauthorized cross-project viewers and same-project ordinary employees on payment_request and settlement", async () => {
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-secret",
          projectId: "proj-1",
          contractId: null,
          contractVersionId: null,
          settlementId: null,
          signedSettlementId: null,
          code: "FK-SECRET",
          status: "approval_pending",
          sourceType: "settlement",
          requestedAmountCents: 10000n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          paymentMatter: "保密"
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "st-secret",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "v-1",
          preparedByUserId: "u-other",
          code: "JS-SECRET",
          periodLabel: "2026-12",
          status: "approval_pending",
          amountCents: 50000n,
          payableAmountCents: 50000n,
          paidAmountCents: 0n
        })
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] })
    };
    const duplicateRadar = { check: jest.fn() };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    // Same-project ordinary employee cannot read payment or settlement risk summaries
    await expect(service.getRiskSummary("u-emp", "payment_request", "pr-secret")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-emp", "settlement", "st-secret")).rejects.toThrow(ForbiddenException);
    expect(duplicateRadar.check).not.toHaveBeenCalled();

    // Cross-project viewer is also rejected
    visibility.visibleProjectIds.mockResolvedValue(["proj-other"]);
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["project_manager"] });
    await expect(service.getRiskSummary("u-pm-other", "payment_request", "pr-secret")).rejects.toThrow(ForbiddenException);

    // Former applicant removed from the project cannot bypass !ledgerVisible on an approval_pending payment
    const removedApplicantPrisma = {
      ...prisma,
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ai-1",
            applicantUserId: "u-removed-applicant",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "董事长审批", roleKeys: ["chairman"] }]
          }
        ])
      },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "ai-1" }])
    };
    const removedApplicantVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-other"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: [] })
    };
    const removedApplicantService = new ApprovalRiskSummaryService(
      removedApplicantPrisma as never,
      removedApplicantVisibility as never,
      duplicateRadar as never
    );
    await expect(
      removedApplicantService.getRiskSummary("u-removed-applicant", "payment_request", "pr-secret")
    ).rejects.toThrow(ForbiddenException);
  });

  it("blocks ordinary project employees and unauthorized draft viewers on contract risk summaries", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "proj-1",
          ownerUserId: "u-owner",
          contractTypeKey: "subcontract_labor",
          code: "HT-2026-009",
          temporaryCode: null,
          name: "劳务分包合同",
          counterparty: "甲劳务公司"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "v-draft", contractId: "c-1" }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-draft",
            versionNo: 1,
            status: "draft",
            firstSubmittedAt: null,
            amountCents: 5000000n,
            amountLimitType: "capped",
            changeType: "initial",
            taxFactStatus: "pending",
            draftData: {}
          }
        ])
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["engineering_foreman"] })
    };
    const duplicateRadar = { check: jest.fn() };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    // Ordinary project member (engineering_foreman) lacks full contract visibility
    await expect(service.getRiskSummary("u-foreman", "contract", "c-1")).rejects.toThrow(ForbiddenException);

    // Finance director has full contract visibility, but cannot view another user's private unsubmitted draft
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] });
    await expect(service.getRiskSummary("u-fin", "contract", "c-1")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-fin", "contract_version", "v-draft")).rejects.toThrow(ForbiddenException);
  });

  it("blocks ordinary project employees, private drafts, and project-scoped super_admin on expense_claim, general_procurement, and spot_procurement", async () => {
    const prisma = {
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "bx-colleague",
          code: "BX-2026-099",
          claimType: "reimbursement",
          status: "approval_pending",
          projectId: "proj-1",
          generalProcurementId: null,
          applicantUserId: "u-colleague",
          handledByUserId: "u-colleague",
          applicantNameSnapshot: "同事A",
          companyEntityNameSnapshot: "昆明建工",
          reason: "差旅费",
          requestedAmountCents: 120000n,
          loanOffsetAmountCents: 0n,
          companyPayableAmountCents: 120000n,
          fundedAmountCents: 0n,
          payeeNameSnapshot: "同事A",
          payeeAccountNameSnapshot: "同事A",
          payeeBankNameSnapshot: "建行",
          payeeBankAccountSnapshot: "62170001"
        })
      },
      generalProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "gp-colleague",
          code: "ZH-2026-012",
          projectId: "proj-1",
          applicantUserId: "u-colleague",
          applicantNameSnapshot: "同事A",
          companyNameSnapshot: "昆明建工",
          category: "office",
          reason: "办公采购",
          requestedAmountCents: 80000n,
          estimatedAmount: null,
          requestProtocolVersion: 2,
          status: "approval_pending",
          archiveFileId: null
        })
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-colleague",
          projectId: "proj-1",
          code: "LX-2026-008",
          status: "approval_pending",
          applicantUserId: "u-colleague",
          handlerUserId: "u-colleague",
          supplierNameSnapshot: "五金店",
          approvedAmountCents: 50000n,
          currentVersionId: "spv-1"
        })
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] })
    };
    const duplicateRadar = { check: jest.fn() };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    // Same-project ordinary employee cannot read colleagues' records
    await expect(service.getRiskSummary("u-emp", "expense_claim", "bx-colleague")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-emp", "general_procurement", "gp-colleague")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-emp", "spot_procurement", "sp-colleague")).rejects.toThrow(ForbiddenException);

    // Project-scoped super_admin is NEVER honored (super_admin is global-only)
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["super_admin"] });
    await expect(service.getRiskSummary("u-fake-sa", "expense_claim", "bx-colleague")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-fake-sa", "general_procurement", "gp-colleague")).rejects.toThrow(ForbiddenException);

    // Even oversight roles cannot view another user's private draft expense claim or general procurement
    prisma.expenseClaim.findUnique.mockResolvedValueOnce({
      ...(await prisma.expenseClaim.findUnique()),
      status: "draft"
    });
    prisma.generalProcurement.findUnique.mockResolvedValueOnce({
      ...(await prisma.generalProcurement.findUnique()),
      status: "draft"
    });
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] });
    await expect(service.getRiskSummary("u-fin", "expense_claim", "bx-colleague")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-fin", "general_procurement", "gp-colleague")).rejects.toThrow(ForbiddenException);
  });

  it("computes expense claim summary with missing-receipt risk and net payable calculation for authorized finance oversight", async () => {
    const prisma = {
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "bx-1",
          code: "BX-2026-005",
          claimType: "reimbursement",
          status: "approval_pending",
          projectId: "proj-1",
          generalProcurementId: null,
          applicantUserId: "u-emp",
          handledByUserId: "u-emp",
          applicantNameSnapshot: "小王",
          companyEntityNameSnapshot: "昆明建工",
          reason: "差旅费报销",
          requestedAmountCents: 350000n,
          loanOffsetAmountCents: 100000n,
          companyPayableAmountCents: 250000n,
          fundedAmountCents: 0n,
          payeeNameSnapshot: "小王",
          payeeAccountNameSnapshot: "小王",
          payeeBankNameSnapshot: "建设银行",
          payeeBankAccountSnapshot: "62170001"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "昆明示范项目" }) },
      expenseClaimLine: {
        findMany: jest.fn().mockResolvedValue([
          { evidenceType: "none", receiptCount: 0, noEvidenceReason: "小额打车无票" }
        ])
      },
      expenseClaimAttachment: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };

    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);
    const result = await service.getRiskSummary("u-fin", "expense_claim", "bx-1");

    expect(result.overallRiskLevel).toBe("warning");
    expect(result.completeness.invoiceStatus).toBe("missing");
    expect(result.counterparty?.bankNameMismatch).toBe(false);
    expect(result.metrics.find((m) => m.key === "company_payable")?.valueCents).toBe("250000");
  });

  it("excludes foreign drafts and selects the target payment bank account in buildSpotProcurementRiskSummary (P1-10)", async () => {
    const prisma = {
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-target",
          procurementId: "proc-1",
          projectId: "proj-1",
          status: "approval_pending",
          handlerUserId: "u-handler"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sp-other-draft",
            projectId: "proj-1",
            procurementId: "proc-1",
            status: "draft",
            handlerUserId: "u-other",
            settlementAmountCents: 999900n,
            companyPaymentAmountCents: 999900n,
            paidAmountCents: 0n,
            merchantNameSnapshot: "保密草稿供应商",
            payeeNameSnapshot: "保密草稿收款方",
            payeeAccountNameSnapshot: "保密草稿户名",
            payeeBankNameSnapshot: "保密银行",
            payeeBankAccountSnapshot: "6222000000008888"
          },
          {
            id: "sp-sibling-other",
            projectId: "proj-1",
            procurementId: "proc-1",
            status: "paid",
            handlerUserId: "u-other",
            settlementAmountCents: 500000n,
            companyPaymentAmountCents: 500000n,
            paidAmountCents: 500000n,
            merchantNameSnapshot: "其他单供应商",
            payeeNameSnapshot: "其他单收款方",
            payeeAccountNameSnapshot: "其他单户名",
            payeeBankNameSnapshot: "其他银行",
            payeeBankAccountSnapshot: "6222000000007777"
          },
          {
            id: "sp-target",
            projectId: "proj-1",
            procurementId: "proc-1",
            status: "approval_pending",
            handlerUserId: "u-handler",
            settlementAmountCents: 120000n,
            companyPaymentAmountCents: 120000n,
            paidAmountCents: 0n,
            merchantNameSnapshot: "目标供应商",
            payeeNameSnapshot: "目标供应商",
            payeeAccountNameSnapshot: "目标供应商",
            payeeBankNameSnapshot: "招商银行",
            payeeBankAccountSnapshot: "6222000000009999"
          }
        ])
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proc-1",
          projectId: "proj-1",
          code: "LXCG-001",
          status: "approved_in_progress",
          applicantUserId: "u-other",
          handlerUserId: "u-other",
          supplierNameSnapshot: "默认供应商",
          approvedAmountCents: 1000000n,
          currentVersionId: "pv-1"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示范项目" }) },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pv-1",
          applicationNameSnapshot: "零星五金采购",
          estimatedTotalAmount: null,
          reason: "现场采购"
        })
      },
      spotProcurementAttachment: { findMany: jest.fn().mockResolvedValue([{ id: "att-1" }]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["material_staff"] })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };

    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);
    const result = await service.getRiskSummary("u-handler", "spot_procurement_payment", "sp-target");

    // Must ONLY include sp-target (120000n), NOT sp-other-draft (999900n) or unauthorized sibling sp-sibling-other (500000n)
    expect(result.metrics.find((m) => m.key === "linked_payments")?.valueText).toBe("1 笔");
    expect(result.metrics.find((m) => m.key === "linked_amount")?.valueCents).toBe("120000");
    // Must use sp-target's bank account (ending 9999), NOT sp-other-draft (8888) or sp-sibling-other (7777)
    expect(result.counterparty?.bankName).toBe("招商银行");
    expect(result.counterparty?.bankAccount).toBe("6222000000009999");
  });

  it("restricts historical single-payment participants from reading contract-wide settlements, sibling payments, and counterparty bank accounts (P1-10)", async () => {
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-hist",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "v-1",
          settlementId: "s-1",
          signedSettlementId: null,
          code: "FK-HIST-001",
          status: "paid",
          sourceType: "settlement",
          requestedAmountCents: 200000n,
          approvedAmountCents: 200000n,
          paidAmountCents: 200000n,
          paymentMatter: "历史进度款"
        }),
        findMany: jest.fn()
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示范项目" }) },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          code: "HT-2026-001",
          name: "劳务合同",
          counterparty: "甲供应商"
        })
      },
      contractVersion: { findUnique: jest.fn() },
      settlement: { findMany: jest.fn() },
      contractPartySnapshot: { findMany: jest.fn() },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({ id: "ai-hist" }),
        findMany: jest.fn().mockResolvedValue([])
      },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "ai-hist", businessId: "pr-hist" }])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };

    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);
    const result = await service.getRiskSummary("u-hist-emp", "payment_request", "pr-hist");

    expect(prisma.settlement.findMany).not.toHaveBeenCalled();
    expect(prisma.paymentRequest.findMany).not.toHaveBeenCalled();
    expect(prisma.contractPartySnapshot.findMany).not.toHaveBeenCalled();
    expect(prisma.contractVersion.findUnique).not.toHaveBeenCalled();
    expect(result.progress).toBeNull();
    expect(result.metrics.map((m) => m.key)).toEqual(["current_requested", "current_paid"]);
    expect(result.counterparty?.bankAccount).toBeNull();
    expect(result.counterparty?.bankName).toBeNull();
    expect(result.counterparty?.accountName).toBeNull();
  });
});
