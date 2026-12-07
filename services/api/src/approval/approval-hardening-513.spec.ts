import { ForbiddenException } from "@nestjs/common";
import {
  assertActiveApprovalRecipient,
  resolveApprovalReviewIdentity
} from "./approval-review-identity";
import { delegatedSpotApprovalIdentity } from "./spot-approval-duty-access";
import { ApprovalDelegationService } from "./approval-delegation.service";
import { PermissionGuard } from "../auth/guards/permission.guard";
import { ContractService } from "../contract/contract.service";
import { SettlementService } from "../settlement/settlement.service";
import { PaymentRequestService } from "../payment/payment-request.service";
import { PaymentAmountService } from "../payment/payment-amount.service";
import { FundExecutionService } from "../fund-execution/fund-execution.service";
import { SpotProcurementApplicationService } from "../spot-procurement/spot-procurement-application.service";

function roleLookupTables(rolesByUser: Record<string, string[]>) {
  const positions = [
    { id: "pos-super-admin", key: "super_admin" },
    { id: "pos-gm", key: "general_manager" },
    { id: "pos-chairman", key: "chairman" },
    { id: "pos-finance-director", key: "finance_director" },
    { id: "pos-contract-director", key: "contract_director" },
    { id: "pos-pm", key: "project_manager" },
    { id: "pos-staff", key: "contract_staff" },
    { id: "pos-employee", key: "employee" }
  ];
  const idByKey = new Map(positions.map((item) => [item.key, item.id]));
  return {
    userPosition: {
      findMany: jest.fn().mockImplementation(async ({ where }: { where?: { userId?: string } }) => {
        const keys = rolesByUser[where?.userId ?? ""] ?? [];
        return keys
          .map((key) => idByKey.get(key))
          .filter((id): id is string => Boolean(id))
          .map((positionId) => ({ positionId }));
      })
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    position: {
      findMany: jest.fn().mockImplementation(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(where?.id?.in ?? []);
        return positions.filter((item) => ids.has(item.id));
      })
    }
  };
}

describe("issue #513 approval delegation, super_admin, self-review and legacy archive hardening", () => {
  describe("super_admin exclusion from business approval and delegation", () => {
    it("blocks super_admin from resolveApprovalReviewIdentity via assignment or active delegation", () => {
      const node = {
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        candidateUserIdsByRole: { chairman: ["chair-1"], general_manager: ["gm-1"] },
        assignments: [
          { kind: "delegate" as const, fromUserId: "gm-1", fromRoleKey: "general_manager", toUserId: "admin-1" }
        ]
      };
      expect(
        resolveApprovalReviewIdentity({
          node,
          actorUserId: "admin-1",
          actorRoleKeys: ["super_admin"],
          actorRoleScopes: { globalRoleKeys: ["super_admin"], projectRoleKeys: [] },
          activeDelegators: [{ userId: "gm-1", roleKeys: ["general_manager"] }]
        })
      ).toBeNull();
    });

    it("rejects super_admin as an active approval recipient", async () => {
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        ...roleLookupTables({ "admin-1": ["super_admin"] })
      };

      await expect(assertActiveApprovalRecipient(tx, "admin-1")).rejects.toThrow(
        "技术管理员不能作为业务审批接收人"
      );
    });

    it("blocks super_admin in delegatedSpotApprovalIdentity", async () => {
      const tx = {
        ...roleLookupTables({ "admin-1": ["super_admin"] }),
        $queryRaw: jest.fn().mockResolvedValue([
          { id: "del-1", fromUserId: "pm-1", toUserId: "admin-1" }
        ])
      };

      await expect(
        delegatedSpotApprovalIdentity(tx as never, {
          instanceId: "inst-1",
          nodeIndex: 0,
          actorUserId: "admin-1",
          projectId: "proj-1",
          pendingRoleKeys: ["project_manager"]
        })
      ).resolves.toBeNull();
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it("blocks super_admin in PermissionGuard even when a standing approval delegation exists", async () => {
      const prisma = {
        ...roleLookupTables({
          "admin-1": ["super_admin"],
          "gm-1": ["general_manager"]
        }),
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "admin-1", isActive: true },
            { id: "gm-1", isActive: true }
          ])
        },
        approvalDelegation: {
          findMany: jest.fn().mockResolvedValue([{ fromUserId: "gm-1" }])
        },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({ id: "pay-1", projectId: "proj-1" })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            status: "in_progress",
            flowType: "payment.approve",
            applicantUserId: "staff-1",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "董事长/总经理",
                mode: "any",
                roleKeys: ["chairman", "general_manager"],
                candidateUserIdsByRole: { general_manager: ["gm-1"] }
              }
            ]
          })
        }
      };

      const guard = new PermissionGuard(
        {
          getAllAndOverride: jest
            .fn()
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce("payment.approve")
            .mockReturnValueOnce(false)
        } as never,
        prisma as never,
        { findPaymentProjectId: jest.fn().mockResolvedValue(null) } as never
      );
      const context = {
        getHandler: () => function reviewApproval() {},
        getClass: () => class PaymentRequestController {},
        switchToHttp: () => ({
          getRequest: () => ({
            user: { id: "admin-1" },
            params: { paymentId: "pay-1" },
            body: {}
          })
        })
      };

      await expect(guard.canActivate(context as never)).rejects.toThrow(ForbiddenException);
    });

    it("blocks ApprovalDelegationService.create when recipient is super_admin", async () => {
      const prisma = {
        user: { findFirst: jest.fn().mockResolvedValue({ id: "admin-1" }) },
        ...roleLookupTables({ "admin-1": ["super_admin"] }),
        userPosition: {
          findMany: jest.fn().mockImplementation(async ({ where }: { where?: { userId?: string; projectId?: unknown } }) => {
            if (where?.userId === "admin-1") return [{ positionId: "pos-super-admin" }];
            return [{ userId: "admin-1" }];
          })
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        approvalDelegation: { create: jest.fn() }
      };
      const visibility = { visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]) };
      const service = new ApprovalDelegationService(
        prisma as never,
        { record: jest.fn() } as never,
        visibility as never
      );

      await expect(
        service.create("finance-1", {
          toUserId: "admin-1",
          startsAt: new Date(Date.now() - 60_000).toISOString(),
          endsAt: new Date(Date.now() + 3600_000).toISOString(),
          actionKey: "clearing.confirm",
          resourceType: "clearing_event",
          resourceId: "evt-1"
        })
      ).rejects.toThrow("技术管理员不能作为业务审批接收人");
      expect(prisma.approvalDelegation.create).not.toHaveBeenCalled();
    });
  });

  describe("serial assignApproval anti-re-delegation, anti-applicant and scoped persistence", () => {
    it("blocks transferee from re-delegating a serial payment approval", async () => {
      const tx = {
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pay-1",
            code: "FK-1",
            projectId: "proj-1",
            status: "approval_pending"
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            applicantUserId: "staff-1",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "董事长/总经理",
                mode: "any",
                roleKeys: ["chairman", "general_manager"],
                candidateUserIdsByRole: { general_manager: ["gm-1"] },
                assignments: [
                  {
                    kind: "transfer",
                    fromUserId: "gm-1",
                    fromRoleKey: "general_manager",
                    toUserId: "transferee-1"
                  }
                ]
              }
            ]
          }),
          update: jest.fn()
        },
        approvalDelegation: { create: jest.fn() },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        ...roleLookupTables({ "transferee-1": ["employee"], "third-1": ["employee"] })
      };
      const service = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(tx)) } as never
      );

      await expect(
        service.delegateApproval("pay-1", "transferee-1", { toUserId: "third-1" })
      ).rejects.toThrow("当前账号不能转交或委托“董事长/总经理”付款审批节点");
      expect(tx.approvalDelegation.create).not.toHaveBeenCalled();
    });

    it("blocks delegating a serial payment approval to the applicant", async () => {
      const tx = {
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pay-1",
            code: "FK-1",
            projectId: "proj-1",
            status: "approval_pending"
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            applicantUserId: "staff-1",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "董事长/总经理",
                mode: "any",
                roleKeys: ["chairman", "general_manager"],
                candidateUserIdsByRole: { general_manager: ["gm-1"] }
              }
            ]
          }),
          update: jest.fn()
        },
        approvalDelegation: { create: jest.fn() },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        ...roleLookupTables({ "gm-1": ["general_manager"], "staff-1": ["contract_staff"] })
      };
      const service = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(tx)) } as never
      );

      await expect(
        service.delegateApproval("pay-1", "gm-1", { toUserId: "staff-1" })
      ).rejects.toThrow("不能将审批委托或转交给单据申请人本人");
      expect(tx.approvalDelegation.create).not.toHaveBeenCalled();
    });

    it("blocks transferee from re-delegating a serial contract approval and blocks applicant recipient", async () => {
      const baseTx = (applicantUserId: string) => ({
        contract: { findUnique: jest.fn().mockResolvedValue({ projectId: "proj-1" }) },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            status: "in_approval"
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            applicantUserId,
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "董事长/总经理",
                mode: "any",
                roleKeys: ["chairman", "general_manager"],
                candidateUserIdsByRole: { general_manager: ["gm-1"] },
                assignments: [
                  {
                    kind: "transfer",
                    fromUserId: "gm-1",
                    fromRoleKey: "general_manager",
                    toUserId: "transferee-1"
                  }
                ]
              }
            ]
          }),
          update: jest.fn()
        },
        approvalDelegation: { create: jest.fn() },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        ...roleLookupTables({
          "gm-1": ["general_manager"],
          "transferee-1": ["employee"],
          "staff-1": ["contract_staff"]
        })
      });

      const tx1 = baseTx("staff-1");
      const service1 = new ContractService(
        { $transaction: jest.fn(async (cb) => cb(tx1)) } as never,
        { record: jest.fn() } as never
      );
      await expect(
        service1.transferApproval("cv-1", "transferee-1", { toUserId: "other-1" })
      ).rejects.toThrow("当前账号无权转交或委托该合同审批节点");

      const tx2 = baseTx("staff-1");
      const service2 = new ContractService(
        { $transaction: jest.fn(async (cb) => cb(tx2)) } as never,
        { record: jest.fn() } as never
      );
      await expect(
        service2.delegateApproval("cv-1", "gm-1", { toUserId: "staff-1" })
      ).rejects.toThrow("不能将审批委托或转交给单据申请人本人");
      expect(tx2.approvalDelegation.create).not.toHaveBeenCalled();
    });

    it("blocks delegating a serial settlement approval to super_admin or applicant", async () => {
      const makeTx = () => ({
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "set-1",
            projectId: "proj-1",
            status: "approval_pending"
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            applicantUserId: "staff-1",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "合同部主管",
                mode: "any",
                roleKeys: ["contract_director"],
                candidateUserIdsByRole: { contract_director: ["cd-1"] }
              }
            ]
          }),
          update: jest.fn()
        },
        approvalDelegation: { create: jest.fn() },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        ...roleLookupTables({
          "cd-1": ["contract_director"],
          "admin-1": ["super_admin"],
          "staff-1": ["contract_staff"]
        })
      });

      const txAdmin = makeTx();
      const serviceAdmin = new SettlementService(
        { $transaction: jest.fn(async (cb) => cb(txAdmin)) } as never,
        { record: jest.fn() } as never
      );
      await expect(
        serviceAdmin.delegateApproval("set-1", "cd-1", { toUserId: "admin-1" })
      ).rejects.toThrow("技术管理员不能作为业务审批接收人");

      const txApp = makeTx();
      const serviceApp = new SettlementService(
        { $transaction: jest.fn(async (cb) => cb(txApp)) } as never,
        { record: jest.fn() } as never
      );
      await expect(
        serviceApp.delegateApproval("set-1", "cd-1", { toUserId: "staff-1" })
      ).rejects.toThrow("不能将审批委托或转交给单据申请人本人");
    });
  });

  describe("proxy self-review ban in fund execution and spot procurement", () => {
    it("blocks applicant from self-reviewing a fund execution case via delegation", async () => {
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
          const sql = Array.isArray(query?.strings) ? query.strings.join("?") : "";
          if (sql.includes('FROM "FundExecutionCase"')) {
            return [
              {
                id: "rev-1",
                caseKey: "project_expense:req-1",
                status: "submitted",
                executionKind: "bank_transaction",
                direction: "inflow",
                approvalInstanceId: "inst-1",
                createdByUserId: "staff-1",
                submittedByUserId: "staff-1"
              }
            ];
          }
          if (sql.includes('FROM "ApprovalInstance"')) {
            return [
              {
                id: "inst-1",
                applicantUserId: "staff-1",
                status: "in_progress",
                currentNodeIndex: 0,
                flowType: "fund_execution_case.approve",
                businessType: "fund_execution_case",
                businessId: "project_expense:req-1",
                frozenNodes: [
                  {
                    name: "财务主管",
                    mode: "any",
                    roleKeys: ["finance_director"],
                    candidateUserIdsByRole: { finance_director: ["fd-1"] }
                  }
                ]
              }
            ];
          }
          if (sql.includes('FROM "UserPosition"')) {
            const targetUserId = query.values?.[0];
            if (targetUserId === "fd-1") return [{ key: "finance_director" }];
            return [{ key: "contract_staff" }];
          }
          return [];
        }),
        approvalDelegation: {
          findMany: jest.fn().mockResolvedValue([
            { fromUserId: "fd-1", toUserId: "staff-1", resourceId: null }
          ])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "staff-1", isActive: true },
            { id: "fd-1", isActive: true }
          ])
        }
      };
      const service = new FundExecutionService(
        { $transaction: jest.fn(async (cb) => cb(tx)) } as never,
        { record: jest.fn() } as never,
        undefined as never,
        undefined as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
      );

      await expect(
        service.reviewApproval("staff-1", {
          caseId: "project_expense:req-1",
          action: "return_to_applicant",
          comment: "尝试借财务主管委托自审",
          selfReviewReason: "尝试借财务主管委托自审",
          confirmationPassword: "valid-password"
        })
      ).rejects.toThrow("申请人不能审批自己发起的业务");
    });

    it("blocks applicant from self-reviewing a spot procurement application via delegation", async () => {
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
          const sql = Array.isArray(query?.strings) ? query.strings.join("?") : "";
          if (sql.includes('FROM "SpotProcurement"')) {
            return [
              {
                id: "sp-1",
                projectId: "proj-1",
                code: "LC-1",
                applicantUserId: "staff-1",
                handlerUserId: "staff-1",
                currentVersionId: "spv-1",
                status: "approval_pending",
                closedAt: null,
                supplierPartyId: null,
                supplierKey: null,
                supplierNameSnapshot: "测试供应商",
                approvedAmountCents: null,
                actualCostCents: null,
                abandonedAt: null,
                abandonedByUserId: null,
                abandonReason: null
              }
            ];
          }
          if (sql.includes('FROM "SpotProcurementVersion"')) {
            return [
              {
                id: "spv-1",
                procurementId: "sp-1",
                versionNo: 1,
                status: "approval_pending"
              }
            ];
          }
          if (sql.includes('FROM "ApprovalInstance"')) {
            return [
              {
                id: "inst-1",
                status: "approval_pending",
                currentNodeIndex: 0,
                applicantUserId: "staff-1",
                frozenNodes: [
                  {
                    protocolVersion: 1,
                    executionMode: "parallel",
                    name: "项目经理",
                    mode: "any",
                    roleKeys: ["project_manager"],
                    approvedRoleKeys: []
                  }
                ]
              }
            ];
          }
          if (sql.includes('FROM "ApprovalDelegation"')) {
            return [{ id: "del-1", fromUserId: "pm-1", toUserId: "staff-1" }];
          }
          if (sql.includes('FROM "ProjectMember"') || sql.includes('FROM "UserPosition"')) {
            const actorFilter = query.values?.includes("pm-1");
            return actorFilter
              ? [
                  {
                    userId: "pm-1",
                    projectId: "proj-1",
                    roleKey: "project_manager",
                    userIsActive: true
                  }
                ]
              : [];
          }
          return [];
        }),
        ...roleLookupTables({
          "staff-1": ["employee"],
          "pm-1": ["project_manager"]
        })
      };
      const service = new SpotProcurementApplicationService(
        { $transaction: jest.fn(async (cb) => cb(tx)) } as never,
        { record: jest.fn() } as never,
        { assertEnabled: jest.fn() } as never,
        undefined as never,
        undefined as never,
        undefined as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
      );

      await expect(
        service.review("sp-1", "staff-1", {
          decision: "approve",
          expectedVersionId: "spv-1",
          expectedApprovalInstanceId: "inst-1",
          expectedNodeIndex: 0,
          selfReviewReason: "借项目经理委托自审",
          confirmationPassword: "valid-password"
        })
      ).rejects.toThrow("申请人不能审批自己发起的业务");
    });
  });

  describe("legacy contract and settlement archive self-confirm ban and FOR UPDATE upload lock", () => {
    it("blocks uploader from self-confirming a non-governed legacy contract archive", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "c-1" }]),
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            contractGovernanceVersion: 0,
            status: "pending_archive_confirm"
          })
        },
        contractArchiveFile: {
          findFirst: jest.fn().mockResolvedValue({
            id: "af-1",
            contractVersionId: "cv-1",
            uploadedByUserId: "director-1",
            status: "pending_confirm"
          }),
          update: jest.fn()
        }
      };
      const service = new ContractService(
        {
          contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractGovernanceVersion: 0 }) },
          $transaction: jest.fn(async (cb) => cb(tx))
        } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
      );

      await expect(
        service.confirmArchiveFile("cv-1", "director-1", {
          archiveFileId: "af-1",
          confirmationPassword: "valid-password"
        })
      ).rejects.toThrow("归档文件上传人不能自行确认归档");
      expect(tx.contractArchiveFile.update).not.toHaveBeenCalled();
    });

    it("locks ContractVersion FOR UPDATE before legacy contract archive upload", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "cv-1" }]),
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            status: "seal_approved_pending_archive"
          }),
          update: jest.fn().mockResolvedValue({ id: "cv-1", status: "pending_archive_confirm" })
        },
        contractArchiveFile: {
          create: jest.fn().mockResolvedValue({ id: "af-1" })
        }
      };
      const service = new ContractService(
        {
          contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractGovernanceVersion: 0 }) },
          $transaction: jest.fn(async (cb) => cb(tx))
        } as never,
        { record: jest.fn() } as never,
        undefined,
        undefined,
        { assertCanDownloadFile: jest.fn().mockResolvedValue(undefined) } as never
      );

      await service.uploadArchiveFile("cv-1", "staff-1", { fileId: "file-1" });
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      const sqlArg = tx.$queryRaw.mock.calls[0][0] as { strings?: string[] };
      expect(sqlArg.strings?.join("?")).toContain('FROM "ContractVersion"');
      expect(sqlArg.strings?.join("?")).toContain("FOR UPDATE");
    });

    it("blocks uploader from self-confirming a legacy settlement archive and locks upload FOR UPDATE", async () => {
      const confirmTx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "set-1" }]),
        contract: {
          findMany: jest.fn().mockResolvedValue([
            { id: "c-1", projectId: "proj-1", code: "HT-1", title: "测试合同", businessPartyId: "bp-1", companyEntityId: "ce-1" }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            { id: "cv-1", contractId: "c-1", versionNo: 1, effectiveAt: new Date("2026-01-01T00:00:00Z"), amountCents: 10000n }
          ])
        },
        contractEconomicReview: { findMany: jest.fn().mockResolvedValue([]) },
        contractEconomicSettlementCoverage: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: {
          findMany: jest.fn().mockResolvedValue([]),
          findUnique: jest.fn().mockResolvedValue({
            id: "set-1",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            amountCents: 0n,
            governanceVersion: 0,
            status: "pending_archive_confirm"
          })
        },
        settlementArchiveFile: {
          findFirst: jest.fn().mockResolvedValue({
            id: "saf-1",
            settlementId: "set-1",
            uploadedByUserId: "director-1",
            status: "pending_confirm"
          }),
          update: jest.fn()
        }
      };
      const confirmService = new SettlementService(
        { $transaction: jest.fn(async (cb) => cb(confirmTx)) } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
      );
      await expect(
        confirmService.confirmArchiveFile("set-1", "director-1", {
          archiveFileId: "saf-1",
          confirmationPassword: "valid-password"
        })
      ).rejects.toThrow("结算归档上传人不能自行确认归档");
      expect(confirmTx.settlementArchiveFile.update).not.toHaveBeenCalled();

      const uploadTx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "set-1" }]),
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "set-1",
            governanceVersion: 0,
            status: "approved_pending_archive"
          }),
          update: jest.fn().mockResolvedValue({ id: "set-1", status: "pending_archive_confirm" })
        },
        settlementArchiveFile: {
          create: jest.fn().mockResolvedValue({ id: "saf-1" })
        }
      };
      const uploadService = new SettlementService(
        { $transaction: jest.fn(async (cb) => cb(uploadTx)) } as never,
        { record: jest.fn() } as never,
        undefined,
        undefined,
        { assertCanDownloadFile: jest.fn().mockResolvedValue(undefined) } as never
      );
      await uploadService.uploadArchiveFile("set-1", "staff-1", { fileId: "file-1" });
      expect(uploadTx.$queryRaw).toHaveBeenCalledTimes(1);
      const sqlArg = uploadTx.$queryRaw.mock.calls[0][0] as { strings?: string[] };
      expect(sqlArg.strings?.join("?")).toContain('FROM "Settlement"');
      expect(sqlArg.strings?.join("?")).toContain("FOR UPDATE");
    });
  });
});
