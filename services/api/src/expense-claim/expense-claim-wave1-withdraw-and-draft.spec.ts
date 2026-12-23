import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { ExpenseClaimService } from "./expense-claim.service";
import { EditReturnedExpenseClaimDto, WithdrawExpenseClaimDto } from "./dto/returned-expense-claim.dto";

function createWave1Harness(options?: {
  roles?: string[];
  globalRoleKeys?: string[];
  projectRoleKeys?: string[];
  accessibleProjectIds?: string[];
  isComprehensiveProxy?: boolean;
}) {
  const globalRoleKeys = options?.globalRoleKeys ?? options?.roles ?? [];
  const projectRoleKeys = options?.projectRoleKeys ?? [];
  const accessibleProjectIds = options?.accessibleProjectIds ?? ["project-1", "project-2"];
  const isCompProxy = options?.isComprehensiveProxy ?? false;

  const positionRows = [
    ...new Set([
      ...globalRoleKeys,
      ...projectRoleKeys,
      ...(isCompProxy ? ["comprehensive_director"] : [])
    ])
  ].map((key, index) => ({ id: `pos-${index}`, key }));
  const posIdByKey = new Map(positionRows.map((p) => [p.key, p.id]));

  const userPositionRows = [
    ...globalRoleKeys.map((key) => ({ userId: "handler-1", positionId: posIdByKey.get(key)!, projectId: null })),
    ...projectRoleKeys.map((key) => ({ userId: "handler-1", positionId: posIdByKey.get(key)!, projectId: "project-1" })),
    ...(isCompProxy && !globalRoleKeys.includes("comprehensive_director")
      ? [{ userId: "handler-1", positionId: posIdByKey.get("comprehensive_director")!, projectId: null }]
      : [])
  ];

  const tx = {
    companyEntity: {
      findFirst: jest.fn().mockResolvedValue({ id: "company-1", name: "测试公司" }),
      findUnique: jest.fn().mockResolvedValue({ id: "company-1", name: "测试公司" }),
      findMany: jest.fn().mockResolvedValue([{ id: "company-1", name: "测试公司" }])
    },
    projectParticipatingCompany: {
      findFirst: jest.fn().mockResolvedValue({ id: "part-1" }),
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findFirst: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        code: `P-${where.id}`,
        name: `项目-${where.id}`
      })),
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        code: `P-${where.id}`,
        name: `项目-${where.id}`
      }))
    },
    position: { findMany: jest.fn().mockResolvedValue(positionRows) },
    userPosition: { findMany: jest.fn().mockResolvedValue(userPositionRows) },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    projectRosterMember: { findMany: jest.fn().mockResolvedValue(accessibleProjectIds.map((projectId) => ({ projectId }))) },
    user: {
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: `用户-${where.id}`,
        phone: "13800000000",
        isActive: true
      })),
      findMany: jest.fn().mockResolvedValue([])
    },
    expenseClaim: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn()
    },
    expenseClaimLine: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([])
    },
    expenseClaimAttachment: {
      findMany: jest.fn().mockResolvedValue([])
    },
    expenseClaimEntrySnapshot: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null)
    },
    expenseClaimProcurementLink: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      update: jest.fn()
    },
    expenseClaimPaymentExecution: {
      findMany: jest.fn().mockResolvedValue([])
    },
    paymentExecutionRefund: {
      findMany: jest.fn().mockResolvedValue([])
    },
    expenseLoanOffsetReservation: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 })
    },
    employeeProjectLoanAccount: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn()
    },
    employeeProjectLoanEntry: {
      findMany: jest.fn().mockResolvedValue([])
    },
    employeeLoanRepayment: {
      findMany: jest.fn().mockResolvedValue([])
    },
    generalProcurement: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    spotProcurement: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    approvalInstance: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({})
    },
    approvalActionLog: {
      create: jest.fn().mockResolvedValue({ id: "log-1" }),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    auditLog: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null)
    },
    pdfDocument: {
      findFirst: jest.fn().mockResolvedValue(null)
    },
    fileObject: {
      findMany: jest.fn().mockResolvedValue([])
    },
    $queryRaw: jest.fn().mockResolvedValue([{ isActive: true }])
  };

  const prisma = {
    ...tx,
    $transaction: jest.fn((cb: (client: typeof tx) => unknown) => cb(tx))
  };
  const numbering = {
    allocateDaily: jest.fn().mockImplementation(async (_tx: unknown, prefix: string) => `${prefix}-20261223-002`)
  };
  const audit = {
    record: jest.fn().mockResolvedValue({})
  };
  const visibility = {
    businessProjectIdsInTransaction: jest.fn().mockResolvedValue(accessibleProjectIds),
    visibleProjectIds: jest.fn().mockResolvedValue(accessibleProjectIds),
    visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(accessibleProjectIds)
  };
  const service = new ExpenseClaimService(
    prisma as never,
    numbering as never,
    audit as never,
    undefined,
    visibility as never
  );
  return { service, prisma, tx, numbering, audit, visibility };
}

describe("Wave 1 ExpenseClaim withdrawal and full-field draft edit", () => {
  describe("Requirement 1 & 2 & 3: getMine() serialV1 canWithdrawApproval, approvalInstanceId, first-approval window & echo fields", () => {
    const baseClaim = {
      id: "claim-serial-1",
      code: "BX-20261223-001",
      claimType: "reimbursement",
      incidentalExpenseCategory: null,
      status: "approval_pending",
      projectId: null,
      applicantUserId: "employee-1",
      handledByUserId: "handler-1",
      companyEntityId: "company-1",
      companyEntityNameSnapshot: "测试公司",
      costBearingCompanySpecified: false,
      costBearingCompanyEntityId: null,
      approvalInstanceId: "round-serial-1",
      paymentSubject: "company",
      paymentSubjectCompanyEntityId: "company-1",
      paymentSubjectNameSnapshot: "测试公司",
      paymentSubjectAdjustmentReason: null,
      paymentSubjectAdjustedAt: null,
      paymentSubjectAdjustedByUserId: null,
      paymentSubjectAdjustedByRoleKey: null,
      loanFundingChannel: null,
      loanFundingChannelAdjustmentReason: null,
      loanFundingChannelAdjustedAt: null,
      loanFundingChannelAdjustedByUserId: null,
      loanFundingChannelAdjustedByRoleKey: null,
      applicantNameSnapshot: "实际报销人",
      applicantPhoneSnapshot: "13900000000",
      handledByNameSnapshot: "综合经办人",
      proxyReason: "由综合部代办",
      factWitnessUserId: "witness-1",
      factWitnessNameSnapshot: "证明人甲",
      reason: "公司日常办公采购报销",
      requestedAmountCents: 15000n,
      requestedAmountYuan: null,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 15000n,
      fundedAmountCents: 0n,
      paymentMethod: "银行转账",
      payeeNameSnapshot: "实际报销人",
      payeeAccountNameSnapshot: null,
      payeeBankNameSnapshot: null,
      payeeBankAccountSnapshot: null,
      loanExpectedClearanceAt: null,
      submittedAt: new Date("2026-12-23T08:00:00.000Z"),
      approvedAt: null,
      voidedAt: null,
      updatedAt: new Date("2026-12-23T08:00:00.000Z"),
      generalProcurementId: null,
      spotProcurementId: null,
      linkedProcurementKind: null,
      actualPurchaseBatchId: null
    };

    const unsignedSerialInstance = {
      id: "round-serial-1",
      currentNodeIndex: 0,
      applicantUserId: "handler-1",
      frozenNodes: [
        {
          name: "综合部主管",
          mode: "any",
          roleKeys: ["comprehensive_director"],
          approvedRoleKeys: [],
          protocolVersion: 1,
          executionMode: "serial",
          candidatePolicy: "current_role_scope",
          roleScopesByRole: { comprehensive_director: "global" }
        },
        {
          name: "财务主管",
          mode: "any",
          roleKeys: ["finance_director"],
          approvedRoleKeys: [],
          protocolVersion: 1,
          executionMode: "serial",
          candidatePolicy: "current_role_scope",
          roleScopesByRole: { finance_director: "global" }
        }
      ]
    };

    it("returns canWithdrawApproval=true, approval.approvalInstanceId, and draft echo fields for serialV1 before first approval for both handler and actual applicant", async () => {
      const { service, tx } = createWave1Harness();
      tx.expenseClaim.findFirst.mockResolvedValue(baseClaim);
      tx.approvalInstance.findFirst.mockResolvedValue(unsignedSerialInstance);
      tx.approvalActionLog.findFirst.mockResolvedValue(null);
      tx.auditLog.findMany.mockResolvedValue([
        { metadata: { allowGeneralLoanOffset: true, closeProcurementOnApprove: true } }
      ]);

      // Handler view
      const handlerDetail = await service.getMine("claim-serial-1", "handler-1");
      expect(handlerDetail.canWithdrawApproval).toBe(true);
      expect(handlerDetail.approval?.approvalInstanceId).toBe("round-serial-1");
      expect(handlerDetail.approval?.actionableDuties).toBeUndefined();
      expect(handlerDetail.factWitnessUserId).toBe("witness-1");
      expect(handlerDetail.allowGeneralLoanOffset).toBe(true);
      expect(handlerDetail.closeProcurementOnApprove).toBe(true);

      // Actual in-system applicant view on proxy claim
      const applicantDetail = await service.getMine("claim-serial-1", "employee-1");
      expect(applicantDetail.canWithdrawApproval).toBe(true);
      expect(applicantDetail.approval?.approvalInstanceId).toBe("round-serial-1");
    });

    it("returns canWithdrawApproval=false once an approver has approved (via approvedRoleKeys OR ApprovalActionLog)", async () => {
      const { service, tx } = createWave1Harness();
      tx.expenseClaim.findFirst.mockResolvedValue(baseClaim);

      // Case A: node 0 approved in frozenNodes
      tx.approvalInstance.findFirst.mockResolvedValue({
        ...unsignedSerialInstance,
        currentNodeIndex: 1,
        frozenNodes: [
          { ...unsignedSerialInstance.frozenNodes[0], approvedRoleKeys: ["comprehensive_director"] },
          unsignedSerialInstance.frozenNodes[1]
        ]
      });
      tx.approvalActionLog.findFirst.mockResolvedValue(null);
      const afterNodeApprove = await service.getMine("claim-serial-1", "handler-1");
      expect(afterNodeApprove.canWithdrawApproval).toBe(false);

      // Case B: node 1 returned to previous node 0 (approvedRoleKeys cleared & currentNodeIndex=0),
      // but ApprovalActionLog still records an earlier approve in this round
      tx.approvalInstance.findFirst.mockResolvedValue(unsignedSerialInstance);
      tx.approvalActionLog.findFirst.mockResolvedValue({ id: "approve-log-1" });
      const afterReturnToPrev = await service.getMine("claim-serial-1", "employee-1");
      expect(afterReturnToPrev.canWithdrawApproval).toBe(false);
    });

    it("keeps draft edit permission on original handler after actual applicant withdraws proxy claim", async () => {
      const { service, tx } = createWave1Harness();
      const draftAfterWithdraw = {
        ...baseClaim,
        status: "draft",
        approvalInstanceId: null
      };
      tx.expenseClaim.findFirst.mockResolvedValue(draftAfterWithdraw);

      const applicantView = await service.getMine("claim-serial-1", "employee-1");
      expect(applicantView.canEditReturnedDraft).toBe(false);
      expect(applicantView.canWithdrawApproval).toBe(false);

      const handlerView = await service.getMine("claim-serial-1", "handler-1");
      expect(handlerView.canEditReturnedDraft).toBe(true);
    });
  });

  describe("Requirement 2 & 3 & 4: withdrawApproval() dual permission, first-approval gate, and immediate procurement link release", () => {
    const gpId = "11111111-1111-4111-8111-111111111111";

    it("allows actual in-system applicant to withdraw a proxy serialV1 claim, releases procurement links in safe DB order, and resets closeProcurementOnApprove", async () => {
      const events: string[] = [];
      const { service, tx, audit } = createWave1Harness();
      const claim = {
        id: "claim-proxy-1",
        code: "BX-20261223-010",
        claimType: "reimbursement",
        status: "approval_pending",
        projectId: "project-1",
        approvalInstanceId: "round-1",
        handledByUserId: "handler-1",
        applicantUserId: "employee-1",
        fundedAmountCents: 0n,
        approvedAt: null,
        voidedAt: null,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: "general",
        actualPurchaseBatchId: null
      };
      const round = {
        id: "round-1",
        currentNodeIndex: 0,
        applicantUserId: "handler-1",
        frozenNodes: [
          { roleKeys: ["project_manager"], mode: "any", approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
        ]
      };
      tx.expenseClaim.findUnique.mockResolvedValue(claim);
      tx.expenseClaimProcurementLink.findMany.mockResolvedValue([
        { id: "lnk-1", procurementKind: "general", generalProcurementId: gpId, spotProcurementId: null, sortOrder: 1 }
      ]);
      tx.auditLog.findMany.mockResolvedValue([
        { metadata: { allowGeneralLoanOffset: true, closeProcurementOnApprove: true } }
      ]);
      tx.$queryRaw.mockImplementation(async (query: { sql: string }) => {
        if (query.sql.includes('"ApprovalInstance"')) return [round];
        if (query.sql.includes('"User"')) return [{ isActive: true }];
        return [claim];
      });
      tx.expenseClaim.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        if (data.status === "draft") events.push("reopen_claim_draft");
        if (data.linkedProcurementKind === null) events.push("clear_linked_procurement_kind");
        return { ...claim, ...data };
      });
      tx.expenseClaimProcurementLink.updateMany.mockImplementation(async () => {
        events.push("release_procurement_links");
        return { count: 1 };
      });

      const result = await service.withdrawApproval("claim-proxy-1", "employee-1", "round-1", "先退回改采购单");
      expect(result).toEqual({ id: "claim-proxy-1", status: "draft" });
      // Safe DB trigger order: reopen to draft -> release links (isActive=false) -> clear linkedProcurementKind=null
      expect(events).toEqual([
        "reopen_claim_draft",
        "release_procurement_links",
        "clear_linked_procurement_kind"
      ]);
      expect(tx.expenseClaimProcurementLink.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { expenseClaimId: "claim-proxy-1", isActive: true },
          data: expect.objectContaining({
            isActive: false,
            releasedByUserId: "employee-1",
            releaseReason: "withdrawn"
          })
        })
      );
      expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
        data: {
          approvalInstanceId: "round-1",
          action: "withdraw",
          actorUserId: "employee-1",
          comment: "先退回改采购单"
        }
      });
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          actorUserId: "employee-1",
          action: "expense_claim.approval.withdraw",
          metadata: expect.objectContaining({
            approvalInstanceId: "round-1",
            reason: "先退回改采购单",
            withdrawnByApplicant: true,
            releasedProcurementKind: "general",
            releasedProcurementIds: [gpId],
            releasedProcurementLinkCount: 1,
            allowGeneralLoanOffset: true,
            closeProcurementOnApprove: false
          })
        })
      );
    });

    it("rejects withdrawal when ApprovalActionLog already has an approve action in this round, and allows withdrawal again on a new resubmitted round", async () => {
      const { service, tx } = createWave1Harness();
      const claim = {
        id: "claim-re-1",
        claimType: "reimbursement",
        status: "approval_pending",
        projectId: "project-1",
        approvalInstanceId: "round-1",
        handledByUserId: "handler-1",
        applicantUserId: "handler-1",
        fundedAmountCents: 0n,
        approvedAt: null,
        voidedAt: null,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: null,
        actualPurchaseBatchId: null
      };
      const round1 = {
        id: "round-1",
        currentNodeIndex: 0,
        applicantUserId: "handler-1",
        frozenNodes: [
          { roleKeys: ["project_manager"], mode: "any", approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
        ]
      };
      tx.expenseClaim.findUnique.mockResolvedValue(claim);
      tx.$queryRaw.mockImplementation(async (query: { sql: string }) => {
        if (query.sql.includes('"ApprovalInstance"')) return [round1];
        if (query.sql.includes('"User"')) return [{ isActive: true }];
        return [claim];
      });
      tx.approvalActionLog.findFirst.mockResolvedValueOnce({ id: "approve-1" });

      await expect(service.withdrawApproval("claim-re-1", "handler-1", "round-1"))
        .rejects.toThrow(new ConflictException("已有审批人同意，当前不可自行撤回，请联系后续审批人退回"));

      // After resubmit creates a fresh round-2 with no approvals, withdrawal is allowed again
      const claimRound2 = { ...claim, approvalInstanceId: "round-2" };
      const round2 = { ...round1, id: "round-2" };
      tx.expenseClaim.findUnique.mockResolvedValue(claimRound2);
      tx.$queryRaw.mockImplementation(async (query: { sql: string }) => {
        if (query.sql.includes('"ApprovalInstance"')) return [round2];
        if (query.sql.includes('"User"')) return [{ isActive: true }];
        return [claimRound2];
      });
      tx.approvalActionLog.findFirst.mockResolvedValueOnce(null);

      await expect(service.withdrawApproval("claim-re-1", "handler-1", "round-2"))
        .resolves.toEqual({ id: "claim-re-1", status: "draft" });
    });
  });

  describe("Requirement 5: editReturnedDraft() full-field editing for pure & returned drafts", () => {
    const updatedAt = new Date("2026-12-23T09:00:00.000Z");

    it("switches a pure reimbursement draft to loan: allocates new JK code, deletes lines, releases procurement links, and clears mutually exclusive fields", async () => {
      const gpId = "11111111-1111-4111-8111-111111111111";
      const events: string[] = [];
      const { service, tx, numbering, audit } = createWave1Harness();
      const pureReimbDraft = {
        id: "claim-edit-1",
        code: "BX-20261223-001",
        claimType: "reimbursement",
        incidentalExpenseCategory: null,
        status: "draft",
        submittedAt: null, // pure unsubmitted draft!
        approvalInstanceId: null,
        approvedAt: null,
        voidedAt: null,
        projectId: "project-1",
        companyEntityId: "company-1",
        companyEntityNameSnapshot: "测试公司",
        paymentSubject: "company",
        paymentSubjectCompanyEntityId: "company-1",
        paymentSubjectNameSnapshot: "测试公司",
        costBearingCompanySpecified: true,
        costBearingCompanyEntityId: "company-1",
        applicantUserId: "handler-1",
        applicantNameSnapshot: "经办人",
        applicantPhoneSnapshot: "13800000000",
        handledByUserId: "handler-1",
        factWitnessUserId: null,
        factWitnessNameSnapshot: null,
        loanFundingChannel: null,
        loanExpectedClearanceAt: null,
        requestedAmountCents: 20000n,
        requestedAmountYuan: null,
        fundedAmountCents: 0n,
        payeeNameSnapshot: null,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: "general",
        actualPurchaseBatchId: null,
        updatedAt
      };
      tx.expenseClaim.findUnique.mockResolvedValue(pureReimbDraft);
      tx.expenseClaimProcurementLink.findMany.mockResolvedValue([
        { id: "lnk-1", procurementKind: "general", generalProcurementId: gpId, spotProcurementId: null, sortOrder: 1 }
      ]);
      tx.expenseClaimProcurementLink.updateMany.mockImplementation(async () => {
        events.push("release_links");
        return { count: 1 };
      });
      tx.expenseClaim.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        events.push("update_claim");
        return {
          id: "claim-edit-1",
          code: data.code,
          claimType: data.claimType,
          status: "draft",
          updatedAt: new Date("2026-12-23T09:00:01.000Z"),
          requestedAmountCents: data.requestedAmountCents,
          requestedAmountYuan: null
        };
      });

      const res = await service.editReturnedDraft("claim-edit-1", "handler-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        reason: "改为员工暂支备用金",
        claimType: "loan",
        loanFundingChannel: "public_cash",
        loanExpectedClearanceOn: "2027-01-15",
        requestedAmountCents: "50000",
        lines: []
      });

      expect(res).toMatchObject({
        id: "claim-edit-1",
        code: "JK-20261223-002",
        claimType: "loan",
        status: "draft",
        requestedAmountCents: "50000"
      });
      expect(numbering.allocateDaily).toHaveBeenCalledWith(tx, "JK");
      expect(tx.expenseClaimLine.deleteMany).toHaveBeenCalledWith({ where: { expenseClaimId: "claim-edit-1" } });
      expect(events).toEqual(["release_links", "update_claim"]);
      expect(tx.expenseClaim.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            code: "JK-20261223-002",
            claimType: "loan",
            linkedProcurementKind: null,
            paymentSubject: null,
            companyEntityId: null,
            costBearingCompanySpecified: false,
            costBearingCompanyEntityId: null,
            loanFundingChannel: "public_cash",
            loanExpectedClearanceAt: new Date("2027-01-15T00:00:00.000Z")
          })
        })
      );
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "expense_claim.draft.edit_returned",
          metadata: expect.objectContaining({
            previousClaimType: "reimbursement",
            claimType: "loan",
            previousCode: "BX-20261223-001",
            newCode: "JK-20261223-002",
            allowGeneralLoanOffset: false,
            closeProcurementOnApprove: false
          })
        })
      );
    });

    it("switches loan draft to incidental_expense and allocates LXFY code while enforcing category & payeeName", async () => {
      const { service, tx, numbering } = createWave1Harness();
      const loanDraft = {
        id: "claim-loan-1",
        code: "JK-20261223-001",
        claimType: "loan",
        incidentalExpenseCategory: null,
        status: "draft",
        submittedAt: updatedAt,
        approvalInstanceId: null,
        approvedAt: null,
        voidedAt: null,
        projectId: "project-1",
        companyEntityId: null,
        companyEntityNameSnapshot: null,
        paymentSubject: null,
        paymentSubjectCompanyEntityId: null,
        paymentSubjectNameSnapshot: null,
        costBearingCompanySpecified: false,
        costBearingCompanyEntityId: null,
        applicantUserId: "handler-1",
        applicantNameSnapshot: "经办人",
        applicantPhoneSnapshot: null,
        handledByUserId: "handler-1",
        factWitnessUserId: null,
        factWitnessNameSnapshot: null,
        loanFundingChannel: "company",
        loanExpectedClearanceAt: new Date("2027-01-10T00:00:00.000Z"),
        requestedAmountCents: 30000n,
        requestedAmountYuan: null,
        fundedAmountCents: 0n,
        payeeNameSnapshot: null,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: null,
        actualPurchaseBatchId: null,
        updatedAt
      };
      tx.expenseClaim.findUnique.mockResolvedValue(loanDraft);

      // Missing payeeName fails
      await expect(
        service.editReturnedDraft("claim-loan-1", "handler-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "改直付",
          claimType: "incidental_expense",
          incidentalExpenseCategory: "temporary_service"
        })
      ).rejects.toThrow(BadRequestException);

      tx.expenseClaim.update.mockResolvedValue({
        id: "claim-loan-1",
        code: "LXFY-20261223-002",
        claimType: "incidental_expense",
        status: "draft",
        updatedAt: new Date("2026-12-23T09:00:01.000Z"),
        requestedAmountCents: 30000n,
        requestedAmountYuan: null
      });

      const res = await service.editReturnedDraft("claim-loan-1", "handler-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        reason: "改无合同直接付款",
        claimType: "incidental_expense",
        incidentalExpenseCategory: "temporary_service",
        payeeName: "劳务班组张三",
        paymentSubjectKind: "company",
        companyEntityId: "company-1"
      });
      expect(res.code).toBe("LXFY-20261223-002");
      expect(numbering.allocateDaily).toHaveBeenCalledWith(tx, "LXFY");
      expect(tx.expenseClaim.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            code: "LXFY-20261223-002",
            claimType: "incidental_expense",
            incidentalExpenseCategory: "temporary_service",
            payeeNameSnapshot: "劳务班组张三",
            loanFundingChannel: null,
            loanExpectedClearanceAt: null,
            paymentSubject: "company",
            companyEntityId: "company-1"
          })
        })
      );
    });

    it("switches projectId (project -> company daily & unauthorized project check) and updates applicant/factWitness/draftOptions", async () => {
      const gpId = "11111111-1111-4111-8111-111111111111";
      const { service, tx, audit } = createWave1Harness({
        accessibleProjectIds: ["project-1"],
        isComprehensiveProxy: true
      });
      const claim = {
        id: "claim-proj-1",
        code: "BX-20261223-005",
        claimType: "reimbursement",
        incidentalExpenseCategory: null,
        status: "draft",
        submittedAt: null,
        approvalInstanceId: null,
        approvedAt: null,
        voidedAt: null,
        projectId: "project-1",
        companyEntityId: null,
        companyEntityNameSnapshot: null,
        paymentSubject: "pending",
        paymentSubjectCompanyEntityId: null,
        paymentSubjectNameSnapshot: "待确定",
        costBearingCompanySpecified: true,
        costBearingCompanyEntityId: null,
        applicantUserId: "handler-1",
        applicantNameSnapshot: "经办人",
        applicantPhoneSnapshot: "13800000000",
        handledByUserId: "handler-1",
        factWitnessUserId: null,
        factWitnessNameSnapshot: null,
        loanFundingChannel: null,
        loanExpectedClearanceAt: null,
        requestedAmountCents: 12000n,
        requestedAmountYuan: null,
        fundedAmountCents: 0n,
        payeeNameSnapshot: null,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: "general",
        actualPurchaseBatchId: null,
        updatedAt
      };
      tx.expenseClaim.findUnique.mockResolvedValue(claim);
      tx.expenseClaimProcurementLink.findMany.mockResolvedValue([
        { id: "lnk-1", procurementKind: "general", generalProcurementId: gpId, spotProcurementId: null, sortOrder: 1 }
      ]);

      // 1. Unauthorized project fails
      await expect(
        service.editReturnedDraft("claim-proj-1", "handler-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "换无权限项目",
          projectId: "project-forbidden"
        })
      ).rejects.toThrow(ForbiddenException);

      // 2. Switching to company daily (projectId=null) with pending paymentSubject fails
      await expect(
        service.editReturnedDraft("claim-proj-1", "handler-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "切公司日常但仍待确定",
          projectId: null
        })
      ).rejects.toThrow("非项目（公司日常）费用请明确承担主体公司或公共现金");

      // 3. Switching to company daily with explicit company, external applicant, factWitness, and allowGeneralLoanOffset succeeds and auto-releases old project procurement links
      tx.expenseClaim.update.mockResolvedValue({
        id: "claim-proj-1",
        code: "BX-20261223-005",
        claimType: "reimbursement",
        status: "draft",
        updatedAt: new Date("2026-12-23T09:00:05.000Z"),
        requestedAmountCents: 12000n,
        requestedAmountYuan: null
      });
      await service.editReturnedDraft("claim-proj-1", "handler-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        reason: "改为公司日常外部人员报销",
        projectId: null,
        paymentSubjectKind: "company",
        companyEntityId: "company-1",
        applicantUserId: null,
        applicantName: "外部司机老王",
        applicantPhone: "13911112222",
        factWitnessUserId: "witness-2",
        allowGeneralLoanOffset: true
      });

      expect(tx.expenseClaimProcurementLink.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ["lnk-1"] }, isActive: true },
          data: expect.objectContaining({ isActive: false, releaseReason: "draft_removed" })
        })
      );
      expect(tx.expenseClaim.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            projectId: null,
            linkedProcurementKind: null,
            costBearingCompanySpecified: false,
            costBearingCompanyEntityId: null,
            applicantUserId: null,
            applicantNameSnapshot: "外部司机老王",
            applicantPhoneSnapshot: "13911112222",
            proxyReason: "由综合部代办",
            factWitnessUserId: "witness-2",
            factWitnessNameSnapshot: "用户-witness-2",
            paymentSubject: "company",
            companyEntityId: "company-1"
          })
        })
      );
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "expense_claim.draft.edit_returned",
          metadata: expect.objectContaining({
            previousProjectId: "project-1",
            projectId: null,
            allowGeneralLoanOffset: true,
            closeProcurementOnApprove: false
          })
        })
      );
    });

    it("rejects switching claimType or projectId on generalProcurementId direct payment drafts", async () => {
      const { service, tx } = createWave1Harness();
      tx.expenseClaim.findUnique.mockResolvedValue({
        id: "claim-gp-pay",
        code: "LXFY-1",
        claimType: "incidental_expense",
        incidentalExpenseCategory: "procurement_office_supplies",
        status: "draft",
        submittedAt: null,
        approvalInstanceId: null,
        approvedAt: null,
        voidedAt: null,
        projectId: "project-1",
        handledByUserId: "handler-1",
        applicantUserId: "handler-1",
        requestedAmountCents: 10000n,
        fundedAmountCents: 0n,
        generalProcurementId: "11111111-1111-4111-8111-111111111111",
        spotProcurementId: null,
        linkedProcurementKind: null,
        actualPurchaseBatchId: null,
        updatedAt
      });

      await expect(
        service.editReturnedDraft("claim-gp-pay", "handler-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "尝试改类型",
          claimType: "loan"
        })
      ).rejects.toThrow("关联综合采购对公付款单不允许修改业务类型");

      await expect(
        service.editReturnedDraft("claim-gp-pay", "handler-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "尝试改项目",
          projectId: "project-2"
        })
      ).rejects.toThrow("关联综合采购对公付款单不允许修改所属项目");
    });

    it("applies requestedAmountYuan on loan/incidental_expense edits, rejects >2 decimals and mismatched cents", async () => {
      const { service, tx } = createWave1Harness();
      tx.expenseClaim.findUnique.mockResolvedValue({
        id: "claim-loan-yuan",
        code: "JK-1",
        claimType: "loan",
        loanFundingChannel: "company",
        status: "draft",
        submittedAt: null,
        approvalInstanceId: null,
        approvedAt: null,
        voidedAt: null,
        projectId: null,
        handledByUserId: "handler-1",
        applicantUserId: "handler-1",
        requestedAmountCents: 10000n,
        fundedAmountCents: 0n,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: null,
        actualPurchaseBatchId: null,
        updatedAt
      });
      tx.expenseClaim.update.mockImplementation(async (args: { data: { requestedAmountCents?: bigint } }) => ({
        id: "claim-loan-yuan",
        code: "JK-1",
        claimType: "loan",
        status: "draft",
        updatedAt: new Date(updatedAt.getTime() + 1000),
        requestedAmountCents: args.data.requestedAmountCents ?? 10000n,
        requestedAmountYuan: null
      }));

      const saved = await service.editReturnedDraft("claim-loan-yuan", "handler-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        reason: "按元修改借款金额",
        requestedAmountYuan: "234.50"
      });
      expect(saved.requestedAmountCents).toBe("23450");

      await expect(
        service.editReturnedDraft("claim-loan-yuan", "handler-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "四位小数拒绝",
          requestedAmountYuan: "234.5678"
        })
      ).rejects.toThrow("最多保留两位小数");

      await expect(
        service.editReturnedDraft("claim-loan-yuan", "handler-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "元分不一致拒绝",
          requestedAmountYuan: "234.50",
          requestedAmountCents: "23400"
        })
      ).rejects.toThrow("申请金额（元）与申请金额（分）不一致");
    });
  });

  describe("DTO validation", () => {
    it("allows WithdrawExpenseClaimDto with optional reason and EditReturnedExpenseClaimDto with full fields", async () => {
      const withdrawWithoutReason = plainToInstance(WithdrawExpenseClaimDto, {
        approvalInstanceId: "round-1"
      });
      expect(await validate(withdrawWithoutReason)).toHaveLength(0);

      const withdrawWithReason = plainToInstance(WithdrawExpenseClaimDto, {
        approvalInstanceId: "round-1",
        reason: "填写有误需调整"
      });
      expect(await validate(withdrawWithReason)).toHaveLength(0);

      const withdrawWithBlankReason = plainToInstance(WithdrawExpenseClaimDto, {
        approvalInstanceId: "round-1",
        reason: ""
      });
      expect(await validate(withdrawWithBlankReason)).toHaveLength(0);

      const fullEdit = plainToInstance(EditReturnedExpenseClaimDto, {
        expectedUpdatedAt: "2026-12-23T09:00:00.000Z",
        reason: "全字段编辑草稿",
        claimType: "loan",
        projectId: null,
        applicantUserId: null,
        applicantName: "张三",
        applicantPhone: null,
        factWitnessUserId: null,
        loanFundingChannel: "company",
        requestedAmountCents: "10000",
        allowGeneralLoanOffset: false,
        closeProcurementOnApprove: false,
        lines: []
      });
      expect(await validate(fullEdit)).toHaveLength(0);
    });
  });
});
