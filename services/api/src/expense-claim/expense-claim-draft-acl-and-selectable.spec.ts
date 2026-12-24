import { NotFoundException } from "@nestjs/common";
import { ExpenseClaimService } from "./expense-claim.service";

describe("ExpenseClaim strict draft ACL (proxy + no super_admin bypass) & Decision C selectableAdvanceProcurements", () => {
  function makeService(overrides?: {
    claim?: Record<string, unknown> | null;
    isSuperAdmin?: boolean;
    roles?: string[];
  }) {
    const queryRawCalls: string[] = [];
    const tx = {
      expenseClaim: {
        findFirst: jest.fn().mockResolvedValue(overrides?.claim ?? null),
        findMany: jest.fn().mockResolvedValue([])
      },
      expenseClaimLine: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimProcurementLink: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimEntrySnapshot: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      expenseLoanOffsetReservation: { findMany: jest.fn().mockResolvedValue([]) },
      employeeProjectLoanEntry: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", code: "P1", name: "项目一" }), findMany: jest.fn().mockResolvedValue([]) },
      companyEntity: { findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "actor-1", name: "测试人", isActive: true }),
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue(
          (overrides?.isSuperAdmin ? ["super_admin"] : overrides?.roles ?? []).map((key) => ({
            projectId: null,
            position: { key }
          }))
        ),
        findFirst: jest.fn().mockResolvedValue(
          overrides?.isSuperAdmin ? { id: "up-sa" } : null
        )
      },
      position: {
        findUnique: jest.fn().mockResolvedValue({ id: "pos-sa", key: "super_admin" }),
        findMany: jest.fn().mockResolvedValue(
          (overrides?.isSuperAdmin ? ["super_admin"] : overrides?.roles ?? []).map((key) => ({ key }))
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      projectRosterMember: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockImplementation(async (sql: { strings?: readonly string[] }) => {
        queryRawCalls.push((sql?.strings ?? []).join("?"));
        return [];
      })
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      businessProjectIdsInTransaction: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
        globalRoleKeys: overrides?.isSuperAdmin ? ["super_admin"] : overrides?.roles ?? [],
        projectRoleKeys: []
      })
    };
    const service = new ExpenseClaimService(
      tx as never,
      {} as never,
      {} as never,
      undefined,
      visibility as never
    );
    return { service, tx, queryRawCalls };
  }

  it("enforces strict handledByUserId-only visibility on proxy draft in getMine() and allows actual applicant after submission", async () => {
    const proxyDraft = {
      id: "claim-proxy-draft",
      code: "BX-20261224-001",
      claimType: "reimbursement",
      incidentalExpenseCategory: null,
      status: "draft",
      projectId: "proj-1",
      generalProcurementId: null,
      spotProcurementId: null,
      linkedProcurementKind: null,
      actualPurchaseBatchId: null,
      applicantUserId: "emp-actual",
      handledByUserId: "comp-proxy",
      companyEntityId: null,
      companyEntityNameSnapshot: null,
      costBearingCompanySpecified: false,
      costBearingCompanyEntityId: null,
      approvalInstanceId: null,
      paymentSubject: "pending",
      paymentSubjectCompanyEntityId: null,
      paymentSubjectNameSnapshot: null,
      paymentSubjectAdjustmentReason: null,
      paymentSubjectAdjustedAt: null,
      paymentSubjectAdjustedByUserId: null,
      paymentSubjectAdjustedByRoleKey: null,
      loanFundingChannel: null,
      loanFundingChannelAdjustmentReason: null,
      loanFundingChannelAdjustedAt: null,
      loanFundingChannelAdjustedByUserId: null,
      loanFundingChannelAdjustedByRoleKey: null,
      applicantNameSnapshot: "实际员工",
      applicantPhoneSnapshot: null,
      handledByNameSnapshot: "代填综合员",
      proxyReason: "综合部代填",
      factWitnessUserId: null,
      factWitnessNameSnapshot: null,
      reason: "差旅费",
      requestedAmountCents: 10000n,
      requestedAmountYuan: null,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 10000n,
      fundedAmountCents: 0n,
      paymentMethod: null,
      payeeNameSnapshot: "实际员工",
      payeeAccountNameSnapshot: null,
      payeeBankNameSnapshot: null,
      payeeBankAccountSnapshot: null,
      loanExpectedClearanceAt: null,
      submittedAt: null,
      approvedAt: null,
      voidedAt: null,
      updatedAt: new Date("2026-12-24T01:00:00.000Z")
    };

    // Actual applicant CANNOT read proxy draft before submission
    const applicantHarness = makeService({ claim: proxyDraft });
    await expect(applicantHarness.service.getMine("claim-proxy-draft", "emp-actual")).rejects.toThrow(NotFoundException);

    // super_admin CANNOT read others' draft (exemption removed)
    const saHarness = makeService({ claim: proxyDraft, isSuperAdmin: true });
    await expect(saHarness.service.getMine("claim-proxy-draft", "sa-user")).rejects.toThrow(NotFoundException);

    // Direct general-procurement payment draft also blocked for chairman/finance (L1430 bug fixed)
    const gpDirectDraft = {
      ...proxyDraft,
      claimType: "incidental_expense",
      generalProcurementId: "gp-1"
    };
    const chairmanHarness = makeService({ claim: gpDirectDraft, roles: ["chairman"] });
    await expect(chairmanHarness.service.getMine("claim-proxy-draft", "chairman-1")).rejects.toThrow(NotFoundException);

    // Once submitted, actual applicant CAN read normally
    const submittedClaim = {
      ...proxyDraft,
      status: "approval_pending",
      submittedAt: new Date("2026-12-24T02:00:00.000Z")
    };
    const submittedHarness = makeService({ claim: submittedClaim });
    const detail = await submittedHarness.service.getMine("claim-proxy-draft", "emp-actual");
    expect(detail.id).toBe("claim-proxy-draft");
  });

  it("removes super_admin draft exemption in expenseLedgerRows and restricts drafts strictly to handledByUserId", async () => {
    const { service, tx } = makeService({ isSuperAdmin: true });
    await service.listLedger("sa-user", { view: "drafts" });
    expect(tx.expenseClaim.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            {
              OR: [
                { status: { not: "draft" } },
                { handledByUserId: "sa-user" }
              ]
            }
          ])
        })
      })
    );
  });

  it("selectableAdvanceProcurements does not exclude open procurements that already have direct payments or other reimbursements", async () => {
    const { service, queryRawCalls } = makeService({ roles: ["comprehensive_staff"] });
    await service.selectableAdvanceProcurements("comp-1", { projectId: "proj-1" });
    expect(queryRawCalls.length).toBe(2);
    const [gpSql, spSql] = queryRawCalls;
    // GP occupied query keeps ActualPurchaseBatch mutex, removes direct ExpenseClaim & ExpenseClaimProcurementLink mutex
    expect(gpSql).toContain("ActualPurchaseBatch");
    expect(gpSql).not.toContain('ec."generalProcurementId"');
    expect(gpSql).not.toContain("ExpenseClaimProcurementLink");
    // SP occupied query keeps ActualPurchaseBatch / SpotProcurementVersion / SpotProcurementReceipt, removes SpotProcurementPayment & ExpenseClaimProcurementLink mutex
    expect(spSql).toContain("ActualPurchaseBatch");
    expect(spSql).toContain("SpotProcurementVersion");
    expect(spSql).toContain("SpotProcurementReceipt");
    expect(spSql).not.toContain('ec."spotProcurementId"');
    expect(spSql).not.toContain("ExpenseClaimProcurementLink");
    expect(spSql).not.toContain('FROM "SpotProcurementPayment" spp');
  });
});
