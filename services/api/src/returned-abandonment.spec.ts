import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ALLOW_SUPER_ADMIN_CLEANUP_KEY } from "./auth/decorators/allow-super-admin-cleanup.decorator";
import { REQUIRED_PROJECT_ACTION_KEY } from "./auth/decorators/require-project-role.decorator";
import { PermissionGuard } from "./auth/guards/permission.guard";
import { projectContractDraftLifecycleViews } from "./contract/contract-draft-lifecycle";
import { ContractSimpleTakeoverService } from "./contract-takeover/contract-simple-takeover.service";
import { ExpenseClaimService } from "./expense-claim/expense-claim.service";
import { GeneralProcurementService } from "./general-procurement/general-procurement.service";
import { rejectedApprovalCorrectionWorkItems } from "./me/rejected-approval-work-items";
import { abandonReturnedRequest } from "./payment/payment-request-approval";
import { SpotProcurementPaymentService } from "./spot-procurement/spot-procurement-payment.service";

function makeContext(request: Record<string, unknown>, handlerName = "handler") {
  return {
    getClass: () => ({ name: "TestController" }),
    getHandler: () => ({ name: handlerName }),
    switchToHttp: () => ({ getRequest: () => request })
  } as never;
}

describe("Batch 2: site-wide returned document abandonment & ended views", () => {
  describe("PermissionGuard admin cleanup & returned spot payment handler", () => {
    it("allows global super_admin on routes marked with @AllowSuperAdminCleanup()", async () => {
      const prisma = {
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) },
        contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractId: "c-1" }) },
        contract: { findUnique: jest.fn().mockResolvedValue({ projectId: "p-1" }) }
      };
      const reflector = {
        getAllAndOverride: jest.fn((key: unknown) => {
          if (key === ALLOW_SUPER_ADMIN_CLEANUP_KEY) return true;
          if (key === REQUIRED_PROJECT_ACTION_KEY) return "contract.draft.delete";
          return undefined;
        })
      };
      const guard = new PermissionGuard(reflector as never, prisma as never);
      await expect(
        guard.canActivate(makeContext({ user: { id: "sa-1" }, params: { contractVersionId: "cv-1" } }))
      ).resolves.toBe(true);
    });

    it("denies global super_admin on routes without @AllowSuperAdminCleanup()", async () => {
      const prisma = {
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) },
        contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractId: "c-1" }) },
        contract: { findUnique: jest.fn().mockResolvedValue({ projectId: "p-1" }) }
      };
      const reflector = {
        getAllAndOverride: jest.fn((key: unknown) => {
          if (key === REQUIRED_PROJECT_ACTION_KEY) return "contract.draft.delete";
          return undefined;
        })
      };
      const guard = new PermissionGuard(reflector as never, prisma as never);
      await expect(
        guard.canActivate(makeContext({ user: { id: "sa-1" }, params: { contractVersionId: "cv-1" } }))
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe("ExpenseClaimService abandonment & ended ledger view", () => {
    function buildExpenseClaimHarness(claimOverrides: Record<string, unknown> = {}, superAdmin = false) {
      const updatedAt = new Date("2026-12-08T10:00:00.000Z");
      const baseClaim = {
        id: "ec-1",
        code: "BX-20261208-001",
        claimType: "reimbursement",
        status: "draft",
        projectId: "p-1",
        actualPurchaseBatchId: null,
        generalProcurementId: null,
        submittedAt: new Date("2026-12-08T09:00:00.000Z"),
        approvalInstanceId: null,
        approvedAt: null,
        voidedAt: null,
        fundedAmountCents: 0n,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 10000n,
        requestedAmountCents: 10000n,
        handledByUserId: "user-1",
        applicantUserId: "user-1",
        updatedAt,
        ...claimOverrides
      };
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: baseClaim.id }]),
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue(baseClaim),
          update: jest.fn().mockResolvedValue({ ...baseClaim, status: "voided" })
        },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue(superAdmin ? [{ positionId: "pos-sa" }] : [])
        },
        position: {
          findMany: jest.fn().mockResolvedValue(superAdmin ? [{ id: "pos-sa", key: "super_admin" }] : [])
        },
        expenseClaimPaymentExecution: { count: jest.fn().mockResolvedValue(0) },
        employeeProjectLoanEntry: { count: jest.fn().mockResolvedValue(0) },
        expenseLoanOffsetReservation: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const prisma = { $transaction: jest.fn(async (cb: (client: unknown) => unknown) => cb(tx)) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const service = new ExpenseClaimService(prisma as never, {} as never, audit as never);
      return { service, tx, audit, updatedAt };
    }

    it("lets originator abandon a returned expense claim into voided status with audit log", async () => {
      const { service, tx, audit, updatedAt } = buildExpenseClaimHarness();
      const result = await service.abandonReturnedClaim("ec-1", "user-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        reason: "发票抬头错误，改走新单"
      });
      expect(result).toMatchObject({ id: "ec-1", status: "voided", alreadyEnded: false });
      expect(tx.expenseClaim.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "ec-1" },
          data: expect.objectContaining({
            status: "voided",
            voidedAt: expect.any(Date),
            voidedByUserId: "user-1",
            voidReason: "发票抬头错误，改走新单",
            approvalInstanceId: null
          })
        })
      );
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "expense_claim.application.abandon",
          metadata: expect.objectContaining({ bySuperAdmin: false, reason: "发票抬头错误，改走新单" })
        })
      );
    });

    it("lets super_admin abandon another user's returned expense claim", async () => {
      const { service, tx, audit, updatedAt } = buildExpenseClaimHarness({}, true);
      const result = await service.abandonReturnedClaim("ec-1", "admin-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        reason: "管理员清理作废单据"
      });
      expect(result).toMatchObject({ id: "ec-1", status: "voided", alreadyEnded: false });
      expect(tx.expenseClaim.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "ec-1" },
          data: expect.objectContaining({
            status: "voided",
            voidedAt: expect.any(Date),
            voidedByUserId: "admin-1",
            voidReason: "管理员清理作废单据",
            approvalInstanceId: null
          })
        })
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          metadata: expect.objectContaining({ bySuperAdmin: true })
        })
      );
    });

    it("forbids unrelated non-admin user from abandoning returned expense claim", async () => {
      const { service, updatedAt } = buildExpenseClaimHarness({}, false);
      await expect(
        service.abandonReturnedClaim("ec-1", "outsider-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "尝试越权放弃"
        })
      ).rejects.toThrow(ForbiddenException);
    });

    it("separates ended/voided claims out of default ledger view and shows them in ended view for ordinary users", async () => {
      const now = new Date("2026-12-08T10:00:00.000Z");
      const activeClaim = {
        id: "ec-active", code: "BX-001", claimType: "reimbursement", incidentalExpenseCategory: null,
        status: "approval_pending", projectId: null, companyEntityNameSnapshot: "建工公司",
        applicantNameSnapshot: "张三", handledByNameSnapshot: "张三", reason: "差旅费",
        payeeNameSnapshot: "张三", requestedAmountCents: 10000n, requestedAmountYuan: null,
        loanOffsetAmountCents: 0n, companyPayableAmountCents: 10000n, fundedAmountCents: 0n, updatedAt: now
      };
      const endedClaim = {
        ...activeClaim,
        id: "ec-ended", code: "BX-002", status: "voided", reason: "已放弃报销"
      };
      const prisma = {
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaim: { findMany: jest.fn().mockResolvedValue([activeClaim, endedClaim]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const service = new ExpenseClaimService(prisma as never, {} as never, { record: jest.fn() } as never);
      const mainLedger = await service.listLedger("user-1", { view: "all" });
      expect(mainLedger.rows.map((row) => row.code)).toEqual(["BX-001"]);
      expect(mainLedger.summary.ended).toBe(1);

      const endedLedger = await service.listLedger("user-1", { view: "ended" });
      expect(endedLedger.rows.map((row) => row.code)).toEqual(["BX-002"]);
      expect(endedLedger.rows[0].statusLabel).toBe("已放弃");
    });
  });

  describe("GeneralProcurementService abandonment & ended ledger filter", () => {
    it("lets applicant and super_admin abandon returned general procurement and blocks approval_pending", async () => {
      const makeService = (rowOverrides: Record<string, unknown>, superAdmin = false) => {
        const row = {
          id: "gp-1",
          code: "ZHCG-20261208-001",
          applicantUserId: "user-1",
          status: "returned",
          revision: 2,
          approvalInstanceId: "ai-1",
          submissions: [{ approvalInstanceId: "ai-1" }],
          ...rowOverrides
        };
        const tx = {
          $queryRaw: jest.fn().mockResolvedValue([{ id: row.id }]),
          generalProcurement: {
            findUnique: jest.fn().mockResolvedValue(row),
            update: jest.fn().mockResolvedValue({ ...row, status: "abandoned", revision: row.revision + 1 })
          },
          user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
          userPosition: { findMany: jest.fn().mockResolvedValue(superAdmin ? [{ positionId: "pos-sa" }] : []) },
          position: { findMany: jest.fn().mockResolvedValue(superAdmin ? [{ id: "pos-sa", key: "super_admin" }] : []) },
          actualPurchaseBatch: { count: jest.fn().mockResolvedValue(0) },
          expenseClaim: { count: jest.fn().mockResolvedValue(0) }
        };
        const prisma = { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(tx)) };
        const audit = { record: jest.fn().mockResolvedValue(undefined) };
        const service = new GeneralProcurementService(
          prisma as never, {} as never, {} as never, audit as never, {} as never, {} as never, {} as never
        );
        return { service, tx, audit };
      };

      const ownerCase = makeService({});
      await expect(
        ownerCase.service.abandonReturnedRequest("gp-1", "user-1", { revision: 2, reason: "不再需要采购" })
      ).resolves.toMatchObject({ id: "gp-1", status: "abandoned", revision: 3 });

      const adminCase = makeService({}, true);
      await expect(
        adminCase.service.abandonReturnedRequest("gp-1", "admin-1", { revision: 2, reason: "管理员清理" })
      ).resolves.toMatchObject({ id: "gp-1", status: "abandoned", revision: 3 });
      expect(adminCase.audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ metadata: expect.objectContaining({ bySuperAdmin: true }) })
      );

      const pendingCase = makeService({ status: "approval_pending" }, true);
      await expect(
        pendingCase.service.abandonReturnedRequest("gp-1", "admin-1", { revision: 2, reason: "审批中不可放弃" })
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("ContractSimpleTakeoverService abandonment & ended list filter", () => {
    it("allows creator and super_admin to abandon a returned takeover and hides abandoned from default list", async () => {
      const takeover = {
        id: "tk-1",
        projectId: "p-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        paymentTermsVersionId: "pt-1",
        takeoverStatus: "needs_supplement",
        createdByUserId: "staff-1",
        submittedAt: new Date("2026-12-08T08:00:00Z"),
        historicalBalanceConfirmedAt: null,
        reviewComment: "扫描件缺失",
        activatedAt: null,
        confirmedAt: null,
        abandonedAt: null,
        abandonReason: null,
        updatedAt: new Date("2026-12-08T09:00:00Z")
      };
      const contract = { id: "c-1", projectId: "p-1", name: "测试历史合同" };
      const version = {
        id: "cv-1",
        contractId: "c-1",
        status: "draft",
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      };
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ 1: 1 }]),
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue(takeover),
          updateMany: jest.fn().mockResolvedValue({ count: 1 })
        },
        contract: { findUnique: jest.fn().mockResolvedValue(contract) },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue(version),
          updateMany: jest.fn().mockResolvedValue({ count: 1 })
        },
        paymentTermsVersion: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        settlement: { count: jest.fn().mockResolvedValue(0) },
        paymentRequest: { count: jest.fn().mockResolvedValue(0) },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) }
      };
      const prisma = { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(tx)) };
      const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["super_admin"]) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const service = new ContractSimpleTakeoverService(
        prisma as never, visibility as never, {} as never, audit as never, {} as never
      );

      const res = await service.abandon("tk-1", "admin-1", {
        action: "abandon_application",
        reason: "历史合同重复录入"
      });
      expect(res).toMatchObject({ takeoverId: "tk-1", status: "abandoned", action: "abandon_application" });
      expect(tx.contractTakeover.updateMany).toHaveBeenCalled();
      expect(tx.contractVersion.updateMany).toHaveBeenCalled();
      expect(tx.paymentTermsVersion.updateMany).toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ action: "contract_takeover.application.abandon" })
      );
    });
  });

  describe("Contract lifecycle views, payment abandonment & spot payment voiding", () => {
    it("exposes returned_for_revision to contract_director (not super_admin) and ended to ordinary readers", () => {
      const directorReturnedViews = projectContractDraftLifecycleViews(
        { ownerUserId: "owner-1", voidedAt: null },
        [{ id: "v-1", status: "draft" }],
        new Map([
          ["v-1", { contractLifecycleStage: "returned_editable" } as never]
        ]),
        "director-1",
        ["contract_director"]
      );
      expect(directorReturnedViews.matches.returned_for_revision).toBe(true);

      const superAdminReturnedViews = projectContractDraftLifecycleViews(
        { ownerUserId: "owner-1", voidedAt: null },
        [{ id: "v-1", status: "draft" }],
        new Map([
          ["v-1", { contractLifecycleStage: "returned_editable" } as never]
        ]),
        "admin-1",
        ["super_admin"]
      );
      expect(superAdminReturnedViews.matches.returned_for_revision).toBe(false);

      const endedViews = projectContractDraftLifecycleViews(
        { ownerUserId: "owner-1", voidedAt: null },
        [{ id: "v-1", status: "abandoned" }],
        new Map([
          ["v-1", { contractLifecycleStage: "ended_retained" } as never]
        ]),
        "finance-1",
        ["finance_staff"]
      );
      expect(endedViews.matches.ended).toBe(true);
    });

    it("lets super_admin abandon another user's returned payment request", async () => {
      const updatedAt = new Date("2026-12-08T10:00:00Z");
      const payment = {
        id: "pay-1",
        code: "FK-001",
        status: "draft",
        updatedAt,
        paidAmountCents: 0n,
        requestedAmountCents: 5000n,
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null
      };
      const tx = {
        $queryRaw: jest.fn()
          .mockResolvedValueOnce([{ id: "pay-1", status: "draft", paidAmountCents: 0n }])
          .mockResolvedValueOnce([{ id: "ai-1", status: "returned_to_applicant", applicantUserId: "owner-1", frozenNodes: [] }])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([]),
        paymentRequest: {
          findUnique: jest.fn()
            .mockResolvedValueOnce(payment)
            .mockResolvedValueOnce({ ...payment, status: "abandoned" }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUniqueOrThrow: jest.fn().mockResolvedValue({ ...payment, status: "abandoned" })
        },
        approvalActionLog: {
          findFirst: jest.fn().mockResolvedValue({ id: "log-1" }),
          create: jest.fn().mockResolvedValue({ id: "log-2" })
        },
        approvalInstance: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        paymentExecution: { count: jest.fn().mockResolvedValue(0) },
        paymentExecutionAllocation: { count: jest.fn().mockResolvedValue(0) },
        financeRecord: { count: jest.fn().mockResolvedValue(0) },
        pdfDocument: { count: jest.fn().mockResolvedValue(0) },
        archiveRecord: { count: jest.fn().mockResolvedValue(0) },
        projectFinancingQuotaUsage: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) }
      };
      const prisma = { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(tx)) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };

      const result = await abandonReturnedRequest(
        { prisma: prisma as never, audit: audit as never },
        "pay-1",
        "admin-1",
        { expectedUpdatedAt: updatedAt.toISOString(), reason: "管理员协助清理退回付款" }
      );
      expect(result.status).toBe("abandoned");
    });

    it("lets super_admin void a draft spot payment into voided, but blocks approval_pending", async () => {
      const makePaymentService = (status: string) => {
        const paymentRow = {
          id: "sp-pay-1",
          code: "LXFK-001",
          projectId: "p-1",
          procurementId: "sp-1",
          procurementVersionId: "spv-1",
          status,
          handlerUserId: "mat-1",
          settlementAmountCents: 1000n,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: 1000n,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          paymentType: "normal"
        };
        const tx = {
          $queryRaw: jest.fn()
            .mockResolvedValueOnce([{
              id: "spv-1",
              procurementId: "sp-1",
              projectId: "p-1",
              procurementCode: "LXCG-001",
              supplierKey: "sup-1",
              versionStatus: "approved",
              rootStatus: "approved_in_progress",
              currentVersionId: "spv-1",
              versionNo: 1
            }])
            .mockResolvedValueOnce([paymentRow]),
          user: { findUnique: jest.fn().mockResolvedValue({ id: "admin-1", isActive: true }) },
          userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
          projectMember: { findMany: jest.fn().mockResolvedValue([]) },
          position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) },
          spotProcurementPayment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }
        };
        const prisma = { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(tx)) };
        const pilot = { assertEnabled: jest.fn() };
        const balances = { releaseReservation: jest.fn().mockResolvedValue(undefined) };
        const audit = { record: jest.fn().mockResolvedValue(undefined) };
        const approvalForms = { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) };
        const service = new SpotProcurementPaymentService(
          prisma as never,
          audit as never,
          pilot as never,
          balances as never,
          {} as never,
          {} as never,
          approvalForms as never,
          {} as never,
          {} as never
        );
        return service;
      };

      await expect(
        makePaymentService("draft").voidPayment("sp-pay-1", "admin-1", "管理员清理退回重编草稿")
      ).resolves.toMatchObject({ id: "sp-pay-1", status: "voided" });

      await expect(
        makePaymentService("approval_pending").voidPayment("sp-pay-1", "admin-1", "审批中不可清理")
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe("Home rejectedApprovalCorrectionWorkItems filtering", () => {
    it("excludes abandoned/voided expense & payment records while keeping active draft rejections", async () => {
      const now = new Date("2026-12-08T10:00:00Z");
      const rounds = [
        { id: "r-ec", applicantUserId: "u-1", flowType: "expense_claim.approve", businessType: "expense_claim", businessId: "ec-void", status: "returned", currentNodeIndex: 0, frozenNodes: [], createdAt: now, updatedAt: now },
        { id: "r-ec-2", applicantUserId: "u-1", flowType: "expense_claim.approve", businessType: "expense_claim", businessId: "ec-draft", status: "returned", currentNodeIndex: 0, frozenNodes: [], createdAt: now, updatedAt: now }
      ];
      const prisma = {
        approvalInstance: {
          findMany: jest.fn().mockResolvedValue(rounds)
        },
        approvalActionLog: {
          findMany: jest.fn().mockResolvedValue([
            { id: "l-1", approvalInstanceId: "r-ec-2", actorUserId: "mgr-1", approvedRoleKey: "project_manager", action: "return_to_applicant", comment: "请核对发票", metadata: {}, createdAt: now }
          ])
        },
        expenseClaim: {
          findMany: jest.fn().mockResolvedValue([
            { id: "ec-void", code: "BX-9", claimType: "reimbursement", status: "voided", voidedAt: now, projectId: null, reason: "已放弃", handledByUserId: "u-1", applicantUserId: "u-1", requestedAmountCents: 100n },
            { id: "ec-draft", code: "BX-10", claimType: "reimbursement", status: "draft", voidedAt: null, projectId: "p-1", reason: "待修改报销", handledByUserId: "u-1", applicantUserId: "u-1", requestedAmountCents: 50000n }
          ])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "mgr-1", name: "王经理" }])
        }
      };
      const items = await rejectedApprovalCorrectionWorkItems(
        prisma as never,
        "u-1",
        new Map([["p-1", "测试项目"]]),
        now
      );
      expect(items).toHaveLength(1);
      expect(items[0].businessCode).toBe("BX-10");
      expect(items[0].nextAction).toBe("查看驳回意见并修改重提");
    });
  });
});
