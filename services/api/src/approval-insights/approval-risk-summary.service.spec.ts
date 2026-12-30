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
      expect.arrayContaining(["over_budget", "missing_invoice", "bank_account_mismatch"])
    );
    expect(result.riskFlags.map((f) => f.code)).not.toContain("duplicate_warning");
    expect(result.duplicateRadar.hasDuplicates).toBe(true);
    expect(result.duplicateRadar.nearDuplicateMatches).toHaveLength(1);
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
    const baseClaim = await prisma.expenseClaim.findUnique();
    const baseGp = await prisma.generalProcurement.findUnique();
    prisma.expenseClaim.findUnique.mockResolvedValueOnce({
      ...baseClaim,
      status: "draft"
    });
    prisma.generalProcurement.findUnique.mockResolvedValueOnce({
      ...baseGp,
      status: "draft"
    });
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] });
    await expect(service.getRiskSummary("u-fin", "expense_claim", "bx-colleague")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-fin", "general_procurement", "gp-colleague")).rejects.toThrow(ForbiddenException);

    // Global super_admin is also blocked on private drafts and returned general procurement drafts
    prisma.expenseClaim.findUnique.mockResolvedValueOnce({
      ...baseClaim,
      status: "draft"
    });
    prisma.generalProcurement.findUnique.mockResolvedValueOnce({
      ...baseGp,
      status: "draft"
    });
    prisma.generalProcurement.findUnique.mockResolvedValueOnce({
      ...baseGp,
      status: "returned"
    });
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: ["super_admin"], projectRoleKeys: [] });
    await expect(service.getRiskSummary("u-global-sa", "expense_claim", "bx-colleague")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-global-sa", "general_procurement", "gp-colleague")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-global-sa", "general_procurement", "gp-colleague")).rejects.toThrow(ForbiddenException);

    // Proxy-filled expense draft is visible only to handledByUserId before submission, not applicantUserId
    prisma.expenseClaim.findUnique.mockResolvedValueOnce({
      ...baseClaim,
      status: "draft",
      applicantUserId: "u-colleague",
      handledByUserId: "u-comp-handler"
    });
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] });
    await expect(service.getRiskSummary("u-colleague", "expense_claim", "bx-colleague")).rejects.toThrow(ForbiddenException);

    // Returned v2 general procurement draft is also blocked for finance oversight
    prisma.generalProcurement.findUnique.mockResolvedValueOnce({
      ...baseGp,
      status: "returned"
    });
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] });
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

  it("supports project_fund_plan, outbound_loan, and company_transfer risk summaries and blocks super_admin", async () => {
    const prisma = {
      paymentPlan: {
        findUnique: jest.fn().mockResolvedValue({
          id: "plan-1",
          code: "ZJJH-20261220-01",
          projectId: "proj-1",
          title: "12月资金计划",
          periodType: "weekly",
          periodStartDate: "2026-12-20",
          periodEndDate: "2026-12-26",
          status: "approval_pending",
          ourCompanyTotalCents: 1000000n,
          affiliateTotalCents: 500000n,
          itemCount: 2,
          createdByUserId: "u-creator",
          submittedByUserId: "u-creator",
          project: { name: "昆明示范项目" },
          items: [
            {
              id: "item-1",
              lineNo: 1,
              paymentSubjectType: "our_company",
              contractId: "c-1",
              affiliateContractLedgerId: null,
              payeeNameSnapshot: "甲供应商",
              plannedPayerAccountScopeKey: null,
              requestedAmountCents: 1000000n,
              paymentMatter: "材料款",
              amountCalculationExplanation: "按结算"
            },
            {
              id: "item-2",
              lineNo: 2,
              paymentSubjectType: "affiliate",
              contractId: "c-1",
              affiliateContractLedgerId: null,
              payeeNameSnapshot: "甲供应商",
              plannedPayerAccountScopeKey: null,
              requestedAmountCents: 500000n,
              paymentMatter: null,
              amountCalculationExplanation: null
            }
          ]
        })
      },
      outboundLoan: {
        findUnique: jest.fn().mockResolvedValue({
          id: "loan-1",
          code: "DWJC-001",
          status: "approval_pending",
          borrowerKind: "external",
          borrowerNameSnapshot: "外部借款单位",
          projectId: "proj-1",
          projectNameSnapshot: "昆明示范项目",
          amountYuan: { toString: () => "12000.5000" },
          disbursedYuan: { toString: () => "2000.0000" },
          expectedRepayOn: null,
          preferredFundingChannel: "public_cash",
          reason: "临时周转",
          evidenceFileId: null,
          createdByUserId: "u-creator"
        })
      },
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tr-1",
          code: "HZ-001",
          kind: "proxy_repayment",
          protocolVersion: 2,
          sourceCompanyId: "comp-a",
          destinationCompanyId: "comp-b",
          sourceProjectId: "proj-1",
          destinationProjectId: null,
          sourceAccountLast4: "1234",
          destinationAccountLast4: "5678",
          amountCents: 3000000n,
          reason: "归还代付",
          evidenceFileId: null,
          frozenParties: { sourceCompany: { name: "华东贸易" }, destinationCompany: { name: "建工智管" } },
          requiresParallelRepaymentApproval: true,
          applicantUserId: "u-creator"
        })
      },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["chairman"], projectRoleKeys: [] })
    };
    const duplicateRadar = { check: jest.fn() };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    const planSummary = await service.getRiskSummary("u-chair", "project_fund_plan", "plan-1");
    expect(planSummary).toMatchObject({
      businessType: "project_fund_plan",
      businessCode: "ZJJH-20261220-01",
      amountCents: "1500000",
      overallRiskLevel: "warning"
    });
    expect(planSummary.riskFlags.map((f) => f.code)).toEqual(
      expect.arrayContaining(["incomplete_line_basis", "duplicate_plan_payee", "missing_planned_payer_account"])
    );

    const loanSummary = await service.getRiskSummary("u-chair", "outbound_loan", "loan-1");
    expect(loanSummary).toMatchObject({
      businessType: "outbound_loan",
      amountCents: "1200050",
      overallRiskLevel: "warning"
    });
    expect(loanSummary.progress?.currentCents).toBe("200000");

    const transferSummary = await service.getRiskSummary("u-chair", "company_transfer", "tr-1");
    expect(transferSummary).toMatchObject({
      businessType: "company_transfer",
      amountCents: "3000000",
      overallRiskLevel: "warning"
    });

    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: ["super_admin"], projectRoleKeys: [] });
    await expect(service.getRiskSummary("u-admin", "project_fund_plan", "plan-1")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-admin", "outbound_loan", "loan-1")).rejects.toThrow(ForbiddenException);
    await expect(service.getRiskSummary("u-admin", "company_transfer", "tr-1")).rejects.toThrow(ForbiddenException);
  });

  it("treats partially_paid and paid settlements as archived/effective and prevents double-counting partially_paid payment progress", async () => {
    const settlementFindMany = jest.fn().mockResolvedValue([{ amountCents: 32000000n, payableAmountCents: 25600000n }]);
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-fk6",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "v-1",
          settlementId: "s-18",
          signedSettlementId: null,
          code: "FK-2026-006",
          status: "partially_paid",
          sourceType: "settlement",
          requestedAmountCents: 25600000n,
          approvedAmountCents: 25600000n,
          paidAmountCents: 12800000n,
          paymentMatter: "钢材进度款"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-fk6",
            status: "partially_paid",
            requestedAmountCents: 25600000n,
            approvedAmountCents: 25600000n,
            paidAmountCents: 12800000n
          }
        ])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示范项目" }) },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "proj-1",
          ownerUserId: "u-owner",
          contractTypeKey: "material_purchase",
          code: "HT-2026-001",
          temporaryCode: null,
          name: "钢材采购合同",
          counterparty: "钢材供应商"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "v-1",
          amountCents: 128000000n,
          amountLimitType: "capped",
          status: "effective",
          draftData: {}
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-1",
            versionNo: 1,
            status: "effective",
            firstSubmittedAt: new Date("2026-05-01T00:00:00Z"),
            amountCents: 128000000n,
            amountLimitType: "capped",
            changeType: "original",
            taxFactStatus: "confirmed",
            draftData: {}
          }
        ])
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "s-18",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "v-1",
          preparedByUserId: "u-owner",
          code: "JS-2026-018",
          periodLabel: "2026-05",
          status: "partially_paid",
          amountCents: 32000000n,
          payableAmountCents: 25600000n,
          paidAmountCents: 12800000n
        }),
        findMany: settlementFindMany
      },
      settlementSignedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["budget_director"], projectRoleKeys: [] })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    // 1. Settlement risk summary treats partially_paid as archived/effective
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: ["chairman"], projectRoleKeys: [] });
    settlementFindMany.mockResolvedValueOnce([]);
    const settlementSummary = await service.getRiskSummary("u-chair", "settlement", "s-18");
    expect(settlementSummary.completeness.archiveStatus).toBe("complete");
    expect(settlementSummary.completeness.archiveLabel).toBe("已归档生效");
    expect(settlementSummary.riskFlags.some((f) => f.code === "settlement_archive_pending")).toBe(false);
    expect(settlementFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["effective", "partially_paid", "paid"] }
        })
      })
    );

    // 2. Contract risk summary allows budget_director and includes partially_paid/paid settlements
    visibility.effectiveRoleScopes.mockResolvedValueOnce({ globalRoleKeys: ["budget_director"], projectRoleKeys: [] });
    settlementFindMany.mockResolvedValueOnce([{ amountCents: 32000000n }]);
    const contractSummary = await service.getRiskSummary("u-budget", "contract", "c-1");
    expect(contractSummary.metrics.find((m) => m.key === "cumulative_settled")?.valueCents).toBe("32000000");

    // 3. Payment risk summary does NOT double-count already-paid 128,000 + approved 256,000 as 384,000
    settlementFindMany.mockResolvedValueOnce([]);
    const paymentNoSettlement = await service.getRiskSummary("u-chair", "payment_request", "pr-fk6");
    expect(paymentNoSettlement.progress).toMatchObject({
      label: "累计付款占合同总额进度",
      currentCents: "25600000",
      totalCents: "128000000",
      percent: 20
    });

    // 4. With partially_paid settlement 320,000 (retention 64,000 -> payable 256,000) counted as effective settlement
    settlementFindMany.mockResolvedValueOnce([{ amountCents: 32000000n, payableAmountCents: 25600000n }]);
    const paymentWithSettlement = await service.getRiskSummary("u-chair", "payment_request", "pr-fk6");
    expect(paymentWithSettlement.metrics.find((m) => m.key === "cumulative_settled")?.valueCents).toBe("32000000");
    expect(paymentWithSettlement.progress).toMatchObject({
      label: "累计付款占生效结算可付额进度",
      currentCents: "25600000",
      totalCents: "25600000",
      percent: 100
    });
  });

  it("omits duplicate_warning riskFlag across spot_procurement, general_procurement, expense_claim, and restricted payment_request while preserving duplicateRadar and warning level", async () => {
    const dupRadarResult = {
      hasDuplicates: true,
      fileHashMatches: [],
      nearDuplicateMatches: [
        {
          matchKind: "near_duplicate_30d",
          businessType: "spot_procurement_payment",
          businessId: "spp-real-dup",
          businessCode: "LXCG-20261221-099-V1-P001",
          counterpartyName: "五金商行",
          amountCents: "100000",
          statusLabel: "审批中",
          occurredAt: "2026-12-20T00:00:00.000Z",
          daysApart: 1,
          reason: "近 30 天内存在同金额相似单据"
        }
      ]
    };
    const duplicateRadar = { check: jest.fn().mockResolvedValue(dupRadarResult) };
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示范项目" }) },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-1",
          projectId: "proj-1",
          code: "LXCG-20261221-002",
          status: "approved_in_progress",
          applicantUserId: "u-mat",
          handlerUserId: "u-mat",
          supplierNameSnapshot: "五金商行",
          approvedAmountCents: 100000n,
          currentVersionId: "spv-1"
        })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "spv-1",
          applicationNameSnapshot: "零采申请",
          estimatedTotalAmount: null,
          reason: "零采"
        })
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementAttachment: { findMany: jest.fn().mockResolvedValue([{ id: "att-1" }]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "gp-1",
          code: "ZHCG-20261221-001",
          projectId: "proj-1",
          applicantUserId: "u-mat",
          applicantNameSnapshot: "张三",
          companyNameSnapshot: "建工",
          category: "office",
          reason: "综合采购",
          requestedAmountCents: 100000n,
          estimatedAmount: null,
          requestProtocolVersion: 2,
          status: "approval_pending",
          archiveFileId: "file-arch-1"
        })
      },
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "bx-1",
          code: "BX-20261221-001",
          claimType: "reimbursement",
          status: "approval_pending",
          projectId: "proj-1",
          generalProcurementId: null,
          linkedProcurementKind: null,
          applicantUserId: "u-mat",
          handledByUserId: "u-mat",
          applicantNameSnapshot: "张三",
          companyEntityNameSnapshot: "建工",
          reason: "报销",
          requestedAmountCents: 100000n,
          loanOffsetAmountCents: 0n,
          companyPayableAmountCents: 100000n,
          fundedAmountCents: 0n,
          payeeNameSnapshot: "张三",
          payeeAccountNameSnapshot: "张三",
          payeeBankNameSnapshot: "建行",
          payeeBankAccountSnapshot: "62170001"
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      expenseClaimLine: {
        findMany: jest.fn().mockResolvedValue([{ evidenceType: "invoice", receiptCount: 1, noEvidenceReason: null }])
      },
      expenseClaimAttachment: {
        findMany: jest.fn().mockResolvedValue([{ id: "att-bx-1", category: "invoice" }])
      },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-restricted",
          projectId: "proj-1",
          contractId: null,
          contractVersionId: null,
          settlementId: null,
          signedSettlementId: null,
          code: "FK-20261221-001",
          status: "paid",
          sourceType: "settlement",
          requestedAmountCents: 100000n,
          approvedAmountCents: 100000n,
          paidAmountCents: 100000n,
          paymentMatter: "受限付款单"
        })
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([{ id: "inv-1", totalAmountCents: 100000n }]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue({ id: "ai-hist" }), findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "ai-hist", businessId: "pr-restricted" }])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };

    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    for (const [type, id] of [
      ["spot_procurement", "sp-1"],
      ["general_procurement", "gp-1"],
      ["expense_claim", "bx-1"]
    ] as const) {
      const res = await service.getRiskSummary("u-fin", type, id);
      expect(res.riskFlags.map((f) => f.code)).not.toContain("duplicate_warning");
      expect(res.overallRiskLevel).toBe("warning");
      expect(res.duplicateRadar).toEqual(dupRadarResult);
    }

    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] });
    const restrictedRes = await service.getRiskSummary("u-hist-emp", "payment_request", "pr-restricted");
    expect(restrictedRes.riskFlags.map((f) => f.code)).not.toContain("duplicate_warning");
    expect(restrictedRes.overallRiskLevel).toBe("warning");
    expect(restrictedRes.duplicateRadar).toEqual(dupRadarResult);
  });

  it("reproduces Yang Shuai LXCG-20261221-001 (V2 lines=10965, P001 active + P002 withdrawn + P003 draft + returned sibling) without double counting on procurement or payment risk summaries", async () => {
    const p001 = {
      id: "p001",
      projectId: "proj-caohai",
      procurementId: "lxcg-ys",
      status: "approved_pending_payment",
      invalidatedAt: null,
      handlerUserId: "u-ys",
      settlementAmountCents: 1_096_500n,
      companyPaymentAmountCents: 1_096_500n,
      paidAmountCents: 0n,
      merchantNameSnapshot: "云南鸿立鑫有限公司",
      payeeNameSnapshot: "云南鸿立鑫有限公司",
      payeeAccountNameSnapshot: "云南鸿立鑫有限公司",
      payeeBankNameSnapshot: "建设银行",
      payeeBankAccountSnapshot: "622700001111"
    };
    const p002Withdrawn = {
      ...p001,
      id: "p002",
      status: "withdrawn",
      payeeNameSnapshot: "云南鸿立鑫建材有限公司"
    };
    const p003Draft = {
      ...p001,
      id: "p003",
      status: "draft",
      payeeNameSnapshot: "草稿收款方",
      payeeAccountNameSnapshot: "草稿收款方",
      payeeBankNameSnapshot: "工商银行",
      payeeBankAccountSnapshot: "622200003333"
    };
    const p004Returned = {
      ...p001,
      id: "p004",
      status: "returned"
    };
    const allById = new Map([p001, p002Withdrawn, p003Draft, p004Returned].map((p) => [p.id, p]));
    const prisma = {
      spotProcurementPayment: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(allById.get(where.id) ?? null)),
        findMany: jest.fn().mockResolvedValue([p001, p002Withdrawn, p003Draft, p004Returned])
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "lxcg-ys",
          projectId: "proj-caohai",
          code: "LXCG-20261221-001",
          status: "approved_in_progress",
          applicantUserId: "u-ys",
          handlerUserId: "u-ys",
          supplierNameSnapshot: null,
          approvedAmountCents: null,
          currentVersionId: "ver-v2"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "草海西片区排水防洪通道改造工程" }) },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ver-v2",
          applicationNameSnapshot: "杨帅",
          estimatedTotalAmount: null,
          reason: "车家壁箱涵使用止水钢板，橡胶止水带"
        })
      },
      spotProcurementLine: {
        findMany: jest.fn().mockResolvedValue([
          { estimatedAmount: "8931.0000", quantity: "229", estimatedUnitPrice: "39.0000" },
          { estimatedAmount: "2034.0000", quantity: "120", estimatedUnitPrice: "16.9500" }
        ])
      },
      spotProcurementAttachment: { findMany: jest.fn().mockResolvedValue([{ id: "att-1" }]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-caohai"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    // 1) Procurement risk summary: V2 line subtotal = 10,965.00; only P001 counted (excludes withdrawn/draft/returned)
    const procRisk = await service.getRiskSummary("u-ys", "spot_procurement", "lxcg-ys");
    expect(procRisk.amountCents).toBe("1096500");
    expect(procRisk.amountLabel).toBe("预估采购金额");
    expect(procRisk.metrics.find((m) => m.key === "linked_payments")?.valueText).toBe("1 笔");
    expect(procRisk.metrics.find((m) => m.key === "linked_amount")?.valueCents).toBe("1096500");
    expect(procRisk.riskFlags.some((f) => f.code === "over_budget")).toBe(false);
    expect(procRisk.progress).toMatchObject({ currentCents: "1096500", totalCents: "1096500", percent: 100, tone: "default" });

    // 2) Active payment P001 risk summary: exact same 10,965.00, 1 笔
    const payRisk = await service.getRiskSummary("u-ys", "spot_procurement_payment", "p001");
    expect(payRisk.amountCents).toBe("1096500");
    expect(payRisk.metrics.find((m) => m.key === "linked_payments")?.valueText).toBe("1 笔");
    expect(payRisk.metrics.find((m) => m.key === "linked_amount")?.valueCents).toBe("1096500");
    expect(payRisk.riskFlags.some((f) => f.code === "over_budget")).toBe(false);

    // 3) Viewing own draft P003 risk summary: still counts only effective P001 (10,965.00, 1 笔), keeps P003 counterparty
    const draftRisk = await service.getRiskSummary("u-ys", "spot_procurement_payment", "p003");
    expect(draftRisk.metrics.find((m) => m.key === "linked_payments")?.valueText).toBe("1 笔");
    expect(draftRisk.metrics.find((m) => m.key === "linked_amount")?.valueCents).toBe("1096500");
    expect(draftRisk.counterparty?.bankName).toBe("工商银行");
  });

  it("excludes draft claims and multi-procurement merged reimbursements from buildGeneralProcurementRiskSummary totals", async () => {
    const prisma = {
      generalProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "gp-1",
          code: "ZHCG-20261223-001",
          projectId: "proj-1",
          applicantUserId: "u-app",
          applicantNameSnapshot: "综合员",
          companyNameSnapshot: "建工公司",
          category: "office_supplies",
          reason: "办公耗材",
          requestedAmountCents: null,
          estimatedAmount: null,
          lines: [
            { name: "打印纸", estimatedAmount: "600.00" },
            { name: "硒鼓", estimatedAmount: "400.00" }
          ],
          requestProtocolVersion: 2,
          status: "approved_pending_procurement",
          archiveFileId: "arch-1"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示范项目" }) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-active", status: "approval_pending", requestedAmountCents: 100_000n, fundedAmountCents: 0n },
          { id: "c-returned-draft", status: "draft", requestedAmountCents: 100_000n, fundedAmountCents: 0n },
          { id: "c-merged", status: "paid", requestedAmountCents: 300_000n, fundedAmountCents: 300_000n }
        ])
      },
      expenseClaimProcurementLink: {
        findMany: jest.fn().mockResolvedValue([
          { expenseClaimId: "c-merged" },
          { expenseClaimId: "c-merged" }
        ])
      }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    const res = await service.getRiskSummary("u-fin", "general_procurement", "gp-1");
    expect(res.amountCents).toBe("100000");
    expect(res.metrics.find((m) => m.key === "linked_claims")?.valueCents).toBe("100000");
    expect(res.metrics.find((m) => m.key === "linked_funded")?.valueCents).toBe("0");
    expect(res.metrics.find((m) => m.key === "merged_claims")?.valueText).toContain("1 笔");
    expect(res.riskFlags.some((f) => f.code === "over_budget")).toBe(false);
    expect(prisma.expenseClaim.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { notIn: expect.arrayContaining(["draft", "voided", "rejected", "withdrawn", "abandoned"]) }
        })
      })
    );
  });

  it("never reports archive_pending on v2 general_procurement (pending or closed) while keeping v1 approved_pending_archive warning", async () => {
    const makeGpService = (gp: Record<string, unknown>) => {
      const prisma = {
        generalProcurement: { findUnique: jest.fn().mockResolvedValue(gp) },
        project: { findUnique: jest.fn().mockResolvedValue({ name: "老旧小区项目" }) },
        expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaimProcurementLink: { findMany: jest.fn().mockResolvedValue([]) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ projectId: null, position: { key: "finance_director" } }])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const visibility = {
        visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
        effectiveRoleScopes: jest.fn().mockResolvedValue({
          globalRoleKeys: ["finance_director"],
          projectRoleKeys: []
        })
      };
      const duplicateRadar = {
        check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
      };
      return new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);
    };

    const baseGp = {
      id: "gp-v2",
      code: "ZHCG-20261210-001",
      projectId: "proj-1",
      applicantUserId: "u-app",
      applicantNameSnapshot: "程全航",
      companyNameSnapshot: null,
      category: "office_supplies",
      reason: "公牛排插",
      requestedAmountCents: null,
      estimatedAmount: "60.00",
      lines: [],
      archiveFileId: null
    };

    const v2Pending = await makeGpService({
      ...baseGp,
      requestProtocolVersion: 2,
      status: "approved_pending_procurement"
    }).getRiskSummary("u-fin", "general_procurement", "gp-v2");
    expect(v2Pending.riskFlags.some((f) => f.code === "archive_pending")).toBe(false);
    expect(v2Pending.completeness.archiveStatus).toBe("not_required");
    expect(v2Pending.completeness.archiveLabel).not.toContain("待归档");

    const v2Closed = await makeGpService({
      ...baseGp,
      requestProtocolVersion: 2,
      status: "closed"
    }).getRiskSummary("u-fin", "general_procurement", "gp-v2");
    expect(v2Closed.riskFlags.some((f) => f.code === "archive_pending")).toBe(false);
    expect(v2Closed.completeness.archiveStatus).toBe("complete");
    expect(v2Closed.completeness.archiveLabel).toBe("采购已完成（单据齐备）");

    const v1PendingArchive = await makeGpService({
      ...baseGp,
      requestProtocolVersion: 1,
      status: "approved_pending_archive"
    }).getRiskSummary("u-app", "general_procurement", "gp-v2");
    expect(v1PendingArchive.riskFlags.some((f) => f.code === "archive_pending")).toBe(true);
    expect(v1PendingArchive.completeness.archiveStatus).toBe("pending");
  });

  it("includes approved ContractSignedChange, confirmed SignedContractSettlement, proxy payments, historical opening paid, converted temporary advance, and exact decimal line estimation", async () => {
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-auth-1",
          projectId: "proj-1",
          contractId: "c-auth-1",
          contractVersionId: "cv-auth-1",
          settlementId: null,
          signedSettlementId: "ss-1",
          code: "FK-AUTH-001",
          status: "approval_pending",
          sourceType: "signed_settlement",
          requestedAmountCents: 50_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          paymentMatter: "进度付款"
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "权威金额项目" }) },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-auth-1",
          code: "HT-AUTH-1",
          name: "土建合同",
          counterparty: "土建公司"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-auth-1",
          amountCents: 1_000_000n,
          amountLimitType: "capped",
          status: "effective",
          draftData: null
        })
      },
      contractSignedChange: {
        findMany: jest.fn().mockResolvedValue([
          { sequenceNo: 1, effectiveAmountYuan: null, amountDeltaYuan: "2000.00" }
        ])
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ss-1", number: "YSJS-01", confirmationNo: 1n, amountYuan: "4000.00" }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 30_000n }])
      },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "tk-auth-1",
          contractId: "c-auth-1",
          contractVersionId: "cv-auth-1",
          paymentTermsVersionId: "ptv-1",
          takeoverLevel: "A",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: new Date("2026-01-01T00:00:00.000Z"),
          historicalSettledCents: 0n,
          historicalApprovalPendingPaymentCents: 0n,
          historicalApprovedPendingPaymentCents: 0n,
          historicalPaidCents: 100_000n,
          historicalProxyPaidCents: 10_000n,
          historicalAdvancePaidCents: 40_000n,
          historicalAdvanceDeductedCents: 15_000n,
          historicalRetentionWithheldCents: 0n,
          historicalRetentionReleasedCents: 0n,
          otherConfirmedOccupancyCents: 0n
        })
      },
      temporaryContractAdvanceContractConversion: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 25_000n }])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([{ id: "inv-1", totalAmountCents: 50_000n }]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) },
      generalProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "gp-dec",
          code: "ZHCG-DEC",
          projectId: "proj-1",
          applicantUserId: "u-chair",
          applicantNameSnapshot: "测试",
          companyNameSnapshot: null,
          category: "office_supplies",
          reason: "小数单价测试",
          status: "approval_pending",
          requestProtocolVersion: 2,
          requestedAmountCents: null,
          estimatedAmount: null,
          lines: [{ quantity: "3", unitPrice: "19.99" }],
          archiveFileId: null
        })
      },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: ["chairman"],
        projectRoleKeys: []
      })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    const summary = await service.getRiskSummary("u-chair", "payment_request", "pr-auth-1");
    // Contract total: 1,000,000 + 200,000(delta) = 1,200,000
    expect(summary.metrics.find((m) => m.key === "contract_total")?.valueCents).toBe("1200000");
    // Settled: 400,000 from confirmed SignedContractSettlement
    expect(summary.metrics.find((m) => m.key === "cumulative_settled")?.valueCents).toBe("400000");
    // P0-5 Paid: 30,000(proxy) + 100,000(hist paid) + 10,000(hist proxy) + 40,000(full hist adv) + 25,000(temp conv) = 205,000
    expect(summary.metrics.find((m) => m.key === "cumulative_paid")?.valueCents).toBe("205000");
    // Remaining after 50,000 request = 400,000 - (205,000 + 50,000) = 145,000
    expect(summary.metrics.find((m) => m.key === "remaining_after")?.valueCents).toBe("145000");

    // Exact decimal multiplication for general procurement line: 3 * 19.99 = 59.97 => 5997 cents
    const gpSummary = await service.getRiskSummary("u-chair", "general_procurement", "gp-dec");
    expect(gpSummary.amountCents).toBe("5997");
  });

  it("merges historical takeover settled/paid, confirmed signed settlements, proxy payments, and converted temp advances without double-counting takeover mirror settlements", async () => {
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pay-hist-1",
          projectId: "proj-1",
          contractId: "con-hist-1",
          contractVersionId: "cv-hist-1",
          settlementId: null,
          signedSettlementId: "ss-1",
          affiliateContractFactId: null,
          code: "FK-2026-4471",
          status: "approval_pending",
          sourceType: "signed_settlement",
          requestedAmountCents: 600_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null,
          paymentMatter: "主体钢筋进度款"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-hist-1",
            status: "approval_pending",
            requestedAmountCents: 600_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          },
          {
            id: "pay-prev-1",
            status: "paid",
            requestedAmountCents: 400_000n,
            approvedAmountCents: 400_000n,
            paidAmountCents: 400_000n,
            remainingWithdrawnCents: null
          }
        ])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "历史接管项目" }) },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "con-hist-1",
          code: "HT-HIST-001",
          name: "钢筋劳务分包合同",
          counterparty: "瑞恒劳务有限公司"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-hist-1",
          amountCents: 5_000_000n,
          amountLimitType: "fixed",
          status: "effective",
          draftData: null
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          // Mirror row from historical_takeover MUST NOT be double-counted alongside takeover.historicalSettledCents
          {
            id: "set-mirror-1",
            amountCents: 1_500_000n,
            payableAmountCents: 1_500_000n,
            sourceType: "historical_takeover",
            sourceTakeoverId: "tk-1"
          },
          // Regular system settlement
          {
            id: "set-sys-1",
            amountCents: 500_000n,
            payableAmountCents: 500_000n,
            sourceType: "system",
            sourceTakeoverId: null
          }
        ])
      },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([{ amountYuan: "10000.0000" }]) // 1_000_000n cents
      },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "tk-1",
          contractId: "con-hist-1",
          contractVersionId: "cv-hist-1",
          paymentTermsVersionId: "ptv-1",
          takeoverLevel: "FULL",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: new Date("2026-01-01T00:00:00.000Z"),
          historicalSettledCents: 1_500_000n,
          historicalApprovalPendingPaymentCents: 0n,
          historicalApprovedPendingPaymentCents: 0n,
          historicalPaidCents: 1_500_000n,
          historicalProxyPaidCents: 200_000n,
          historicalAdvancePaidCents: 100_000n,
          historicalAdvanceDeductedCents: 0n,
          historicalRetentionWithheldCents: 0n,
          historicalRetentionReleasedCents: 0n,
          otherConfirmedOccupancyCents: 0n
        })
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 150_000n }])
      },
      contractProxyExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      temporaryContractAdvanceContractConversion: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 250_000n }])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([{ id: "inv-1", totalAmountCents: 600_000n }]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: ["finance_director"],
        projectRoleKeys: []
      })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    const result = await service.getRiskSummary("u-fin", "payment_request", "pay-hist-1");
    // cumulativeSettled = 500_000 (sys) + 1_000_000 (signed) + 1_500_000 (historical) = 3_000_000
    expect(result.metrics.find((m) => m.key === "cumulative_settled")?.valueCents).toBe("3000000");
    // historicalPaidTotal = 1_500_000 (paid) + 100_000 (netAdvance) + 200_000 (historicalProxy) = 1_800_000
    // cumulativePaid = 400_000 (sys) + 1_800_000 (hist) + 150_000 (proxy) + 250_000 (tempAdv) = 2_600_000
    const paidMetric = result.metrics.find((m) => m.key === "cumulative_paid");
    expect(paidMetric?.valueCents).toBe("2600000");
    expect(paidMetric?.sublabel).toBe("含历史期初 ¥18,000.00");
    // remainingAfter = 3_000_000 - (2_600_000 + 600_000) = -200_000 -> triggers over_budget!
    expect(result.metrics.find((m) => m.key === "remaining_after")?.valueCents).toBe("-200000");
    expect(result.riskFlags.some((f) => f.code === "over_budget" && f.level === "danger")).toBe(true);
    expect(result.overallRiskLevel).toBe("danger");
  });

  it("includes historical takeover paid sublabel on contract_version risk summary", async () => {
    const prisma = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "cv-1", contractId: "con-1" }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-1",
            versionNo: 1,
            status: "effective",
            firstSubmittedAt: new Date(),
            amountCents: 4_000_000n,
            amountLimitType: "fixed",
            changeType: "initial",
            taxFactStatus: "confirmed",
            draftData: null
          }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "con-1",
          projectId: "proj-1",
          ownerUserId: "u-owner",
          contractTypeKey: "labor",
          code: "HT-2026-010",
          temporaryCode: null,
          name: "劳务合同",
          counterparty: "顺达劳务"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "一号项目" }) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([{ amountYuan: "20000.0000" }]) },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "tk-1",
          contractId: "con-1",
          contractVersionId: "cv-1",
          paymentTermsVersionId: "ptv-1",
          takeoverLevel: "NONE",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: new Date("2026-01-01T00:00:00.000Z"),
          historicalSettledCents: 1_000_000n,
          historicalApprovalPendingPaymentCents: 0n,
          historicalApprovedPendingPaymentCents: 0n,
          historicalPaidCents: 1_500_000n,
          historicalProxyPaidCents: 0n,
          historicalAdvancePaidCents: 300_000n,
          historicalAdvanceDeductedCents: 0n,
          historicalRetentionWithheldCents: 0n,
          historicalRetentionReleasedCents: 0n,
          otherConfirmedOccupancyCents: 0n
        })
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", status: "paid", requestedAmountCents: 200_000n, approvedAmountCents: 200_000n, paidAmountCents: 200_000n, remainingWithdrawnCents: null }]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([{ status: "confirmed" }]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: ["finance_director"],
        projectRoleKeys: []
      })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    const result = await service.getRiskSummary("u-fin", "contract_version", "cv-1");
    expect(result.metrics.find((m) => m.key === "cumulative_settled")?.valueCents).toBe("3000000");
    const paidMetric = result.metrics.find((m) => m.key === "cumulative_paid");
    expect(paidMetric?.valueCents).toBe("1700000");
    expect(paidMetric?.sublabel).toBe("含历史期初 ¥15,000.00");
  });

  it("P0-3: enforces owner-only draft & never-submitted abandoned privacy across all 6 business types plus spot super_admin draft block", async () => {
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };
    const makeService = (prisma: Record<string, unknown>, roleScopes: { globalRoleKeys: string[]; projectRoleKeys: string[] }) => {
      const visibility = {
        visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
        effectiveRoleScopes: jest.fn().mockResolvedValue(roleScopes)
      };
      return new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);
    };

    const financeScopes = { globalRoleKeys: ["finance_accountant"], projectRoleKeys: ["project_manager"] };
    const superAdminScopes = { globalRoleKeys: ["super_admin"], projectRoleKeys: [] };

    for (const privStatus of ["draft", "abandoned"] as const) {
      const prisma = {
        paymentRequest: {
          findUnique: jest.fn().mockResolvedValue({
            id: `pr-${privStatus}`,
            projectId: "proj-1",
            contractId: null,
            contractVersionId: null,
            settlementId: null,
            signedSettlementId: null,
            affiliateContractFactId: null,
            code: `FK-${privStatus}`,
            status: privStatus,
            sourceType: "settlement",
            abandonedByUserId: "u-owner",
            paymentPlanId: null,
            requestedAmountCents: 10_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            paymentMatter: "私有草稿付款"
          })
        },
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: `st-${privStatus}`,
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "v-1",
            preparedByUserId: "u-owner",
            code: `JS-${privStatus}`,
            periodLabel: "2026-12",
            status: privStatus,
            amountCents: 50_000n,
            payableAmountCents: 50_000n,
            paidAmountCents: 0n,
            sourceType: "system",
            sourceTakeoverId: null
          })
        },
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: `plan-${privStatus}`,
            code: `ZJJH-${privStatus}`,
            projectId: "proj-1",
            title: "私密资金计划",
            periodType: "weekly",
            periodStartDate: "2026-12-20",
            periodEndDate: "2026-12-26",
            status: privStatus,
            submissionCount: 0,
            submittedAt: null,
            currentApprovalInstanceId: null,
            ourCompanyTotalCents: 100_000n,
            affiliateTotalCents: 0n,
            itemCount: 0,
            createdByUserId: "u-owner",
            submittedByUserId: null,
            project: { name: "示范项目" },
            items: []
          })
        },
        outboundLoan: {
          findUnique: jest.fn().mockResolvedValue({
            id: `loan-${privStatus}`,
            code: `DWJC-${privStatus}`,
            entryMode: "approval",
            status: privStatus,
            borrowerKind: "external",
            borrowerNameSnapshot: "外部借款人",
            projectId: "proj-1",
            projectNameSnapshot: "示范项目",
            amountYuan: { toString: () => "5000.0000" },
            disbursedYuan: { toString: () => "0.0000" },
            expectedRepayOn: null,
            preferredFundingChannel: "company_bank",
            reason: "私密出借草稿",
            evidenceFileId: null,
            approvalInstanceId: null,
            registrationId: null,
            confirmedAt: null,
            approvedAt: null,
            rejectedAt: null,
            withdrawnAt: null,
            createdByUserId: "u-owner"
          })
        },
        companyTransfer: {
          findUnique: jest.fn().mockResolvedValue({
            id: `ct-${privStatus}`,
            code: `HZ-${privStatus}`,
            kind: "deposit",
            protocolVersion: 2,
            status: privStatus,
            approvalInstanceId: null,
            approvedAt: null,
            sourceCompanyId: "comp-a",
            destinationCompanyId: "comp-b",
            sourceProjectId: "proj-1",
            destinationProjectId: "proj-1",
            sourceAccountLast4: "1111",
            destinationAccountLast4: "2222",
            amountCents: 200_000n,
            reason: "私密互转草稿",
            evidenceFileId: null,
            frozenParties: {},
            requiresParallelRepaymentApproval: false,
            applicantUserId: "u-owner"
          })
        },
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            id: `bx-${privStatus}`,
            code: `BX-${privStatus}`,
            claimType: "reimbursement",
            status: privStatus,
            submittedAt: null,
            approvalInstanceId: null,
            projectId: "proj-1",
            generalProcurementId: null,
            linkedProcurementKind: null,
            applicantUserId: "u-beneficiary",
            handledByUserId: "u-owner",
            applicantNameSnapshot: "同事",
            companyEntityNameSnapshot: "建工",
            reason: "私密报销",
            requestedAmountCents: 8_000n,
            loanOffsetAmountCents: 0n,
            companyPayableAmountCents: 8_000n,
            fundedAmountCents: 0n,
            payeeNameSnapshot: "同事",
            payeeAccountNameSnapshot: "同事",
            payeeBankNameSnapshot: "工行",
            payeeBankAccountSnapshot: "62220001"
          })
        },
        spotProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: `sp-${privStatus}`,
            projectId: "proj-1",
            code: `LX-${privStatus}`,
            status: privStatus,
            applicantUserId: "u-owner",
            handlerUserId: "u-owner",
            supplierNameSnapshot: "五金店",
            approvedAmountCents: 5_000n,
            currentVersionId: `spv-${privStatus}`
          })
        },
        spotProcurementPayment: {
          findUnique: jest.fn().mockResolvedValue({
            id: `spp-${privStatus}`,
            procurementId: `sp-${privStatus}`,
            projectId: "proj-1",
            status: privStatus,
            handlerUserId: "u-owner",
            submittedAt: null
          })
        },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([])
      };

      const finService = makeService(prisma, financeScopes);
      const saService = makeService(prisma, superAdminScopes);

      for (const [bType, bId] of [
        ["payment_request", `pr-${privStatus}`],
        ["settlement", `st-${privStatus}`],
        ["project_fund_plan", `plan-${privStatus}`],
        ["outbound_loan", `loan-${privStatus}`],
        ["company_transfer", `ct-${privStatus}`],
        ["expense_claim", `bx-${privStatus}`],
        ["spot_procurement", `sp-${privStatus}`],
        ["spot_procurement_payment", `spp-${privStatus}`]
      ] as const) {
        await expect(finService.getRiskSummary("u-fin", bType, bId)).rejects.toThrow(ForbiddenException);
        await expect(saService.getRiskSummary("u-sa", bType, bId)).rejects.toThrow(ForbiddenException);
      }

      // Proxy beneficiary on expense_claim draft/never-submitted-abandoned is also denied (handler-only)
      await expect(
        makeService(prisma, { globalRoleKeys: [], projectRoleKeys: ["employee"] }).getRiskSummary(
          "u-beneficiary",
          "expense_claim",
          `bx-${privStatus}`
        )
      ).rejects.toThrow(ForbiddenException);

      // Owners CAN still read their own project_fund_plan, outbound_loan, and company_transfer drafts/abandoned
      const ownerService = makeService(prisma, { globalRoleKeys: [], projectRoleKeys: ["employee"] });
      await expect(ownerService.getRiskSummary("u-owner", "project_fund_plan", `plan-${privStatus}`)).resolves.toMatchObject({
        businessType: "project_fund_plan",
        businessId: `plan-${privStatus}`
      });
      await expect(ownerService.getRiskSummary("u-owner", "outbound_loan", `loan-${privStatus}`)).resolves.toMatchObject({
        businessType: "outbound_loan",
        businessId: `loan-${privStatus}`
      });
      await expect(ownerService.getRiskSummary("u-owner", "company_transfer", `ct-${privStatus}`)).resolves.toMatchObject({
        businessType: "company_transfer",
        businessId: `ct-${privStatus}`
      });
    }
  });

  it("P0-3: blocks project_manager on backfill outbound_loan (D11 global-only) and requires BOTH project finance roles on cross-project company_transfer", async () => {
    const duplicateRadar = { check: jest.fn() };
    const prisma = {
      outboundLoan: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          code: `DWJC-${where.id}`,
          entryMode: where.id === "loan-backfill" ? "backfill" : "approval",
          status: "pending_review",
          borrowerKind: "external",
          borrowerNameSnapshot: "某借款人",
          projectId: "proj-1",
          projectNameSnapshot: "项目一",
          amountYuan: { toString: () => "10000.0000" },
          disbursedYuan: { toString: () => "10000.0000" },
          expectedRepayOn: "2027-01-01",
          preferredFundingChannel: "company_bank",
          reason: "历史补录对外出借",
          evidenceFileId: "file-ev-1",
          approvalInstanceId: null,
          registrationId: "reg-1",
          confirmedAt: null,
          approvedAt: null,
          rejectedAt: null,
          withdrawnAt: null,
          createdByUserId: "u-creator"
        }))
      },
      companyTransfer: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          code: `HZ-${where.id}`,
          kind: "temporary_loan",
          protocolVersion: 2,
          status: "submitted",
          approvalInstanceId: "inst-ct-1",
          approvedAt: null,
          sourceCompanyId: "comp-a",
          destinationCompanyId: "comp-b",
          sourceProjectId: "proj-a",
          destinationProjectId: where.id === "ct-company-dest" ? null : "proj-b",
          sourceAccountLast4: "1111",
          destinationAccountLast4: "9999",
          amountCents: 500_000n,
          reason: "跨项目资金互转",
          evidenceFileId: "file-ev-2",
          frozenParties: { sourceCompany: { name: "公司甲" }, destinationCompany: { name: "公司乙" } },
          requiresParallelRepaymentApproval: false,
          applicantUserId: "u-creator"
        }))
      },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) }
    };

    // 1) Outbound Loan backfill: project_manager on proj-1 is DENIED; approval mode is ALLOWED; global D11 finance_accountant is ALLOWED on backfill
    const pmVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["project_manager"] })
    };
    const pmService = new ApprovalRiskSummaryService(prisma as never, pmVisibility as never, duplicateRadar as never);
    await expect(pmService.getRiskSummary("u-pm", "outbound_loan", "loan-backfill")).rejects.toThrow(ForbiddenException);
    await expect(pmService.getRiskSummary("u-pm", "outbound_loan", "loan-approval")).resolves.toMatchObject({
      businessType: "outbound_loan",
      businessId: "loan-approval"
    });

    const d11Visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_accountant"], projectRoleKeys: [] })
    };
    const d11Service = new ApprovalRiskSummaryService(prisma as never, d11Visibility as never, duplicateRadar as never);
    await expect(d11Service.getRiskSummary("u-fin-global", "outbound_loan", "loan-backfill")).resolves.toMatchObject({
      businessType: "outbound_loan",
      businessId: "loan-backfill"
    });

    // 2) Cross-project company_transfer: finance role on ONLY proj-a (proj-b invisible) -> DENIED
    const oneSideOnlyVis = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-a"]),
      effectiveRoleScopes: jest.fn().mockImplementation(async (_u: string, pid: string) =>
        pid === "proj-a"
          ? { globalRoleKeys: [], projectRoleKeys: ["finance_director"] }
          : { globalRoleKeys: [], projectRoleKeys: [] }
      )
    };
    const oneSideService = new ApprovalRiskSummaryService(prisma as never, oneSideOnlyVis as never, duplicateRadar as never);
    await expect(oneSideService.getRiskSummary("u-fin-a", "company_transfer", "ct-cross")).rejects.toThrow(ForbiddenException);

    // 3) Cross-project company_transfer: finance on proj-a + employee on proj-b (both projects visible!) -> DENIED
    const mismatchedRolesVis = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-a", "proj-b"]),
      effectiveRoleScopes: jest.fn().mockImplementation(async (_u: string, pid: string) =>
        pid === "proj-a"
          ? { globalRoleKeys: [], projectRoleKeys: ["finance_director"] }
          : { globalRoleKeys: [], projectRoleKeys: ["employee"] }
      )
    };
    const mismatchedService = new ApprovalRiskSummaryService(prisma as never, mismatchedRolesVis as never, duplicateRadar as never);
    await expect(mismatchedService.getRiskSummary("u-fin-a-emp-b", "company_transfer", "ct-cross")).rejects.toThrow(ForbiddenException);

    // 4) Project-to-company transfer (destinationProjectId === null): project finance alone -> DENIED
    await expect(oneSideService.getRiskSummary("u-fin-a", "company_transfer", "ct-company-dest")).rejects.toThrow(ForbiddenException);

    // 5) Project finance role on BOTH proj-a AND proj-b -> ALLOWED
    const bothSidesFinVis = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-a", "proj-b"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["finance_accountant"] })
    };
    const bothSidesService = new ApprovalRiskSummaryService(prisma as never, bothSidesFinVis as never, duplicateRadar as never);
    await expect(bothSidesService.getRiskSummary("u-fin-both", "company_transfer", "ct-cross")).resolves.toMatchObject({
      businessType: "company_transfer",
      businessId: "ct-cross"
    });
  });

  it("P2 (#98): blocks non-owner/non-contract_director readers on returned-editable contract drafts (status='draft' with firstSubmittedAt != null)", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-ret-draft",
          projectId: "proj-1",
          ownerUserId: "u-owner",
          contractTypeKey: "subcontract_labor",
          code: "HT-2026-RET",
          temporaryCode: null,
          name: "退回编辑合同",
          counterparty: "甲劳务公司"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "v-ret-draft", contractId: "c-ret-draft" }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-ret-draft",
            versionNo: 1,
            status: "draft",
            firstSubmittedAt: new Date("2026-12-01T00:00:00.000Z"),
            amountCents: 5000000n,
            amountLimitType: "capped",
            changeType: "initial",
            taxFactStatus: "pending",
            draftData: {}
          }
        ])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示范项目" }) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const duplicateRadar = { check: jest.fn() };

    const finVis = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };
    const finService = new ApprovalRiskSummaryService(prisma as never, finVis as never, duplicateRadar as never);
    await expect(finService.getRiskSummary("u-fin", "contract", "c-ret-draft")).rejects.toThrow(ForbiddenException);
    await expect(finService.getRiskSummary("u-fin", "contract_version", "v-ret-draft")).rejects.toThrow(ForbiddenException);

    // contract_director still retains documented supervision exception on ordinary contract drafts
    const cdVis = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["contract_director"], projectRoleKeys: [] })
    };
    const cdService = new ApprovalRiskSummaryService(prisma as never, cdVis as never, duplicateRadar as never);
    await expect(cdService.getRiskSummary("u-cd", "contract_version", "v-ret-draft")).resolves.toMatchObject({
      businessType: "contract",
      businessId: "c-ret-draft"
    });
  });

  it("P0-6: nets same-number SignedContractSettlement red-offset (+100k / -100k = 0) while keeping legacy Settlement mirror dedup", async () => {
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-red-1",
          projectId: "proj-1",
          contractId: "c-red-1",
          contractVersionId: "cv-red-1",
          settlementId: null,
          signedSettlementId: "scs-neg",
          affiliateContractFactId: null,
          code: "FK-RED-001",
          status: "approval_pending",
          sourceType: "signed_settlement",
          requestedAmountCents: 10_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null,
          paymentMatter: "红冲测试付款"
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-red-1",
          code: "HT-RED-01",
          name: "红冲风险摘要合同",
          counterparty: "测试乙方",
          contractTypeKey: "labor_subcontract",
          source: "system"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-red-1",
          contractId: "c-red-1",
          versionNo: 1,
          amountCents: 50_000_000n,
          amountYuan: null,
          amountLimitType: "capped",
          numericProtocolVersion: 1,
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "甲公司"
        })
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-leg-1",
            code: "JS-MIRROR-01",
            amountCents: 500_000n,
            payableAmountCents: 500_000n,
            sourceType: "system",
            sourceTakeoverId: null
          }
        ])
      },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "scs-mirror", number: "JS-MIRROR-01", confirmationNo: 1n, amountYuan: "5000.0000" },
          { id: "scs-pos", number: "YSJS-SAME-1", confirmationNo: 2n, amountYuan: "100000.0000" },
          { id: "scs-neg", number: "YSJS-SAME-1", confirmationNo: 3n, amountYuan: "-100000.0000" }
        ])
      },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: ["chairman"],
        projectRoleKeys: []
      })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    // 500,000 (legacy JS-MIRROR-01; mirror scs-mirror skipped) + 10,000,000 - 10,000,000 (same-number red-offset) = 500,000
    const summaryWithMirror = await service.getRiskSummary("u-chair", "payment_request", "pr-red-1");
    expect(summaryWithMirror.metrics.find((m) => m.key === "cumulative_settled")?.valueCents).toBe("500000");

    // Pure same-number red-offset without legacy settlement nets strictly to 0
    prisma.settlement.findMany.mockResolvedValue([]);
    prisma.signedContractSettlement.findMany.mockResolvedValue([
      { id: "scs-pos", number: "YSJS-SAME-1", confirmationNo: 2n, amountYuan: "100000.0000" },
      { id: "scs-neg", number: "YSJS-SAME-1", confirmationNo: 3n, amountYuan: "-100000.0000" }
    ]);
    const summaryNetZero = await service.getRiskSummary("u-chair", "payment_request", "pr-red-1");
    expect(summaryNetZero.metrics.find((m) => m.key === "cumulative_settled")?.valueCents).toBe("0");
  });

  it("P1-E: loads affiliate contract financial totals for off-book payments, deducts SignedContractSettlement retention, checks spot procurement linked ExpenseClaims, and reads V2 amountYuan with baseVersionId filtering", async () => {
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: ["chairman"],
        projectRoleKeys: []
      })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };

    // (1) Affiliate off-book payment: settled ¥600,000, retention ¥30,000 -> payable ¥570,000, actualPaid ¥400,000, proxyPaid ¥50,000, sibling inFlight ¥100,000, current ¥50,000 -> projected ¥600,000 > ¥570,000 => over_budget, NO false prepayment_over_30pct!
    const affiliatePrisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-aff-1",
          projectId: "proj-1",
          contractId: null,
          contractVersionId: null,
          settlementId: null,
          signedSettlementId: "scs-aff-1",
          affiliateContractFactId: "af-orig-1",
          affiliateContractLedgerId: "af-ledger-1",
          code: "FK-AFF-01",
          status: "approval_pending",
          sourceType: "signed_settlement",
          requestedAmountCents: 50_000_00n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null,
          paymentMatter: "表外结算付款"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            status: "approved_pending_payment",
            requestedAmountCents: 100_000_00n,
            approvedAmountCents: 100_000_00n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          }
        ])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
      projectAffiliateContractFact: {
        findUnique: jest.fn().mockResolvedValue({
          ledgerId: "af-ledger-1",
          externalContractReference: "BW-001",
          counterpartyName: "表外分包商",
          counterpartyVersionId: null,
          amountCents: 1_000_000_00n,
          amountNature: "fixed",
          affiliateNameSnapshot: "施工企业甲"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "af-orig-1",
            projectId: "proj-1",
            ledgerId: "af-ledger-1",
            entryKind: "original",
            contractType: "labor_subcontract",
            externalContractReference: "BW-001",
            counterpartyName: "表外分包商",
            affiliateNameSnapshot: "施工企业甲",
            sourceMode: "external_application",
            amountNature: "fixed",
            amountCents: 1_000_000_00n,
            effectDirection: "increase"
          }
        ])
      },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "scs-aff-1",
            number: "BWJS-01",
            amountYuan: "600000.0000",
            retentionWithheldYuan: "30000.0000",
            retentionReleasedYuan: "0.0000",
            payableAmountYuan: "570000.0000",
            confirmationNo: 1n,
            reviewedAt: new Date("2026-12-01T00:00:00.000Z")
          }
        ])
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 400_000_00n, effectDirection: "increase" }
        ])
      },
      contractProxyExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            entryKind: "payment",
            amountCents: 50_000_00n,
            sourceRef: "affiliate:af-ledger-1",
            frozenSource: {}
          }
        ])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const affRisk = await new ApprovalRiskSummaryService(
      affiliatePrisma as never,
      visibility as never,
      duplicateRadar as never
    ).getRiskSummary("u-chair", "payment_request", "pr-aff-1");
    expect(affRisk.metrics.find((m) => m.key === "cumulative_settled")?.valueCents).toBe("60000000");
    expect(affRisk.metrics.find((m) => m.key === "retention_withheld")?.valueCents).toBe("3000000");
    expect(affRisk.metrics.find((m) => m.key === "cumulative_paid")?.valueCents).toBe("45000000");
    expect(affRisk.metrics.find((m) => m.key === "in_flight")?.valueCents).toBe("10000000");
    expect(affRisk.metrics.find((m) => m.key === "remaining_after")?.valueCents).toBe("-3000000");
    expect(affRisk.riskFlags.map((f) => f.code)).toContain("over_budget");
    expect(affRisk.riskFlags.map((f) => f.code)).not.toContain("prepayment_over_30pct");

    // (2) V2 contract payment + SignedContractSettlement retention + baseVersionId isolation
    const v2Prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-v2-1",
          projectId: "proj-1",
          contractId: "c-v2",
          contractVersionId: "cv-v2",
          settlementId: null,
          signedSettlementId: "scs-ret-1",
          affiliateContractFactId: null,
          affiliateContractLedgerId: null,
          code: "FK-V2-01",
          status: "approval_pending",
          sourceType: "signed_settlement",
          requestedAmountCents: 95_000_00n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null,
          paymentMatter: "V2 结算付款"
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-v2",
          code: "HT-V2-01",
          name: "V2直签合同",
          counterparty: "乙公司",
          contractTypeKey: "labor_subcontract",
          source: "system"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-v2",
          contractId: "c-v2",
          versionNo: 2,
          status: "effective",
          numericProtocolVersion: 2,
          amountCents: 0n,
          amountYuan: "300000.0000",
          amountLimitType: "capped",
          draftData: {}
        })
      },
      contractSignedChange: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: { baseVersionId?: string } }) =>
          where.baseVersionId === "cv-v2"
            ? [{ sequenceNo: 1, effectiveAmountYuan: "350000.0000", amountDeltaYuan: "50000.0000" }]
            : [{ sequenceNo: 1, effectiveAmountYuan: "50000.0000", amountDeltaYuan: "-50000.0000" }]
        )
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "scs-ret-1",
            number: "YSJS-RET-1",
            confirmationNo: 1n,
            amountYuan: "100000.0000",
            retentionWithheldYuan: "10000.0000",
            retentionReleasedYuan: "0.0000",
            payableAmountYuan: "90000.0000"
          }
        ])
      },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const v2PayRisk = await new ApprovalRiskSummaryService(
      v2Prisma as never,
      visibility as never,
      duplicateRadar as never
    ).getRiskSummary("u-chair", "payment_request", "pr-v2-1");
    expect(v2PayRisk.metrics.find((m) => m.key === "contract_total")?.valueCents).toBe("35000000");
    expect(v2PayRisk.metrics.find((m) => m.key === "retention_withheld")?.valueCents).toBe("1000000");
    // Payable cap = 90,000, requested = 95,000 => remaining = -5,000 => over_budget!
    expect(v2PayRisk.metrics.find((m) => m.key === "remaining_after")?.valueCents).toBe("-500000");
    expect(v2PayRisk.riskFlags.map((f) => f.code)).toContain("over_budget");

    // (2b) Contract & Settlement risk summaries also read V2 amountYuan + isolate baseVersionId
    const v2ContractSettlementPrisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-v2",
          projectId: "proj-1",
          ownerUserId: "u-owner",
          contractTypeKey: "labor_subcontract",
          code: "HT-V2-01",
          temporaryCode: null,
          name: "V2直签合同",
          counterparty: "乙公司"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-v2",
          contractId: "c-v2",
          amountCents: 0n,
          amountYuan: "300000.0000",
          numericProtocolVersion: 2,
          amountLimitType: "capped"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-v2",
            versionNo: 2,
            status: "effective",
            firstSubmittedAt: new Date("2026-12-01T00:00:00.000Z"),
            amountCents: 0n,
            amountYuan: "300000.0000",
            numericProtocolVersion: 2,
            amountLimitType: "capped",
            changeType: "change",
            taxFactStatus: "confirmed",
            draftData: {}
          },
          {
            id: "cv-v1",
            versionNo: 1,
            status: "superseded",
            firstSubmittedAt: new Date("2026-11-01T00:00:00.000Z"),
            amountCents: 0n,
            amountYuan: "200000.0000",
            numericProtocolVersion: 2,
            amountLimitType: "capped",
            changeType: "initial",
            taxFactStatus: "confirmed",
            draftData: {}
          }
        ])
      },
      contractSignedChange: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: { baseVersionId?: string } }) =>
          where.baseVersionId === "cv-v2"
            ? [{ sequenceNo: 1, effectiveAmountYuan: "350000.0000", amountDeltaYuan: "50000.0000" }]
            : [{ sequenceNo: 1, effectiveAmountYuan: "150000.0000", amountDeltaYuan: "-50000.0000" }]
        )
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示范项目" }) },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "set-v2-1",
          projectId: "proj-1",
          contractId: "c-v2",
          contractVersionId: "cv-v2",
          preparedByUserId: "u-owner",
          code: "JS-V2-01",
          periodLabel: "第1期",
          status: "in_approval",
          amountCents: 100_000_00n,
          payableAmountCents: 100_000_00n,
          paidAmountCents: 0n,
          sourceType: "system",
          sourceTakeoverId: null
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlementSignedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) }
    };
    const v2ContractRisk = await new ApprovalRiskSummaryService(
      v2ContractSettlementPrisma as never,
      visibility as never,
      duplicateRadar as never
    ).getRiskSummary("u-chair", "contract", "c-v2");
    expect(v2ContractRisk.amountCents).toBe("35000000");
    // V2 (300,000) - V1 (200,000) = +100,000 (+50% => major_increase)
    expect(v2ContractRisk.metrics.find((m) => m.key === "version_delta")?.valueCents).toBe("10000000");
    expect(v2ContractRisk.riskFlags.map((f) => f.code)).toContain("major_increase");

    const v2SettlementRisk = await new ApprovalRiskSummaryService(
      v2ContractSettlementPrisma as never,
      visibility as never,
      duplicateRadar as never
    ).getRiskSummary("u-chair", "settlement", "set-v2-1");
    expect(v2SettlementRisk.metrics.find((m) => m.key === "contract_total")?.valueCents).toBe("35000000");
    expect(v2SettlementRisk.riskFlags.map((f) => f.code)).not.toContain("over_contract_cap");

    // (3) Spot procurement risk summary includes linked single ExpenseClaim + surfaces merged claims
    const spotPrisma = {
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-claim-1",
          projectId: "proj-1",
          code: "LXCG-2026-01",
          status: "approved",
          applicantUserId: "u-app",
          handlerUserId: "u-app",
          supplierNameSnapshot: "五金商行",
          approvedAmountCents: 100_000n,
          currentVersionId: "spv-1"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示范项目" }) },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "spv-1",
          applicationNameSnapshot: "零星五金采购",
          estimatedTotalAmount: "1000.0000",
          reason: "现场耗材"
        })
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementAttachment: { findMany: jest.fn().mockResolvedValue([{ id: "att-1" }]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ec-single", status: "approved_pending_payment", requestedAmountCents: 120_000n, fundedAmountCents: 60_000n },
          { id: "ec-merged", status: "paid", requestedAmountCents: 500_000n, fundedAmountCents: 500_000n }
        ])
      },
      expenseClaimProcurementLink: {
        findMany: jest.fn().mockResolvedValue([
          { expenseClaimId: "ec-single" },
          { expenseClaimId: "ec-merged" },
          { expenseClaimId: "ec-merged" }
        ])
      }
    };
    const spotRisk = await new ApprovalRiskSummaryService(
      spotPrisma as never,
      visibility as never,
      duplicateRadar as never
    ).getRiskSummary("u-chair", "spot_procurement", "sp-claim-1");
    expect(spotRisk.metrics.find((m) => m.key === "linked_payments")?.valueText).toBe("1 笔");
    expect(spotRisk.metrics.find((m) => m.key === "linked_amount")?.valueCents).toBe("120000");
    expect(spotRisk.metrics.find((m) => m.key === "paid_amount")?.valueCents).toBe("60000");
    expect(spotRisk.metrics.find((m) => m.key === "merged_claims")?.valueText).toContain("1 笔");
    expect(spotRisk.riskFlags.map((f) => f.code)).toContain("over_budget");
  });
});
