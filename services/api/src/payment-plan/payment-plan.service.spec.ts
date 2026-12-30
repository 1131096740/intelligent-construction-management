import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import { PaymentPlanBalanceService } from "./payment-plan-balance.service";
import { PaymentPlanCandidateService } from "./payment-plan-candidate.service";
import { PaymentPlanService } from "./payment-plan.service";
import {
  buildPaymentPlanApprovalNodeTemplates,
  buildPaymentPlanFrozenNodes
} from "./payment-plan-approval-nodes";

describe("PaymentPlan core rules, SoD, balance redaction, and lifecycle", () => {
  const projectId = "proj-1";
  const companyAId = "comp-a";
  const scopeCompanyA = `company:${companyAId}`;
  const validSha256 = "a".repeat(64);

  describe("dynamic 5-7 parallel approval node composition", () => {
    it("produces 6 nodes (fixed 5 + material_director) for material_purchase/equipment_rental only", () => {
      const nodes = buildPaymentPlanApprovalNodeTemplates(["material_purchase", "equipment_rental"]);
      expect(nodes).toHaveLength(6);
      expect(nodes.map((n) => n.roleKeys)).toEqual([
        ["project_manager"],
        ["material_director"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);
    });

    it("produces 6 nodes (fixed 5 + comprehensive_director) for labor/subcontract/other only", () => {
      const nodes = buildPaymentPlanApprovalNodeTemplates(["labor_subcontract", "other"]);
      expect(nodes).toHaveLength(6);
      expect(nodes.map((n) => n.roleKeys)).toEqual([
        ["project_manager"],
        ["comprehensive_director"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);
    });

    it("produces 7 nodes (fixed 5 + material_director + comprehensive_director) when mixed", () => {
      const nodes = buildPaymentPlanApprovalNodeTemplates(["material_purchase", "labor_subcontract"]);
      expect(nodes).toHaveLength(7);
      expect(nodes.map((n) => n.roleKeys)).toEqual([
        ["project_manager"],
        ["material_director"],
        ["comprehensive_director"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);
    });

    it("throws BadRequestException naming the missing role when any required approver role is vacant", async () => {
      const tx = {
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "p-pm", key: "project_manager" },
            { id: "p-cd", key: "contract_director" },
            { id: "p-fd", key: "finance_director" },
            { id: "p-dgm", key: "deputy_general_manager" },
            { id: "p-md", key: "material_director" },
            { id: "p-ch", key: "chairman" }
          ])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "u-cd", positionId: "p-cd", projectId: null },
            { userId: "u-fd", positionId: "p-fd", projectId: null },
            { userId: "u-dgm", positionId: "p-dgm", projectId: null },
            { userId: "u-ch", positionId: "p-ch", projectId: null }
            // intentionally missing material_director!
          ])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "u-pm", positionKey: "project_manager" }
          ])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-pm" },
            { id: "u-cd" },
            { id: "u-fd" },
            { id: "u-dgm" },
            { id: "u-ch" }
          ])
        }
      } as unknown as Prisma.TransactionClient;

      await expect(
        buildPaymentPlanFrozenNodes(tx, projectId, ["material_purchase"])
      ).rejects.toThrow("物资部主管缺少当前有效审批人");
    });

    it("populates candidateUserIds and candidateUserIdsByRole on all frozen parallel nodes", async () => {
      const tx = {
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "p-pm", key: "project_manager" },
            { id: "p-cd", key: "contract_director" },
            { id: "p-fd", key: "finance_director" },
            { id: "p-dgm", key: "deputy_general_manager" },
            { id: "p-md", key: "material_director" },
            { id: "p-comp", key: "comprehensive_director" },
            { id: "p-ch", key: "chairman" },
            { id: "p-gm", key: "general_manager" }
          ])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "u-cd", positionId: "p-cd", projectId: null },
            { userId: "u-fd", positionId: "p-fd", projectId: null },
            { userId: "u-dgm", positionId: "p-dgm", projectId: null },
            { userId: "u-md", positionId: "p-md", projectId: null },
            { userId: "u-comp", positionId: "p-comp", projectId: null },
            { userId: "u-ch", positionId: "p-ch", projectId: null },
            { userId: "u-gm", positionId: "p-gm", projectId: null }
          ])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "u-pm", positionKey: "project_manager" }
          ])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-pm" },
            { id: "u-cd" },
            { id: "u-fd" },
            { id: "u-dgm" },
            { id: "u-md" },
            { id: "u-comp" },
            { id: "u-ch" },
            { id: "u-gm" }
          ])
        }
      } as unknown as Prisma.TransactionClient;

      const frozen = await buildPaymentPlanFrozenNodes(tx, projectId, [
        "material_purchase",
        "labor_subcontract"
      ]);
      expect(frozen).toHaveLength(7);
      const finalNode = frozen[frozen.length - 1];
      expect(finalNode.roleKeys).toEqual(["chairman", "general_manager"]);
      expect(finalNode.candidateUserIds).toEqual(["u-ch", "u-gm"]);
      expect(finalNode.candidateUserIdsByRole).toEqual({
        chairman: ["u-ch"],
        general_manager: ["u-gm"]
      });
      expect(finalNode.protocolVersion).toBe(1);
      expect(finalNode.executionMode).toBe("serial");
    });
  });

  describe("PaymentPlanBalanceService strict role-based redaction and dual-caliber metrics", () => {
    function buildBalanceFixture(contractingMode = "external_construction_enterprise") {
      const tx = {
        project: {
          findUnique: jest.fn().mockResolvedValue({ id: projectId, contractingMode })
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([
            { id: companyAId, name: "建工一公司", isActive: true },
            { id: "comp-b", name: "建工二公司", isActive: true }
          ])
        },
        registeredFundAccount: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "acc-a",
              scopeKey: scopeCompanyA,
              kind: "company",
              registrations: [
                {
                  id: "reg-a-pending",
                  accountId: "acc-a",
                  version: 2,
                  status: "pending_review",
                  balanceYuan: new Prisma.Decimal("999999.0000"),
                  asOfDate: "2026-12-18",
                  coveredExecutionIds: [],
                  sources: []
                },
                {
                  id: "reg-a-confirmed",
                  accountId: "acc-a",
                  version: 1,
                  status: "confirmed",
                  balanceYuan: new Prisma.Decimal("50000.0000"),
                  asOfDate: "2026-12-17",
                  coveredExecutionIds: [],
                  sources: []
                }
              ]
            },
            {
              id: "acc-b",
              scopeKey: "company:comp-b",
              kind: "company",
              registrations: [
                {
                  id: "reg-b-unknown",
                  accountId: "acc-b",
                  version: 1,
                  status: "confirmed",
                  balanceYuan: null, // unknown balance MUST stay null, NEVER 0
                  asOfDate: "2026-12-17",
                  coveredExecutionIds: [],
                  sources: []
                }
              ]
            }
          ])
        },
        registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        fundAccountBalanceRegistration: { findMany: jest.fn().mockResolvedValue([]) },
        fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockImplementation(({ where }) => {
            if (where?.paymentSubjectType === "affiliate") {
              return Promise.resolve([
                { approvedAmountCents: 300000n, requestedAmountCents: 300000n, paidAmountCents: 100000n }
              ]);
            }
            return Promise.resolve([
              {
                id: "pr-plan",
                approvedAmountCents: 1000000n,
                requestedAmountCents: 1000000n,
                paidAmountCents: 200000n,
                contractVersionId: "cv-1",
                paymentPlanItem: { plannedPayerAccountScopeKey: scopeCompanyA }
              }
            ]);
          })
        },
        paymentPlanItem: {
          findMany: jest.fn().mockImplementation(({ where }) => {
            if (where?.paymentSubjectType === "affiliate") {
              return Promise.resolve([{ requestedAmountCents: 50000n }]);
            }
            return Promise.resolve([
              { plannedPayerAccountScopeKey: scopeCompanyA, requestedAmountCents: 400000n }
            ]);
          })
        },
        contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateContractFact: {
          findFirst: jest.fn().mockResolvedValue({ affiliateNameSnapshot: "华建施工集团" })
        }
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };
      const operatingProjection = {
        readProjectInTransaction: jest.fn().mockResolvedValue({
          aggregate: {
            actualFunds: { constructionEnterpriseFundsCents: "9876543" },
            restrictions: {
              constructionEnterpriseFrozenFundsCents: "100000",
              necessaryExpenseReserveCents: "200000",
              projectDisputedFundsCents: "50000"
            },
            evidence: { gapFactCount: 2 },
            integrity: { notices: [] }
          }
        })
      };

      const service = new PaymentPlanBalanceService(prisma as never, operatingProjection as never);
      return { service, tx, prisma, operatingProjection };
    }

    it("returns balanceVisibility='hidden' with ZERO balance values anywhere in JSON for contract_staff / comprehensive_staff / material_director", async () => {
      const { service, prisma } = buildBalanceFixture();
      for (const role of ["contract_staff", "comprehensive_staff", "material_director"] as RoleKey[]) {
        const res = await service.getBalancePreview({
          projectId,
          actorUserId: "u-hidden",
          effectiveRoleKeys: [role]
        });
        expect(res).toEqual({
          balanceVisibility: "hidden",
          accountBalances: null,
          affiliateFunds: null
        });
        const serialized = JSON.stringify(res);
        expect(serialized).not.toContain("5000000");
        expect(serialized).not.toContain("9876543");
        expect(prisma.$transaction).not.toHaveBeenCalled();
      }
    });

    it("returns balanceVisibility='affiliate_only' with accountBalances=null for project_manager / contract_director", async () => {
      const { service } = buildBalanceFixture();
      for (const role of ["project_manager", "contract_director"] as RoleKey[]) {
        const res = await service.getBalancePreview({
          projectId,
          actorUserId: "u-pm",
          effectiveRoleKeys: [role]
        });
        expect(res.balanceVisibility).toBe("affiliate_only");
        expect(res.accountBalances).toBeNull();
        expect(res.affiliateFunds).not.toBeNull();
        expect(res.affiliateFunds?.retainedFundsCents).toBe("9876543");
        expect(res.affiliateFunds?.isDataIncomplete).toBe(true);
        expect(res.affiliateFunds?.incompleteNotice).toContain("资料待补充");
        expect(JSON.stringify(res)).not.toContain("5000000");
      }
    });

    it("returns full dual-caliber balances, keeps unknown balance as null (never 0), and flags pending review", async () => {
      const { service } = buildBalanceFixture();
      const res = await service.getBalancePreview({
        projectId,
        actorUserId: "u-fd",
        effectiveRoleKeys: ["finance_director"]
      });
      expect(res.balanceVisibility).toBe("full");
      expect(res.accountBalances).toHaveLength(3); // comp-a, comp-b, public_cash

      const compA = res.accountBalances!.find((a) => a.scopeKey === scopeCompanyA)!;
      expect(compA.balanceStatus).toBe("known");
      expect(compA.currentBalanceCents).toBe("5000000");
      expect(compA.hasPendingReview).toBe(true);
      expect(compA.existingApprovedPendingCents).toBe("800000");
      expect(compA.otherInApprovalPlansCents).toBe("400000");

      const compB = res.accountBalances!.find((a) => a.scopeKey === "company:comp-b")!;
      expect(compB.balanceStatus).toBe("unknown");
      expect(compB.currentBalanceCents).toBeNull();
      expect(compB.currentBalanceCents).not.toBe("0");
    });

    it("hides affiliateFunds completely when project contractingMode is self_operated", async () => {
      const { service } = buildBalanceFixture("self_operated");
      const res = await service.getBalancePreview({
        projectId,
        actorUserId: "u-fd",
        effectiveRoleKeys: ["finance_director"]
      });
      expect(res.balanceVisibility).toBe("full");
      expect(res.accountBalances).not.toBeNull();
      expect(res.affiliateFunds).toBeNull();
    });
  });

  describe("SoD, creation, submission, withdrawal, rejection, resubmit-abandon, and final approval", () => {
    it("returns canCreate=false for read-only finance_staff while forbidding projectCandidates/create and non-readers", async () => {
      const visibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_staff" as RoleKey]),
        visibleProjectIds: jest.fn().mockResolvedValue([])
      };
      const balanceService = {
        getBalancePreview: jest.fn(),
        listActivePayerAccounts: jest.fn()
      };
      const planService = new PaymentPlanService(
        {} as never,
        visibility as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        balanceService as never
      );
      const candidateService = new PaymentPlanCandidateService(
        {} as never,
        visibility as never,
        balanceService as never
      );

      await expect(planService.createCapability(projectId, "u-cashier")).resolves.toMatchObject({
        canCreate: false,
        blockedReason: "当前账号无权在本项目编制项目资金计划表"
      });
      await expect(
        candidateService.getProjectCandidates({ projectId, actorUserId: "u-cashier" })
      ).rejects.toThrow(ForbiddenException);
      await expect(
        planService.create(
          {
            projectId,
            periodType: "weekly",
            periodStartDate: "2026-12-14",
            periodEndDate: "2026-12-20",
            items: []
          },
          "u-cashier"
        )
      ).rejects.toThrow(ForbiddenException);

      visibility.effectiveRoleKeys.mockResolvedValue(["employee" as RoleKey]);
      await expect(planService.createCapability(projectId, "u-employee")).rejects.toThrow(
        ForbiddenException
      );
    });

    it("rejects affiliate contract_advance and missing matter/explanation for contract_due at creation", async () => {
      const tx = {
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: projectId,
            name: "测试项目",
            contractingMode: "external_construction_enterprise"
          })
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([{ id: companyAId, name: "建工一公司", isActive: true }])
        },
        contract: { findMany: jest.fn().mockResolvedValue([]) },
        contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };
      const visibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director" as RoleKey])
      };
      const balanceService = new PaymentPlanBalanceService(prisma as never);
      const service = new PaymentPlanService(
        prisma as never,
        visibility as never,
        { allocateDaily: jest.fn().mockResolvedValue("ZJJH-20261218-001") } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        balanceService
      );

      await expect(
        service.create(
          {
            projectId,
            periodType: "weekly",
            periodStartDate: "2026-12-14",
            periodEndDate: "2026-12-20",
            items: [
              {
                paymentSubjectType: "affiliate",
                sourceType: "contract_advance",
                affiliateContractLedgerId: "ledger-1",
                requestedAmountCents: "10000"
              }
            ]
          },
          "u-cd"
        )
      ).rejects.toThrow("表外施工企业合同严禁新增合同预付款");

      await expect(
        service.create(
          {
            projectId,
            periodType: "weekly",
            periodStartDate: "2026-12-14",
            periodEndDate: "2026-12-20",
            items: [
              {
                paymentSubjectType: "our_company",
                sourceType: "contract_due",
                contractId: "c-1",
                plannedPayerAccountScopeKey: scopeCompanyA,
                requestedAmountCents: "10000"
                // missing paymentMatter & amountCalculationExplanation
              }
            ]
          },
          "u-cd"
        )
      ).rejects.toThrow(BadRequestException);
    });

    it("enforces self-review reason + password confirmation when applicant approves their own node", async () => {
      const frozenNodes = [
        {
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          approvedRoleKeys: [],
          candidateUserIds: ["u-pm"],
          candidateUserIdsByRole: { project_manager: ["u-pm"] },
          protocolVersion: 1,
          executionMode: "parallel",
          paymentPlanParallel: true
        },
        {
          name: "董事长/总经理",
          mode: "any",
          roleKeys: ["chairman", "general_manager"],
          approvedRoleKeys: [],
          candidateUserIds: ["u-ch"],
          candidateUserIdsByRole: { chairman: ["u-ch"] },
          protocolVersion: 1,
          executionMode: "parallel",
          paymentPlanParallel: true
        }
      ];

      const tx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            code: "ZJJH-20261218-001",
            projectId,
            status: "in_approval",
            currentApprovalInstanceId: "inst-1",
            project: { id: projectId, name: "测试项目", contractingMode: "self_operated" },
            items: []
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            businessType: "project_fund_plan",
            businessId: "plan-1",
            flowType: "payment_plan.approve",
            status: "in_progress",
            applicantUserId: "u-pm", // same user!
            frozenNodes
          }),
          update: jest.fn()
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([{ positionKey: "project_manager" }])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "u-pm", isActive: true }]),
          findUnique: jest.fn().mockResolvedValue({ id: "u-pm", name: "张经理" })
        },
        approvalActionLog: { create: jest.fn().mockResolvedValue({ id: "log-1" }) },
        $queryRaw: jest.fn().mockImplementation((sqlObj: { strings?: string[] }) => {
          const text = (sqlObj?.strings ?? []).join("");
          if (text.includes('FROM "User"')) {
            return Promise.resolve([{ id: "u-pm", isActive: true, name: "张经理" }]);
          }
          if (text.includes('FROM "HandwrittenSignatureVersion"')) {
            return Promise.resolve([{ id: "sig-v1", fileId: "sig-f1", contentSha256: validSha256 }]);
          }
          if (text.includes('FROM "FileObject"')) {
            return Promise.resolve([{ id: "sig-f1", contentSha256: validSha256, storageStatus: "active" }]);
          }
          return Promise.resolve([]);
        })
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };
      const auth = { confirmPassword: jest.fn().mockResolvedValue(true) };
      const service = new PaymentPlanService(
        prisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["project_manager"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        auth as never,
        { getBalancePreview: jest.fn(), captureInternalAuditBalanceSnapshot: jest.fn() } as never
      );
      jest.spyOn(service, "detail").mockResolvedValue({} as never);

      // Missing selfReviewReason -> rejected
      await expect(
        service.approve("plan-1", { comment: "同意" }, "u-pm")
      ).rejects.toThrow("自审原因");

      // Missing confirmationPassword -> rejected
      await expect(
        service.approve("plan-1", { selfReviewReason: "项目紧急付款" }, "u-pm")
      ).rejects.toThrow("输入当前密码");

      // Valid selfReviewReason + password -> calls confirmPassword and succeeds
      await service.approve(
        "plan-1",
        { selfReviewReason: "项目紧急付款", confirmationPassword: "correct-password" },
        "u-pm"
      );
      expect(auth.confirmPassword).toHaveBeenCalledWith("u-pm", "correct-password");
      expect(tx.approvalActionLog.create).toHaveBeenCalledTimes(1);
    });

    it("rejects final approval and rolls back when a line exceeds live remaining capacity, naming lineNo & contract", async () => {
      const frozenNodes = [
        {
          name: "董事长/总经理",
          mode: "any",
          roleKeys: ["chairman", "general_manager"],
          approvedRoleKeys: [],
          candidateUserIds: ["u-ch"],
          candidateUserIdsByRole: { chairman: ["u-ch"] },
          protocolVersion: 1,
          executionMode: "parallel",
          paymentPlanParallel: true
        }
      ];

      const tx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            code: "ZJJH-20261218-001",
            projectId,
            status: "in_approval",
            currentApprovalInstanceId: "inst-1",
            project: { id: projectId, name: "测试项目", contractingMode: "self_operated" },
            items: [
              {
                id: "item-1",
                lineNo: 1,
                paymentSubjectType: "our_company",
                sourceType: "settlement",
                contractId: "c-1",
                contractVersionId: "cv-1",
                settlementId: "s-1",
                contractTypeKeySnapshot: "labor_subcontract",
                contractNameSnapshot: "主体劳务合同",
                payeeNameSnapshot: "劳务公司",
                plannedPayerAccountScopeKey: scopeCompanyA,
                plannedPayerAccountNameSnapshot: "建工一公司",
                requestedAmountCents: 500000n,
                paymentRequestId: "pr-1"
              }
            ]
          }),
          update: jest.fn()
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            businessType: "project_fund_plan",
            businessId: "plan-1",
            flowType: "payment_plan.approve",
            status: "in_progress",
            applicantUserId: "u-submitter",
            frozenNodes
          }),
          update: jest.fn()
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "pos-ch", projectId: null }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-ch", key: "chairman" }])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "u-ch", isActive: true }]),
          findUnique: jest.fn().mockResolvedValue({ id: "u-ch", name: "董事长" })
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([{ id: companyAId, name: "建工一公司", isActive: true }])
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-1",
            projectId,
            name: "主体劳务合同",
            contractTypeKey: "labor_subcontract",
            voidedAt: null
          })
        },
        contractVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: companyAId
          })
        },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "ptv-1", status: "effective" })
        },
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "s-1",
            contractId: "c-1",
            status: "effective",
            payableAmountCents: 600000n,
            paidAmountCents: 400000n // only 200,000 remaining, plan asks 500,000!
          })
        },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([]),
          update: jest.fn()
        },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: {
          findMany: jest.fn().mockResolvedValue([])
        },
        $queryRaw: jest.fn().mockImplementation((sqlObj: { strings?: string[] }) => {
          const text = (sqlObj?.strings ?? []).join("");
          if (text.includes('FROM "User"')) {
            return Promise.resolve([{ id: "u-ch", isActive: true, name: "董事长" }]);
          }
          if (text.includes('FROM "HandwrittenSignatureVersion"')) {
            return Promise.resolve([{ id: "sig-v1", fileId: "sig-f1", contentSha256: validSha256 }]);
          }
          if (text.includes('FROM "FileObject"')) {
            return Promise.resolve([{ id: "sig-f1", contentSha256: validSha256, storageStatus: "active" }]);
          }
          return Promise.resolve([]);
        })
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };
      const balanceService = new PaymentPlanBalanceService(prisma as never);
      const service = new PaymentPlanService(
        prisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["chairman"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        balanceService
      );

      await expect(service.approve("plan-1", {}, "u-ch")).rejects.toThrow(ConflictException);
      await expect(service.approve("plan-1", {}, "u-ch")).rejects.toThrow("第 1 行（主体劳务合同）");
      expect(tx.paymentRequest.update).not.toHaveBeenCalled();
      expect(tx.paymentPlan.update).not.toHaveBeenCalled();
    });

    it("withdraws plan, releases child PaymentRequests to draft, and abandons removed draft lines on resubmit", async () => {
      const updatedAt = new Date("2026-12-18T08:00:00.000Z");
      const draftUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const itemUpdates: Array<{ where: unknown; data: unknown }> = [];

      // 1. Test withdraw releases bound child PRs to draft and clears item.paymentRequestId
      const withdrawTx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            code: "ZJJH-20261218-001",
            projectId,
            status: "in_approval",
            currentApprovalInstanceId: "inst-1",
            submittedByUserId: "u-submitter",
            createdByUserId: "u-submitter",
            items: [
              { id: "item-1", paymentRequestId: "pr-keep" },
              { id: "item-2", paymentRequestId: "pr-removed" }
            ]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            applicantUserId: "u-submitter",
            status: "in_progress"
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalActionLog: { create: jest.fn().mockResolvedValue({}) },
        paymentPlanItem: {
          update: jest.fn(async (args) => {
            itemUpdates.push(args);
            return {};
          })
        },
        paymentRequest: { updateMany: draftUpdateMany }
      };

      const withdrawService = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(withdrawTx)) } as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        { getBalancePreview: jest.fn() } as never
      );
      jest.spyOn(withdrawService, "detail").mockResolvedValue({} as never);

      await withdrawService.withdraw("plan-1", { reason: "调整金额" }, "u-submitter");

      expect(draftUpdateMany).toHaveBeenCalledWith({
        where: { id: { in: ["pr-keep", "pr-removed"] }, status: "approval_pending" },
        data: { status: "draft" }
      });
      expect(itemUpdates).toEqual([
        { where: { id: "item-1" }, data: { lastPaymentRequestId: "pr-keep", paymentRequestId: null } },
        { where: { id: "item-2" }, data: { lastPaymentRequestId: "pr-removed", paymentRequestId: null } }
      ]);

      // 2. Test resubmit with item-2 deleted -> pr-keep reused, pr-removed abandoned
      const abandonUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const prReuseUpdate = jest.fn().mockResolvedValue({ id: "pr-keep" });
      const resubmitTx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            code: "ZJJH-20261218-001",
            projectId,
            title: "测试资金计划",
            periodType: "weekly",
            periodStartDate: "2026-12-14",
            periodEndDate: "2026-12-20",
            remark: null,
            status: "withdrawn",
            submissionCount: 1,
            updatedAt,
            project: { id: projectId, name: "测试项目", contractingMode: "self_operated" },
            items: [
              {
                id: "item-1",
                lineNo: 1,
                paymentSubjectType: "our_company",
                sourceType: "settlement",
                contractId: "c-1",
                contractVersionId: "cv-1",
                affiliateContractLedgerId: null,
                affiliateContractFactId: null,
                settlementId: "s-1",
                signedSettlementId: null,
                affiliateSettlementFactId: null,
                contractTypeKeySnapshot: "labor_subcontract",
                contractNameSnapshot: "劳务合同",
                payeeNameSnapshot: "乙方",
                plannedPayerAccountScopeKey: scopeCompanyA,
                plannedPayerAccountNameSnapshot: "建工一公司",
                requestedAmountCents: 100000n,
                paymentMatter: null,
                amountCalculationExplanation: null,
                remark: null,
                paymentRequestId: null,
                lastPaymentRequestId: "pr-keep"
              }
            ]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([{ id: companyAId, name: "建工一公司", isActive: true }])
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-1",
            projectId,
            name: "劳务合同",
            contractTypeKey: "labor_subcontract",
            voidedAt: null
          })
        },
        contractVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: companyAId
          })
        },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
        paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue({ id: "ptv-1", status: "effective" }) },
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "s-1",
            contractId: "c-1",
            status: "effective",
            payableAmountCents: 500000n,
            paidAmountCents: 0n
          })
        },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockImplementation((sqlObj: { strings?: string[] }) => {
          const text = (sqlObj?.strings ?? []).join("");
          if (text.includes('FROM "UserPosition"') || text.includes('FROM "ProjectMember"')) {
            return Promise.resolve([
              { userId: "u-pm", roleKey: "project_manager" },
              { userId: "u-cd", roleKey: "contract_director" },
              { userId: "u-fd", roleKey: "finance_director" },
              { userId: "u-dgm", roleKey: "deputy_general_manager" },
              { userId: "u-comp", roleKey: "comprehensive_director" },
              { userId: "u-ch", roleKey: "chairman" }
            ]);
          }
          return Promise.resolve([]);
        }),
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "p-pm", key: "project_manager" },
            { id: "p-cd", key: "contract_director" },
            { id: "p-fd", key: "finance_director" },
            { id: "p-dgm", key: "deputy_general_manager" },
            { id: "p-comp", key: "comprehensive_director" },
            { id: "p-ch", key: "chairman" }
          ])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "u-cd", positionId: "p-cd", projectId: null },
            { userId: "u-fd", positionId: "p-fd", projectId: null },
            { userId: "u-dgm", positionId: "p-dgm", projectId: null },
            { userId: "u-comp", positionId: "p-comp", projectId: null },
            { userId: "u-ch", positionId: "p-ch", projectId: null }
          ])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([{ userId: "u-pm", positionKey: "project_manager" }]) },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-pm" },
            { id: "u-cd" },
            { id: "u-fd" },
            { id: "u-dgm" },
            { id: "u-comp" },
            { id: "u-ch" }
          ])
        },
        paymentRequest: {
          findMany: jest.fn().mockImplementation(({ where }) => {
            if (where?.paymentPlanId === "plan-1" && where?.status === "draft") {
              return Promise.resolve([
                {
                  id: "pr-keep",
                  projectId,
                  sourceType: "settlement",
                  paymentSubjectType: "our_company",
                  contractId: "c-1",
                  contractVersionId: "cv-1",
                  paymentTermsVersionId: "ptv-1",
                  paymentTermsStageId: null,
                  settlementId: "s-1",
                  signedSettlementId: null,
                  affiliateContractFactId: null,
                  affiliateContractLedgerId: null,
                  affiliateSettlementFactId: null,
                  contractDueBasis: null
                },
                {
                  id: "pr-removed",
                  projectId,
                  sourceType: "settlement",
                  paymentSubjectType: "our_company",
                  contractId: "c-2",
                  contractVersionId: "cv-2",
                  paymentTermsVersionId: "ptv-2",
                  paymentTermsStageId: null,
                  settlementId: "s-2",
                  signedSettlementId: null,
                  affiliateContractFactId: null,
                  affiliateContractLedgerId: null,
                  affiliateSettlementFactId: null,
                  contractDueBasis: null
                }
              ]);
            }
            return Promise.resolve([]);
          }),
          update: prReuseUpdate,
          updateMany: abandonUpdateMany
        },
        paymentPlanItem: { update: jest.fn().mockResolvedValue({}) },
        approvalInstance: { create: jest.fn().mockResolvedValue({ id: "inst-2" }) }
      };

      const resubmitPrisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(resubmitTx))
      };
      const submitTransitionNotices = {
        queue: jest.fn().mockResolvedValue(true),
        afterCommit: jest.fn().mockResolvedValue(undefined)
      };
      const submitSms = { sendDutyIntent: jest.fn() };
      const resubmitService = new PaymentPlanService(
        resubmitPrisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn().mockResolvedValue("FK-20261218-001") } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        new PaymentPlanBalanceService(resubmitPrisma as never),
        undefined,
        submitSms as never,
        undefined,
        undefined,
        submitTransitionNotices as never
      );
      jest.spyOn(resubmitService, "detail").mockResolvedValue({} as never);

      await resubmitService.submit(
        "plan-1",
        { expectedUpdatedAt: updatedAt.toISOString() },
        "u-submitter"
      );

      expect(submitTransitionNotices.queue).toHaveBeenCalledWith(
        resubmitTx,
        "inst-2",
        "u-submitter",
        false
      );
      expect(submitTransitionNotices.afterCommit).toHaveBeenCalledTimes(1);
      expect(submitSms.sendDutyIntent).not.toHaveBeenCalled();

      expect(prReuseUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "pr-keep" },
          data: expect.objectContaining({ status: "approval_pending", requestedAmountCents: 100000n })
        })
      );
      expect(abandonUpdateMany).toHaveBeenCalledWith({
        where: { id: { in: ["pr-removed"] }, status: "draft" },
        data: expect.objectContaining({
          status: "abandoned",
          abandonedByUserId: "u-submitter"
        })
      });
    });

    it("rejects plan with mandatory reason, releases child PaymentRequests, and sends payment-domain rejection SMS", async () => {
      const sms = { sendDutyIntent: jest.fn().mockResolvedValue({ status: "accepted" }) };
      const tx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            code: "ZJJH-20261218-001",
            title: "第 51 周资金计划",
            projectId,
            status: "in_approval",
            currentApprovalInstanceId: "inst-1",
            project: { name: "示范项目" },
            items: [{ id: "item-1", paymentRequestId: "pr-1" }]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            applicantUserId: "u-submitter",
            status: "in_progress",
            frozenNodes: [
              {
                name: "财务主管",
                mode: "any",
                roleKeys: ["finance_director"],
                approvedRoleKeys: [],
                candidateUserIds: ["u-fd"],
                candidateUserIdsByRole: { finance_director: ["u-fd"] },
                protocolVersion: 1,
                executionMode: "parallel",
                paymentPlanParallel: true
              }
            ]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd", projectId: null }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "u-fd", isActive: true }]),
          findUnique: jest.fn().mockResolvedValue({ id: "u-submitter", name: "经办人", phone: "13800138000" })
        },
        approvalActionLog: { create: jest.fn().mockResolvedValue({}) },
        paymentPlanItem: { update: jest.fn().mockResolvedValue({}) },
        paymentRequest: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }
      };

      const service = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx)) } as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        { getBalancePreview: jest.fn() } as never,
        undefined,
        sms as never
      );
      jest.spyOn(service, "detail").mockResolvedValue({} as never);

      await expect(service.reject("plan-1", { reason: "   " }, "u-fd")).rejects.toThrow(
        BadRequestException
      );

      await service.reject("plan-1", { reason: "金额需复核" }, "u-fd");

      expect(tx.paymentPlan.update).toHaveBeenCalledWith({
        where: { id: "plan-1" },
        data: { status: "rejected" }
      });
      expect(tx.paymentRequest.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["pr-1"] }, status: "approval_pending" },
        data: { status: "draft" }
      });
      expect(sms.sendDutyIntent).toHaveBeenCalledWith(
        "13800138000",
        expect.objectContaining({
          smsRoute: { domain: "payment", kind: "rejected" }
        })
      );
    });

    it("supports formal system Contract(signingSubjectType='affiliate') with confirmed opening settlement on create & submit", async () => {
      const updatedAt = new Date("2026-12-21T02:00:00.000Z");
      const createdPlanItems: unknown[] = [];
      const createdPaymentRequests: unknown[] = [];

      const createTx = {
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: projectId,
            name: "草海二标",
            contractingMode: "affiliate"
          })
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([{ id: companyAId, name: "建工一公司", isActive: true }])
        },
        contract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-aff-1",
              projectId,
              name: "商混采购合同",
              counterparty: "滇中商混公司",
              contractTypeKey: "material_purchase",
              voidedAt: null
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cv-aff-1",
              contractId: "c-aff-1",
              versionNo: 1,
              signingSubjectType: "affiliate",
              status: "effective"
            }
          ])
        },
        projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
        paymentPlan: {
          create: jest.fn().mockImplementation(({ data }) => {
            createdPlanItems.push(...(data.items?.create ?? []));
            return Promise.resolve({ id: "plan-aff-1", code: "ZJJH-20261221-001", ...data });
          })
        }
      };

      const createPrisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(createTx))
      };
      const createService = new PaymentPlanService(
        createPrisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn().mockResolvedValue("ZJJH-20261221-001") } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        new PaymentPlanBalanceService(createPrisma as never)
      );
      jest.spyOn(createService, "detail").mockResolvedValue({ plan: { id: "plan-aff-1" } } as never);

      // Rejects plannedPayerAccountScopeKey for system affiliate contract
      await expect(
        createService.create(
          {
            projectId,
            periodType: "weekly",
            periodStartDate: "2026-12-21",
            periodEndDate: "2026-12-27",
            items: [
              {
                paymentSubjectType: "affiliate",
                sourceType: "settlement",
                contractId: "c-aff-1",
                contractVersionId: "cv-aff-1",
                settlementId: "s-open-1",
                plannedPayerAccountScopeKey: scopeCompanyA,
                requestedAmountCents: "500000"
              }
            ]
          },
          "u-submitter"
        )
      ).rejects.toThrow(BadRequestException);

      // Rejects contract_advance for system affiliate contract
      await expect(
        createService.create(
          {
            projectId,
            periodType: "weekly",
            periodStartDate: "2026-12-21",
            periodEndDate: "2026-12-27",
            items: [
              {
                paymentSubjectType: "affiliate",
                sourceType: "contract_advance",
                contractId: "c-aff-1",
                contractVersionId: "cv-aff-1",
                requestedAmountCents: "500000"
              }
            ]
          },
          "u-submitter"
        )
      ).rejects.toThrow(BadRequestException);

      // Succeeds for system affiliate contract with confirmed opening settlement
      await createService.create(
        {
          projectId,
          periodType: "weekly",
          periodStartDate: "2026-12-21",
          periodEndDate: "2026-12-27",
          items: [
            {
              paymentSubjectType: "affiliate",
              sourceType: "settlement",
              contractId: "c-aff-1",
              contractVersionId: "cv-aff-1",
              settlementId: "s-open-1",
              requestedAmountCents: "500000"
            }
          ]
        },
        "u-submitter"
      );

      expect(createdPlanItems).toEqual([
        expect.objectContaining({
          paymentSubjectType: "affiliate",
          sourceType: "settlement",
          contractId: "c-aff-1",
          contractVersionId: "cv-aff-1",
          settlementId: "s-open-1",
          affiliateContractLedgerId: null,
          plannedPayerAccountScopeKey: null,
          requestedAmountCents: 500000n
        })
      ]);

      // Now verify submit creates child PaymentRequest with paymentSubjectType='affiliate', contractId, settlementId
      const submitTx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-aff-1",
            code: "ZJJH-20261221-001",
            projectId,
            title: "草海二标资金计划",
            periodType: "weekly",
            periodStartDate: "2026-12-21",
            periodEndDate: "2026-12-27",
            remark: null,
            status: "draft",
            submissionCount: 0,
            updatedAt,
            project: { id: projectId, name: "草海二标", contractingMode: "affiliate" },
            items: [
              {
                id: "item-aff-1",
                lineNo: 1,
                paymentSubjectType: "affiliate",
                sourceType: "settlement",
                contractId: "c-aff-1",
                contractVersionId: "cv-aff-1",
                affiliateContractLedgerId: null,
                affiliateContractFactId: null,
                settlementId: "s-open-1",
                signedSettlementId: null,
                affiliateSettlementFactId: null,
                contractTypeKeySnapshot: "material_purchase",
                contractNameSnapshot: "商混采购合同",
                payeeNameSnapshot: "滇中商混公司",
                plannedPayerAccountScopeKey: null,
                plannedPayerAccountNameSnapshot: null,
                requestedAmountCents: 500000n,
                paymentMatter: null,
                amountCalculationExplanation: null,
                remark: null,
                paymentRequestId: null,
                lastPaymentRequestId: null
              }
            ]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-aff-1",
            projectId,
            name: "商混采购合同",
            contractTypeKey: "material_purchase",
            voidedAt: null
          })
        },
        contractVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "cv-aff-1",
            contractId: "c-aff-1",
            status: "effective",
            signingSubjectType: "affiliate",
            companyEntityIdSnapshot: null
          })
        },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "ct-1",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: new Date("2026-12-01T00:00:00.000Z")
          }),
          findUnique: jest.fn().mockResolvedValue({
            id: "ct-1",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: new Date("2026-12-01T00:00:00.000Z")
          })
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "ptv-aff-1", status: "effective" })
        },
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "s-open-1",
            contractId: "c-aff-1",
            code: "HT-OPEN-001",
            sourceType: "historical_takeover",
            status: "effective",
            payableAmountCents: 16320000n,
            paidAmountCents: 0n
          })
        },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockImplementation((sqlObj: { strings?: string[] }) => {
          const text = (sqlObj?.strings ?? []).join("");
          if (text.includes('FROM "UserPosition"') || text.includes('FROM "ProjectMember"')) {
            return Promise.resolve([
              { userId: "u-pm", roleKey: "project_manager" },
              { userId: "u-cd", roleKey: "contract_director" },
              { userId: "u-fd", roleKey: "finance_director" },
              { userId: "u-dgm", roleKey: "deputy_general_manager" },
              { userId: "u-mat", roleKey: "material_director" },
              { userId: "u-ch", roleKey: "chairman" }
            ]);
          }
          return Promise.resolve([]);
        }),
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "p-pm", key: "project_manager" },
            { id: "p-cd", key: "contract_director" },
            { id: "p-fd", key: "finance_director" },
            { id: "p-dgm", key: "deputy_general_manager" },
            { id: "p-mat", key: "material_director" },
            { id: "p-ch", key: "chairman" }
          ])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "u-cd", positionId: "p-cd", projectId: null },
            { userId: "u-fd", positionId: "p-fd", projectId: null },
            { userId: "u-dgm", positionId: "p-dgm", projectId: null },
            { userId: "u-mat", positionId: "p-mat", projectId: null },
            { userId: "u-ch", positionId: "p-ch", projectId: null }
          ])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([{ userId: "u-pm", positionKey: "project_manager" }])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-pm" },
            { id: "u-cd" },
            { id: "u-fd" },
            { id: "u-dgm" },
            { id: "u-mat" },
            { id: "u-ch" }
          ])
        },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockImplementation(({ data }) => {
            createdPaymentRequests.push(data);
            return Promise.resolve({ id: "pr-aff-1", ...data });
          })
        },
        paymentPlanItem: { update: jest.fn().mockResolvedValue({}) },
        approvalInstance: { create: jest.fn().mockResolvedValue({ id: "inst-aff-1" }) }
      };

      const submitPrisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(submitTx))
      };
      const submitService = new PaymentPlanService(
        submitPrisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn().mockResolvedValue("FK-20261221-001") } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        new PaymentPlanBalanceService(submitPrisma as never)
      );
      jest.spyOn(submitService, "detail").mockResolvedValue({ plan: { id: "plan-aff-1" } } as never);

      await submitService.submit(
        "plan-aff-1",
        { expectedUpdatedAt: updatedAt.toISOString() },
        "u-submitter"
      );

      expect(createdPaymentRequests).toEqual([
        expect.objectContaining({
          projectId,
          paymentSubjectType: "affiliate",
          sourceType: "settlement",
          contractId: "c-aff-1",
          contractVersionId: "cv-aff-1",
          paymentTermsVersionId: "ptv-aff-1",
          settlementId: "s-open-1",
          requestedAmountCents: 500000n,
          status: "approval_pending",
          paymentPlanId: "plan-aff-1"
        })
      ]);
    });

    it("Wave 2: withdraws plan back to draft, voids withdrawn draft (submissionCount > 0), and keeps legacy withdrawn compatible", async () => {
      const planUpdateCalls: Array<Record<string, unknown>> = [];
      const withdrawTx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-w2",
            code: "ZJJH-20261223-001",
            projectId: "proj-1",
            status: "in_approval",
            currentApprovalInstanceId: "inst-w2",
            submittedByUserId: "u-sub",
            createdByUserId: "u-sub",
            items: [{ id: "item-1", paymentRequestId: "pr-1" }]
          }),
          update: jest.fn().mockImplementation((arg) => {
            planUpdateCalls.push(arg);
            return Promise.resolve({});
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-w2",
            businessType: "project_fund_plan",
            businessId: "plan-w2",
            status: "in_progress",
            applicantUserId: "u-sub",
            frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalActionLog: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({})
        },
        paymentRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 })
        },
        paymentPlanItem: {
          update: jest.fn().mockResolvedValue({})
        }
      };
      const service = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(withdrawTx)) } as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        { getBalancePreview: jest.fn() } as never
      );
      jest.spyOn(service, "detail").mockResolvedValue({ plan: { id: "plan-w2", status: "draft" } } as never);

      await service.withdraw("plan-w2", {}, "u-sub");

      expect(planUpdateCalls).toEqual([
        { where: { id: "plan-w2" }, data: { status: "draft" } }
      ]);

      // Withdrawn draft (status=draft, submissionCount=1) MUST be voided, never physically deleted
      const voidPlanUpdate = jest.fn().mockResolvedValue({});
      const voidPlanDelete = jest.fn().mockResolvedValue({});
      const voidTx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-w2",
            code: "ZJJH-20261223-001",
            projectId: "proj-1",
            status: "draft",
            submissionCount: 1,
            createdByUserId: "u-sub"
          }),
          update: voidPlanUpdate,
          delete: voidPlanDelete
        },
        paymentRequest: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }
      };
      const voidService = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(voidTx)) } as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        { getBalancePreview: jest.fn() } as never
      );

      const voidResult = await voidService.removeOrVoid("plan-w2", { reason: "作废重编" }, "u-sub");
      expect(voidResult).toEqual({ deleted: false, voided: true, id: "plan-w2" });
      expect(voidPlanDelete).not.toHaveBeenCalled();
      expect(voidPlanUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "plan-w2" },
          data: expect.objectContaining({ status: "voided", voidReason: "作废重编" })
        })
      );
    });

    it("Wave 2: allows switching projectId in draft, enforces target project permission, and deletes old items before updating PaymentPlan.projectId", async () => {
      const opOrder: string[] = [];
      const companyAId = "11111111-1111-4111-8111-111111111111";
      const planUpdateMock = jest.fn().mockImplementation((arg) => {
        opOrder.push("paymentPlan.update");
        return Promise.resolve(arg);
      });
      const itemDeleteManyMock = jest.fn().mockImplementation(() => {
        opOrder.push("paymentPlanItem.deleteMany");
        return Promise.resolve({ count: 1 });
      });
      const prAbandonMock = jest.fn().mockImplementation(() => {
        opOrder.push("paymentRequest.updateMany");
        return Promise.resolve({ count: 1 });
      });

      const tx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-switch",
            code: "ZJJH-20261223-002",
            projectId: "proj-old",
            title: "旧项目计划",
            periodType: "weekly",
            periodStartDate: "2026-12-21",
            periodEndDate: "2026-12-27",
            remark: null,
            status: "draft",
            submissionCount: 1,
            project: { id: "proj-old", name: "旧项目", contractingMode: "self_operated" },
            items: [
              {
                id: "old-item-1",
                paymentSubjectType: "our_company",
                sourceType: "settlement",
                contractId: "c-old",
                affiliateContractLedgerId: null,
                lastPaymentRequestId: "pr-old"
              }
            ]
          }),
          update: planUpdateMock
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "proj-new",
            name: "新项目",
            contractingMode: "self_operated"
          })
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([{ id: companyAId, name: "建工一公司", isActive: true }])
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-new",
            projectId: "proj-new",
            name: "新项目劳务合同",
            contractTypeKey: "labor_subcontract",
            voidedAt: null
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-new",
              projectId: "proj-new",
              name: "新项目劳务合同",
              contractTypeKey: "labor_subcontract",
              counterparty: "新项目乙方"
            }
          ])
        },
        contractVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "cv-new",
            contractId: "c-new",
            status: "effective",
            signingSubjectType: "our_company",
            counterpartyName: "新项目乙方"
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cv-new",
              contractId: "c-new",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              counterpartyName: "新项目乙方"
            }
          ])
        },
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "s-new",
            contractId: "c-new",
            status: "effective"
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "s-new",
              contractId: "c-new",
              status: "effective"
            }
          ])
        },
        paymentPlanItem: { deleteMany: itemDeleteManyMock },
        paymentRequest: { updateMany: prAbandonMock }
      };

      // Unauthorized target project must be rejected before mutating anything
      const deniedVisibility = {
        effectiveRoleKeys: jest
          .fn()
          .mockResolvedValueOnce(["contract_director"])
          .mockResolvedValueOnce(["finance_staff"])
      };
      const deniedService = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(tx)) } as never,
        deniedVisibility as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        { getBalancePreview: jest.fn() } as never
      );
      await expect(
        deniedService.update(
          "plan-switch",
          { projectId: "proj-new", items: [] },
          "u-editor"
        )
      ).rejects.toThrow(ForbiddenException);
      expect(itemDeleteManyMock).not.toHaveBeenCalled();

      // Authorized switch deletes items first, then updates projectId + writes new items without reusing old lastPaymentRequestId
      const balanceMock = {
        getBalancePreview: jest.fn(),
        listActivePayerAccounts: jest.fn().mockResolvedValue([
          { scopeKey: `company:${companyAId}`, name: "建工一公司", kind: "company", active: true }
        ])
      };
      const allowedService = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(tx)) } as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        balanceMock as never
      );
      jest.spyOn(allowedService, "detail").mockResolvedValue({ plan: { id: "plan-switch", projectId: "proj-new" } } as never);

      await allowedService.update(
        "plan-switch",
        {
          projectId: "proj-new",
          items: [
            {
              paymentSubjectType: "our_company",
              sourceType: "settlement",
              contractId: "c-new",
              settlementId: "s-new",
              plannedPayerAccountScopeKey: `company:${companyAId}`,
              requestedAmountCents: "50000"
            }
          ]
        },
        "u-editor"
      );

      expect(opOrder).toEqual([
        "paymentRequest.updateMany",
        "paymentPlanItem.deleteMany",
        "paymentPlan.update"
      ]);
      expect(planUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "plan-switch" },
          data: expect.objectContaining({
            projectId: "proj-new",
            items: {
              create: [
                expect.objectContaining({
                  contractId: "c-new",
                  lastPaymentRequestId: null
                })
              ]
            }
          })
        })
      );

      // Switching draft to an inactive project must be rejected with 400
      const inactiveTx = {
        ...tx,
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "proj-inactive",
            name: "已停用项目",
            contractingMode: "self_operated",
            isActive: false
          })
        }
      };
      const inactiveService = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(inactiveTx)) } as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        balanceMock as never
      );
      await expect(
        inactiveService.update(
          "plan-switch",
          { projectId: "proj-inactive", items: [] },
          "u-editor"
        )
      ).rejects.toThrow("目标项目不存在或已停用");
    });

    it("checks each settlementId independently when a plan references two settlements on the same contract, and scopes sumOwnPendingCentsForContract by sourceType", async () => {
      const validSha256 = "a".repeat(64);
      const tx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-multi-s",
            code: "ZJJH-20261224-001",
            projectId,
            status: "in_approval",
            currentApprovalInstanceId: "inst-multi-s",
            project: { id: projectId, name: "测试项目", contractingMode: "self_operated" },
            items: [
              {
                id: "item-1",
                lineNo: 1,
                paymentSubjectType: "our_company",
                sourceType: "settlement",
                contractId: "c-1",
                contractVersionId: "cv-1",
                settlementId: "s-1",
                contractNameSnapshot: "分包合同",
                plannedPayerAccountScopeKey: `company:${companyAId}`,
                requestedAmountCents: 100_000n,
                paymentRequestId: "pr-s1"
              },
              {
                id: "item-2",
                lineNo: 2,
                paymentSubjectType: "our_company",
                sourceType: "settlement",
                contractId: "c-1",
                contractVersionId: "cv-1",
                settlementId: "s-2",
                contractNameSnapshot: "分包合同",
                plannedPayerAccountScopeKey: `company:${companyAId}`,
                requestedAmountCents: 200_000n,
                paymentRequestId: "pr-s2"
              }
            ]
          }),
          update: jest.fn()
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-multi-s",
            businessType: "project_fund_plan",
            businessId: "plan-multi-s",
            flowType: "payment_plan.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "董事长/总经理终审",
                mode: "any",
                roleKeys: ["chairman", "general_manager"],
                protocolVersion: 1,
                executionMode: "serial",
                candidatePolicy: "current_role_scope",
                candidateUserIds: ["u-ch"],
                candidateUserIdsByRole: { chairman: ["u-ch"] },
                approvedRoleKeys: []
              }
            ],
            applicantUserId: "u-applicant"
          }),
          update: jest.fn()
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "pos-ch", projectId: null }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-ch", key: "chairman" }])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "u-ch", isActive: true }]),
          findUnique: jest.fn().mockResolvedValue({ id: "u-ch", name: "董事长" })
        },
        approvalActionLog: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: projectId,
            name: "测试项目",
            contractingMode: "self_operated",
            isActive: true
          })
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([{ id: companyAId, name: "建工总公司", isActive: true }])
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-1",
            projectId,
            name: "分包合同",
            contractTypeKey: "labor_subcontract",
            voidedAt: null
          })
        },
        contractVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: companyAId,
            amountCents: 500_000n,
            amountLimitType: "capped"
          })
        },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
        paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue({ id: "ptv-1", status: "effective" }) },
        settlement: {
          findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => {
            if (where.id === "s-1") {
              return { id: "s-1", contractId: "c-1", status: "effective", payableAmountCents: 300_000n, paidAmountCents: 0n };
            }
            // s-2 only has 50,000 remaining, while item-2 requests 200,000!
            return { id: "s-2", contractId: "c-1", status: "effective", payableAmountCents: 150_000n, paidAmountCents: 100_000n };
          })
        },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockImplementation((sqlObj: { strings?: string[] }) => {
          const text = (sqlObj?.strings ?? []).join("");
          if (text.includes('FROM "User"')) return Promise.resolve([{ id: "u-ch", isActive: true, name: "董事长" }]);
          if (text.includes('FROM "HandwrittenSignatureVersion"')) return Promise.resolve([{ id: "sig-v1", fileId: "sig-f1", contentSha256: validSha256 }]);
          if (text.includes('FROM "FileObject"')) return Promise.resolve([{ id: "sig-f1", contentSha256: validSha256, storageStatus: "active" }]);
          return Promise.resolve([]);
        })
      };

      const prisma = { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx)) };
      const balanceService = new PaymentPlanBalanceService(prisma as never);
      const service = new PaymentPlanService(
        prisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["chairman"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        balanceService
      );

      await expect(service.approve("plan-multi-s", {}, "u-ch")).rejects.toThrow("第 2 行（分包合同）超过结算可付余额");

      // Also verify sumOwnPendingCentsForContract isolates by sourceType
      const ownPending = (
        service as unknown as {
          sumOwnPendingCentsForContract: (
            t: unknown,
            ids: ReadonlySet<string>,
            items: Array<{ contractId: string; sourceType: string; paymentRequestId: string; requestedAmountCents: bigint }>,
            contractId: string,
            sourceType?: string
          ) => bigint;
        }
      ).sumOwnPendingCentsForContract(
        tx,
        new Set(["pr-adv", "pr-ss"]),
        [
          { contractId: "c-1", sourceType: "contract_advance", paymentRequestId: "pr-adv", requestedAmountCents: 100_000n },
          { contractId: "c-1", sourceType: "signed_settlement", paymentRequestId: "pr-ss", requestedAmountCents: 50_000n }
        ],
        "c-1",
        "signed_settlement"
      );
      expect(ownPending).toBe(50_000n);
    });
  });

  describe("upward contract & bridged supplement carrier isolation (create / submit / approve / detail)", () => {
    it("blocks #682 Option A upward, v2-changed historical upward, V2 upward, and bridged supplement carriers on create while allowing valid inside/affiliate contracts", async () => {
      const contractsById = new Map<
        string,
        { id: string; name: string; contractTypeKey: string; counterparty: string }
      >([
        [
          "c-up-682",
          {
            id: "c-up-682",
            name: "历史接管对上总包合同",
            contractTypeKey: "general_contract",
            counterparty: "施工总包单位"
          }
        ],
        [
          "c-up-v2-chg",
          {
            id: "c-up-v2-chg",
            name: "历史对上变更v2合同",
            contractTypeKey: "general_contract",
            counterparty: "施工总包单位"
          }
        ],
        [
          "c-up-v2",
          {
            id: "c-up-v2",
            name: "V2原生对上合同",
            contractTypeKey: "general_contract",
            counterparty: "业主单位"
          }
        ],
        [
          "c-bridged",
          {
            id: "c-bridged",
            name: "已并入补充协议",
            contractTypeKey: "change_supplement",
            counterparty: "供应商甲"
          }
        ],
        [
          "c-inside-ok",
          {
            id: "c-inside-ok",
            name: "真表内材料合同",
            contractTypeKey: "material_purchase",
            counterparty: "钢材公司"
          }
        ],
        [
          "c-aff-ok",
          {
            id: "c-aff-ok",
            name: "真表外商混合同",
            contractTypeKey: "material_purchase",
            counterparty: "商混公司"
          }
        ]
      ]);

      const effectiveVersionsByContractId = new Map<
        string,
        {
          id: string;
          contractId: string;
          status: string;
          signingSubjectType: string;
          companyEntityIdSnapshot: string | null;
          draftData: unknown;
        }
      >([
        [
          "c-up-682",
          {
            id: "cv-up-682",
            contractId: "c-up-682",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: companyAId,
            draftData: { historicalTakeover: true, relationship: "upward" }
          }
        ],
        [
          "c-up-v2-chg",
          {
            id: "cv-up-v2-chg-v2",
            contractId: "c-up-v2-chg",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: companyAId,
            draftData: { historicalTakeover: true }
          }
        ],
        [
          "c-up-v2",
          {
            id: "cv-up-v2",
            contractId: "c-up-v2",
            status: "effective",
            signingSubjectType: "upward",
            companyEntityIdSnapshot: companyAId,
            draftData: {}
          }
        ],
        [
          "c-bridged",
          {
            id: "cv-bridged",
            contractId: "c-bridged",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: companyAId,
            draftData: {
              simpleOriginalContractConvergence: {
                originalContractId: "c-inside-ok",
                signedChangeId: "sc-1"
              }
            }
          }
        ],
        [
          "c-inside-ok",
          {
            id: "cv-inside-ok",
            contractId: "c-inside-ok",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: companyAId,
            draftData: { historicalTakeover: true }
          }
        ],
        [
          "c-aff-ok",
          {
            id: "cv-aff-ok",
            contractId: "c-aff-ok",
            status: "effective",
            signingSubjectType: "affiliate",
            companyEntityIdSnapshot: null,
            draftData: {}
          }
        ]
      ]);

      const tx = {
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: projectId,
            name: "隔离项目",
            contractingMode: "external_construction_enterprise"
          })
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([{ id: companyAId, name: "建工一公司", isActive: true }])
        },
        contract: {
          findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
            where.id.in.map((id) => contractsById.get(id)).filter(Boolean)
          )
        },
        contractVersion: {
          findMany: jest.fn(
            async ({ where }: { where: { id?: { in: string[] }; contractId?: { in: string[] } } }) => {
              if (where.id?.in) {
                const rootMap: Record<string, unknown> = {
                  "cv-up-v2-chg-root": { historicalTakeover: true, relationship: "upward" },
                  "cv-inside-ok-root": { historicalTakeover: true, relationship: "downstream" }
                };
                return where.id.in
                  .filter((id) => id in rootMap)
                  .map((id) => ({ id, draftData: rootMap[id] }));
              }
              return (where.contractId?.in ?? [])
                .map((id) => effectiveVersionsByContractId.get(id))
                .filter(Boolean);
            }
          )
        },
        contractTakeover: {
          findMany: jest.fn(async ({ where }: { where: { contractId: { in: string[] } } }) => {
            const rows = [
              { contractId: "c-up-v2-chg", contractVersionId: "cv-up-v2-chg-root" },
              { contractId: "c-inside-ok", contractVersionId: "cv-inside-ok-root" }
            ];
            return rows.filter((r) => where.contractId.in.includes(r.contractId));
          })
        },
        projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
        paymentPlan: {
          create: jest.fn().mockResolvedValue({ id: "plan-ok", code: "ZJJH-20261225-001" })
        }
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };
      const service = new PaymentPlanService(
        prisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn().mockResolvedValue("ZJJH-20261225-001") } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        new PaymentPlanBalanceService(prisma as never)
      );
      jest.spyOn(service, "detail").mockResolvedValue({ plan: { id: "plan-ok" } } as never);

      const baseInput = {
        projectId,
        periodType: "weekly" as const,
        periodStartDate: "2026-12-21",
        periodEndDate: "2026-12-27"
      };

      // 1. #682 Option A historical upward rejected
      await expect(
        service.create(
          {
            ...baseInput,
            items: [
              {
                paymentSubjectType: "our_company",
                sourceType: "signed_settlement",
                contractId: "c-up-682",
                plannedPayerAccountScopeKey: scopeCompanyA,
                requestedAmountCents: "10000"
              }
            ]
          },
          "u-cd"
        )
      ).rejects.toThrow(BadRequestException);

      // 2. v2-changed historical upward (detected via takeover root version) rejected
      await expect(
        service.create(
          {
            ...baseInput,
            items: [
              {
                paymentSubjectType: "our_company",
                sourceType: "signed_settlement",
                contractId: "c-up-v2-chg",
                plannedPayerAccountScopeKey: scopeCompanyA,
                requestedAmountCents: "10000"
              }
            ]
          },
          "u-cd"
        )
      ).rejects.toThrow("对上合同不支持纳入项目资金计划付款");

      // 3. V2 native upward rejected
      await expect(
        service.create(
          {
            ...baseInput,
            items: [
              {
                paymentSubjectType: "our_company",
                sourceType: "signed_settlement",
                contractId: "c-up-v2",
                plannedPayerAccountScopeKey: scopeCompanyA,
                requestedAmountCents: "10000"
              }
            ]
          },
          "u-cd"
        )
      ).rejects.toThrow("对上合同不支持纳入项目资金计划付款");

      // 4. Bridged change supplement carrier rejected
      await expect(
        service.create(
          {
            ...baseInput,
            items: [
              {
                paymentSubjectType: "our_company",
                sourceType: "signed_settlement",
                contractId: "c-bridged",
                plannedPayerAccountScopeKey: scopeCompanyA,
                requestedAmountCents: "10000"
              }
            ]
          },
          "u-cd"
        )
      ).rejects.toThrow("该补充协议已并入原合同");

      expect(tx.paymentPlan.create).not.toHaveBeenCalled();

      // 5. Real inside & real affiliate downstream contracts still succeed
      await service.create(
        {
          ...baseInput,
          items: [
            {
              paymentSubjectType: "our_company",
              sourceType: "signed_settlement",
              contractId: "c-inside-ok",
              plannedPayerAccountScopeKey: scopeCompanyA,
              requestedAmountCents: "10000"
            },
            {
              paymentSubjectType: "affiliate",
              sourceType: "settlement",
              contractId: "c-aff-ok",
              settlementId: "s-aff-1",
              requestedAmountCents: "20000"
            }
          ]
        },
        "u-cd"
      );
      expect(tx.paymentPlan.create).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        label: "#682 Option A historical upward",
        contract: {
          id: "c-up-682",
          projectId,
          name: "历史对上总包合同",
          contractTypeKey: "general_contract",
          voidedAt: null
        },
        version: {
          id: "cv-up-682",
          contractId: "c-up-682",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyAId,
          draftData: { historicalTakeover: true, relationship: "upward" }
        },
        takeoverRows: [],
        rootVersionRows: [],
        expectedMessage: "为对上合同，不支持纳入项目资金计划付款"
      },
      {
        label: "v2-changed historical upward (via takeover root draftData)",
        contract: {
          id: "c-up-v2-chg",
          projectId,
          name: "历史对上变更v2合同",
          contractTypeKey: "general_contract",
          voidedAt: null
        },
        version: {
          id: "cv-up-v2-chg-v2",
          contractId: "c-up-v2-chg",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyAId,
          draftData: { historicalTakeover: true }
        },
        takeoverRows: [{ contractId: "c-up-v2-chg", contractVersionId: "cv-up-v2-chg-root" }],
        rootVersionRows: [
          { id: "cv-up-v2-chg-root", draftData: { historicalTakeover: true, relationship: "upward" } }
        ],
        expectedMessage: "为对上合同，不支持纳入项目资金计划付款"
      },
      {
        label: "V2 native upward",
        contract: {
          id: "c-up-v2",
          projectId,
          name: "V2原生对上合同",
          contractTypeKey: "general_contract",
          voidedAt: null
        },
        version: {
          id: "cv-up-v2",
          contractId: "c-up-v2",
          status: "effective",
          signingSubjectType: "upward",
          companyEntityIdSnapshot: companyAId,
          draftData: {}
        },
        takeoverRows: [],
        rootVersionRows: [],
        expectedMessage: "为对上合同，不支持纳入项目资金计划付款"
      },
      {
        label: "bridged change supplement carrier",
        contract: {
          id: "c-bridged",
          projectId,
          name: "已并入补充协议",
          contractTypeKey: "change_supplement",
          voidedAt: null
        },
        version: {
          id: "cv-bridged",
          contractId: "c-bridged",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyAId,
          draftData: {
            simpleOriginalContractConvergence: {
              originalContractId: "c-inside-ok",
              signedChangeId: "sc-1"
            }
          }
        },
        takeoverRows: [],
        rootVersionRows: [],
        expectedMessage: "为已并入原合同的补充协议，不支持单独纳入项目资金计划付款"
      }
    ])(
      "blocks submit of legacy draft containing $label and never creates a child PaymentRequest",
      async ({ contract, version, takeoverRows, rootVersionRows, expectedMessage }) => {
        const updatedAt = new Date("2026-12-25T08:00:00.000Z");
        const prCreate = jest.fn();
        const tx = {
          paymentPlan: {
            findUnique: jest.fn().mockResolvedValue({
              id: "plan-legacy-upward",
              code: "ZJJH-20261225-002",
              projectId,
              title: "历史草稿资金计划",
              periodType: "weekly",
              periodStartDate: "2026-12-21",
              periodEndDate: "2026-12-27",
              remark: null,
              status: "draft",
              submissionCount: 0,
              updatedAt,
              project: { id: projectId, name: "隔离项目", contractingMode: "self_operated" },
              items: [
                {
                  id: "item-up-1",
                  lineNo: 1,
                  paymentSubjectType: "our_company",
                  sourceType: "signed_settlement",
                  contractId: contract.id,
                  contractVersionId: version.id,
                  affiliateContractLedgerId: null,
                  affiliateContractFactId: null,
                  settlementId: null,
                  signedSettlementId: "ss-1",
                  affiliateSettlementFactId: null,
                  contractTypeKeySnapshot: contract.contractTypeKey,
                  contractNameSnapshot: contract.name,
                  payeeNameSnapshot: "对方单位",
                  plannedPayerAccountScopeKey: scopeCompanyA,
                  plannedPayerAccountNameSnapshot: "建工一公司",
                  requestedAmountCents: 100000n,
                  paymentMatter: null,
                  amountCalculationExplanation: null,
                  remark: null,
                  paymentRequestId: null,
                  lastPaymentRequestId: null
                }
              ]
            })
          },
          companyEntity: {
            findMany: jest.fn().mockResolvedValue([{ id: companyAId, name: "建工一公司", isActive: true }])
          },
          contract: { findUnique: jest.fn().mockResolvedValue(contract) },
          contractVersion: {
            findFirst: jest.fn().mockResolvedValue(version),
            findMany: jest.fn().mockResolvedValue(rootVersionRows)
          },
          contractTakeover: {
            findMany: jest.fn().mockResolvedValue(takeoverRows),
            findFirst: jest.fn().mockResolvedValue(null),
            findUnique: jest.fn().mockResolvedValue(null)
          },
          paymentRequest: { create: prCreate, findMany: jest.fn().mockResolvedValue([]) },
          $queryRaw: jest.fn().mockResolvedValue([])
        };

        const prisma = {
          $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
        };
        const service = new PaymentPlanService(
          prisma as never,
          { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
          { allocateDaily: jest.fn() } as never,
          { record: jest.fn() } as never,
          { confirmPassword: jest.fn() } as never,
          new PaymentPlanBalanceService(prisma as never)
        );

        await expect(
          service.submit("plan-legacy-upward", { expectedUpdatedAt: updatedAt.toISOString() }, "u-cd")
        ).rejects.toThrow(BadRequestException);
        await expect(
          service.submit("plan-legacy-upward", { expectedUpdatedAt: updatedAt.toISOString() }, "u-cd")
        ).rejects.toThrow(expectedMessage);
        expect(prCreate).not.toHaveBeenCalled();
      }
    );

    it("marks legacy draft upward contract items as maxPayableCents='0' and disables canSubmit in detail response", async () => {
      const now = new Date("2026-12-25T08:00:00.000Z");
      const prisma = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-detail-upward",
            code: "ZJJH-20261225-003",
            projectId,
            title: "历史对上草稿详情",
            periodType: "weekly",
            periodStartDate: "2026-12-21",
            periodEndDate: "2026-12-27",
            remark: null,
            status: "draft",
            ourCompanyTotalCents: 100000n,
            affiliateTotalCents: 0n,
            itemCount: 1,
            submissionCount: 0,
            createdByUserId: "u-cd",
            submittedByUserId: null,
            submittedAt: null,
            approvedAt: null,
            currentApprovalInstanceId: null,
            voidedAt: null,
            voidedByUserId: null,
            voidReason: null,
            createdAt: now,
            updatedAt: now,
            project: { id: projectId, name: "隔离项目", contractingMode: "self_operated" },
            items: [
              {
                id: "item-up-detail",
                lineNo: 1,
                paymentSubjectType: "our_company",
                sourceType: "signed_settlement",
                contractId: "c-up-v2-chg",
                contractVersionId: "cv-up-v2-chg-v2",
                affiliateContractLedgerId: null,
                affiliateContractFactId: null,
                settlementId: null,
                signedSettlementId: "ss-1",
                affiliateSettlementFactId: null,
                contractTypeKeySnapshot: "general_contract",
                contractNameSnapshot: "历史对上变更v2合同",
                payeeNameSnapshot: "施工总包单位",
                plannedPayerAccountScopeKey: scopeCompanyA,
                plannedPayerAccountNameSnapshot: "建工一公司",
                requestedAmountCents: 100000n,
                paymentMatter: null,
                amountCalculationExplanation: null,
                remark: null,
                paymentRequestId: null,
                lastPaymentRequestId: null,
                paymentRequest: null
              }
            ]
          })
        },
        user: { findUnique: jest.fn().mockResolvedValue({ name: "合同主管" }) },
        contract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-up-v2-chg",
              projectId,
              contractTypeKey: "general_contract",
              voidedAt: null
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockImplementation(async ({ where }: { where: { id?: { in: string[] } } }) => {
            if (where.id?.in) {
              return [
                {
                  id: "cv-up-v2-chg-root",
                  draftData: { historicalTakeover: true, relationship: "upward" }
                }
              ];
            }
            return [
              {
                id: "cv-up-v2-chg-v2",
                contractId: "c-up-v2-chg",
                status: "effective",
                signingSubjectType: "our_company",
                draftData: { historicalTakeover: true }
              }
            ];
          })
        },
        contractTakeover: {
          findMany: jest
            .fn()
            .mockResolvedValue([{ contractId: "c-up-v2-chg", contractVersionId: "cv-up-v2-chg-root" }])
        }
      };

      const service = new PaymentPlanService(
        prisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        {
          getBalancePreview: jest.fn().mockResolvedValue({
            balanceVisibility: "hidden",
            accountBalances: null,
            affiliateFunds: null
          })
        } as never
      );

      const detail = await service.detail("plan-detail-upward", [projectId], "u-cd");
      expect(detail.ourCompanyItems[0]?.maxPayableCents).toBe("0");
      expect(detail.availableActions.canEdit).toBe(true);
      expect(detail.availableActions.canSubmit).toBe(false);
    });

    it("Wave 4A Item 7A: excludes current approved plan's own child PaymentRequests from existingApprovedPendingCents (no double-deduction)", async () => {
      const approvedPlanId = "plan-approved-self";
      const tx = {
        project: { findUnique: jest.fn().mockResolvedValue({ contractingMode: "affiliated" }) },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([{ id: "comp-a", name: "建工一公司", isActive: true }])
        },
        registeredFundAccount: {
          findMany: jest.fn().mockResolvedValue([
            {
              scopeKey: scopeCompanyA,
              registrations: [
                {
                  id: "reg-a",
                  status: "confirmed",
                  version: 1,
                  asOfDate: "2026-12-20",
                  balanceYuan: new Prisma.Decimal("10000.0000"),
                  coveredExecutionIds: [],
                  sources: []
                }
              ]
            }
          ])
        },
        registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        fundAccountBalanceRegistration: { findMany: jest.fn().mockResolvedValue([{ id: "reg-a" }]) },
        fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockImplementation(({ where }) => {
            if (where?.paymentSubjectType === "affiliate") {
              return Promise.resolve([
                {
                  paymentPlanId: approvedPlanId,
                  approvedAmountCents: 600000n,
                  requestedAmountCents: 600000n,
                  paidAmountCents: 0n
                },
                {
                  paymentPlanId: "plan-other",
                  approvedAmountCents: 150000n,
                  requestedAmountCents: 150000n,
                  paidAmountCents: 0n
                },
                {
                  paymentPlanId: null,
                  approvedAmountCents: 50000n,
                  requestedAmountCents: 50000n,
                  paidAmountCents: 0n
                }
              ]);
            }
            return Promise.resolve([
              {
                id: "pr-self",
                paymentPlanId: approvedPlanId,
                approvedAmountCents: 600000n,
                requestedAmountCents: 600000n,
                paidAmountCents: 0n,
                contractVersionId: "cv-1",
                paymentPlanItem: { plannedPayerAccountScopeKey: scopeCompanyA }
              },
              {
                id: "pr-standalone",
                paymentPlanId: null,
                approvedAmountCents: 100000n,
                requestedAmountCents: 100000n,
                paidAmountCents: 0n,
                contractVersionId: "cv-1",
                paymentPlanItem: null
              },
              {
                id: "pr-other-plan",
                paymentPlanId: "plan-other",
                approvedAmountCents: 200000n,
                requestedAmountCents: 200000n,
                paidAmountCents: 50000n,
                contractVersionId: "cv-2",
                paymentPlanItem: { plannedPayerAccountScopeKey: scopeCompanyA }
              }
            ]);
          })
        },
        paymentPlanItem: { findMany: jest.fn().mockResolvedValue([]) },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([{ id: "cv-1", companyEntityIdSnapshot: "comp-a" }])
        },
        projectAffiliateContractFact: {
          findFirst: jest.fn().mockResolvedValue({ affiliateNameSnapshot: "华建施工集团" })
        }
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };
      const operatingProjection = {
        readProjectInTransaction: jest.fn().mockResolvedValue({
          aggregate: {
            actualFunds: { constructionEnterpriseFundsCents: "1000000" },
            restrictions: {
              constructionEnterpriseFrozenFundsCents: "0",
              necessaryExpenseReserveCents: "0",
              projectDisputedFundsCents: "0"
            },
            evidence: { gapFactCount: 0 },
            integrity: { notices: [] }
          }
        })
      };

      const balanceService = new PaymentPlanBalanceService(prisma as never, operatingProjection as never);
      const preview = await balanceService.getBalancePreview({
        projectId,
        actorUserId: "u-fd",
        effectiveRoleKeys: ["finance_director"],
        excludePlanId: approvedPlanId
      });

      const compA = preview.accountBalances!.find((a) => a.scopeKey === scopeCompanyA)!;
      // Standalone (100,000) + other plan remaining (150,000) = 250,000; self plan (600,000) MUST be excluded!
      expect(compA.existingApprovedPendingCents).toBe("250000");
      // Affiliate: other plan (150,000) + standalone (50,000) = 200,000; self plan (600,000) MUST be excluded!
      expect(preview.affiliateFunds!.existingApprovedPendingCents).toBe("200000");
    });

    it("Wave 4A Item 7B: PaymentPlanService.detail computes live maxPayableCents (not null) for eligible items and excludes current plan's own in-transit requests", async () => {
      const now = new Date("2026-12-25T08:00:00.000Z");
      const planId = "plan-live-max-payable";
      const prisma = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: planId,
            code: "ZJJH-20261225-009",
            projectId,
            title: "实时可付上限测试计划",
            periodType: "weekly",
            periodStartDate: "2026-12-21",
            periodEndDate: "2026-12-27",
            remark: null,
            status: "in_approval",
            ourCompanyTotalCents: 350000n,
            affiliateTotalCents: 0n,
            itemCount: 2,
            submissionCount: 1,
            createdByUserId: "u-cd",
            submittedByUserId: "u-cd",
            submittedAt: now,
            approvedAt: null,
            currentApprovalInstanceId: null,
            voidedAt: null,
            voidedByUserId: null,
            voidReason: null,
            createdAt: now,
            updatedAt: now,
            project: { id: projectId, name: "测试项目", contractingMode: "self_operated" },
            items: [
              {
                id: "item-signed-settlement",
                lineNo: 1,
                paymentSubjectType: "our_company",
                sourceType: "signed_settlement",
                contractId: "c-settle",
                contractVersionId: "cv-settle",
                affiliateContractLedgerId: null,
                affiliateContractFactId: null,
                settlementId: null,
                signedSettlementId: "ss-1",
                affiliateSettlementFactId: null,
                contractTypeKeySnapshot: "material_purchase",
                contractNameSnapshot: "钢筋采购合同",
                payeeNameSnapshot: "钢材厂",
                plannedPayerAccountScopeKey: scopeCompanyA,
                plannedPayerAccountNameSnapshot: "建工一公司",
                requestedAmountCents: 300000n,
                paymentMatter: null,
                amountCalculationExplanation: null,
                remark: null,
                paymentRequestId: "pr-self-1",
                lastPaymentRequestId: null,
                paymentRequest: {
                  id: "pr-self-1",
                  code: "FK-SELF-1",
                  status: "approval_pending",
                  paidAmountCents: 0n,
                  remainingWithdrawnCents: null
                }
              },
              {
                id: "item-contract-due",
                lineNo: 2,
                paymentSubjectType: "our_company",
                sourceType: "contract_due",
                contractId: "c-direct",
                contractVersionId: "cv-direct",
                affiliateContractLedgerId: null,
                affiliateContractFactId: null,
                settlementId: null,
                signedSettlementId: null,
                affiliateSettlementFactId: null,
                contractTypeKeySnapshot: "other",
                contractNameSnapshot: "咨询合同",
                payeeNameSnapshot: "咨询机构",
                plannedPayerAccountScopeKey: scopeCompanyA,
                plannedPayerAccountNameSnapshot: "建工一公司",
                requestedAmountCents: 50000n,
                paymentMatter: "阶段费",
                amountCalculationExplanation: "按约",
                remark: null,
                paymentRequestId: "pr-self-2",
                lastPaymentRequestId: null,
                paymentRequest: {
                  id: "pr-self-2",
                  code: "FK-SELF-2",
                  status: "approval_pending",
                  paidAmountCents: 0n,
                  remainingWithdrawnCents: null
                }
              }
            ]
          })
        },
        user: { findUnique: jest.fn().mockResolvedValue({ name: "合同主管" }) },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cv-settle",
              contractId: "c-settle",
              versionNo: 1,
              signingSubjectType: "our_company",
              amountCents: 1000000n,
              amountYuan: new Prisma.Decimal("10000.0000"),
              amountLimitType: "fixed",
              draftData: {}
            },
            {
              id: "cv-direct",
              contractId: "c-direct",
              versionNo: 1,
              signingSubjectType: "our_company",
              amountCents: 200000n,
              amountYuan: new Prisma.Decimal("2000.0000"),
              amountLimitType: "fixed",
              draftData: {}
            }
          ])
        },
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ss-1",
              contractId: "c-settle",
              number: "YSJS-001",
              amountYuan: new Prisma.Decimal("5000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("0.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("5000.0000"),
              confirmationNo: 1n,
              reviewedAt: now
            }
          ])
        },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            // Self plan's in-transit request MUST NOT reduce maxPayableCents
            {
              id: "pr-self-1",
              paymentPlanId: planId,
              contractId: "c-settle",
              settlementId: null,
              paymentSubjectType: "our_company",
              status: "approval_pending",
              sourceType: "signed_settlement",
              requestedAmountCents: 300000n,
              approvedAmountCents: null,
              paidAmountCents: 0n,
              remainingWithdrawnCents: null
            },
            // Already paid 1000元 on c-settle + 500元 in-transit from another request -> remaining = 5000 - 1000 - 500 = 3500元 (350000 cents)
            {
              id: "pr-other-paid",
              paymentPlanId: null,
              contractId: "c-settle",
              settlementId: null,
              paymentSubjectType: "our_company",
              status: "paid",
              sourceType: "signed_settlement",
              requestedAmountCents: 100000n,
              approvedAmountCents: 100000n,
              paidAmountCents: 100000n,
              remainingWithdrawnCents: null
            },
            {
              id: "pr-other-pending",
              paymentPlanId: "plan-other",
              contractId: "c-settle",
              settlementId: null,
              paymentSubjectType: "our_company",
              status: "approved_pending_payment",
              sourceType: "signed_settlement",
              requestedAmountCents: 50000n,
              approvedAmountCents: 50000n,
              paidAmountCents: 0n,
              remainingWithdrawnCents: null
            },
            // On c-direct (contract total 2000元): paid 800元 -> remaining = 1200元 (120000 cents)
            {
              id: "pr-direct-paid",
              paymentPlanId: null,
              contractId: "c-direct",
              settlementId: null,
              paymentSubjectType: "our_company",
              status: "paid",
              sourceType: "contract_due",
              requestedAmountCents: 80000n,
              approvedAmountCents: 80000n,
              paidAmountCents: 80000n,
              remainingWithdrawnCents: null
            }
          ])
        },
        contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const service = new PaymentPlanService(
        prisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        {
          getBalancePreview: jest.fn().mockResolvedValue({
            balanceVisibility: "full",
            accountBalances: [],
            affiliateFunds: null
          })
        } as never
      );

      const detail = await service.detail(planId, [projectId], "u-fd");
      expect(detail.ourCompanyItems[0]?.maxPayableCents).toBe("350000");
      expect(detail.ourCompanyItems[1]?.maxPayableCents).toBe("120000");
    });

    it("routes submit, serial return_to_previous, and terminal reject through ApprovalTransitionNotificationService outbox without direct duty SMS bypass", async () => {
      const sms = { sendDutyIntent: jest.fn().mockResolvedValue({ status: "accepted" }) };
      const transitionNotices = {
        queue: jest.fn().mockResolvedValue(true),
        afterCommit: jest.fn().mockResolvedValue(undefined)
      };

      const serialNodes = [
        {
          name: "综合部主管",
          mode: "any",
          roleKeys: ["comprehensive_director"],
          approvedRoleKeys: ["comprehensive_director"],
          candidateUserIds: ["u-comp"],
          candidateUserIdsByRole: { comprehensive_director: ["u-comp"] },
          protocolVersion: 1,
          executionMode: "serial"
        },
        {
          name: "财务主管",
          mode: "any",
          roleKeys: ["finance_director"],
          approvedRoleKeys: [],
          candidateUserIds: ["u-fd"],
          candidateUserIdsByRole: { finance_director: ["u-fd"] },
          protocolVersion: 1,
          executionMode: "serial"
        }
      ];

      const makeTx = () => ({
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-outbox-1",
            code: "ZJJH-20261228-001",
            title: "第 52 周资金计划",
            projectId,
            status: "in_approval",
            currentApprovalInstanceId: "inst-outbox-1",
            project: { name: "示范项目" },
            items: [{ id: "item-1", paymentRequestId: "pr-1" }]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-outbox-1",
            applicantUserId: "u-submitter",
            status: "in_progress",
            currentNodeIndex: 1,
            frozenNodes: serialNodes
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd", projectId: null }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "u-fd", isActive: true }]),
          findUnique: jest.fn().mockResolvedValue({
            id: "u-submitter",
            name: "经办人",
            phone: "13800138000"
          })
        },
        approvalActionLog: { create: jest.fn().mockResolvedValue({}) },
        paymentPlanItem: { update: jest.fn().mockResolvedValue({}) },
        paymentRequest: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }
      });

      const txReturn = makeTx();
      const serviceReturn = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(txReturn)) } as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        { getBalancePreview: jest.fn() } as never,
        undefined,
        sms as never,
        undefined,
        undefined,
        transitionNotices as never
      );
      jest.spyOn(serviceReturn, "detail").mockResolvedValue({} as never);

      // 1. return_to_previous routes duty notification through transitionNotices (correction=false) and never calls direct sms.sendDutyIntent
      await serviceReturn.reject(
        "plan-outbox-1",
        { reason: "请综合部主管补充核对", decision: "return_to_previous" },
        "u-fd"
      );
      expect(transitionNotices.queue).toHaveBeenCalledWith(txReturn, "inst-outbox-1", "u-fd", false);
      expect(transitionNotices.afterCommit).toHaveBeenCalledTimes(1);
      expect(sms.sendDutyIntent).not.toHaveBeenCalled();

      // 2. terminal reject routes correction notification through transitionNotices (correction=true) and never bypasses via direct sms.sendDutyIntent
      transitionNotices.queue.mockClear();
      transitionNotices.afterCommit.mockClear();
      const txReject = makeTx();
      const serviceReject = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(txReject)) } as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        { getBalancePreview: jest.fn() } as never,
        undefined,
        sms as never,
        undefined,
        undefined,
        transitionNotices as never
      );
      jest.spyOn(serviceReject, "detail").mockResolvedValue({} as never);

      await serviceReject.reject("plan-outbox-1", { reason: "整体超预算驳回" }, "u-fd");
      expect(transitionNotices.queue).toHaveBeenCalledWith(txReject, "inst-outbox-1", "u-fd", true);
      expect(transitionNotices.afterCommit).toHaveBeenCalledTimes(1);
      expect(sms.sendDutyIntent).not.toHaveBeenCalled();

      // 3. serial intermediate approve (node 0 -> node 1) routes next-node duty through transitionNotices (correction=false) with zero direct sms bypass
      transitionNotices.queue.mockClear();
      transitionNotices.afterCommit.mockClear();
      const validSha256 = "b".repeat(64);
      const txApprove = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-outbox-1",
            code: "ZJJH-20261228-001",
            title: "第 52 周资金计划",
            projectId,
            status: "in_approval",
            currentApprovalInstanceId: "inst-outbox-1",
            project: { id: projectId, name: "示范项目", contractingMode: "direct" },
            items: [{ id: "item-1", lineNo: 1, paymentRequestId: "pr-1", paymentSubjectType: "our_company", requestedAmountCents: 10000n }]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-outbox-1",
            applicantUserId: "u-submitter",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              { ...serialNodes[0], approvedRoleKeys: [] },
              { ...serialNodes[1], approvedRoleKeys: [] }
            ]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "pos-comp", projectId: null }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-comp", key: "comprehensive_director" }])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "u-comp", isActive: true }]),
          findUnique: jest.fn().mockResolvedValue({ id: "u-comp", name: "综合部主管", isActive: true })
        },
        handwrittenSignatureVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "sig-v1",
            fileId: "sig-f1",
            contentSha256: validSha256,
            source: "canvas"
          })
        },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: "sig-f1",
            storageStatus: "active",
            contentSha256: validSha256
          })
        },
        approvalActionLog: { create: jest.fn().mockResolvedValue({ id: "act-approve-0" }) },
        $queryRaw: jest.fn().mockImplementation((sqlObj: { strings?: string[] }) => {
          const text = (sqlObj?.strings ?? []).join("");
          if (text.includes('FROM "User"')) return Promise.resolve([{ id: "u-comp", isActive: true, name: "综合部主管" }]);
          if (text.includes('FROM "HandwrittenSignatureVersion"')) return Promise.resolve([{ id: "sig-v1", fileId: "sig-f1", contentSha256: validSha256 }]);
          if (text.includes('FROM "FileObject"')) return Promise.resolve([{ id: "sig-f1", contentSha256: validSha256, storageStatus: "active" }]);
          return Promise.resolve([]);
        })
      };
      const serviceApprove = new PaymentPlanService(
        { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(txApprove)) } as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["comprehensive_director"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        { getBalancePreview: jest.fn() } as never,
        undefined,
        sms as never,
        undefined,
        undefined,
        transitionNotices as never
      );
      jest.spyOn(serviceApprove, "detail").mockResolvedValue({} as never);

      await serviceApprove.approve("plan-outbox-1", { comment: "同意提交财务主管" }, "u-comp");
      expect(transitionNotices.queue).toHaveBeenCalledWith(txApprove, "inst-outbox-1", "u-comp", false);
      expect(transitionNotices.afterCommit).toHaveBeenCalledTimes(1);
      expect(sms.sendDutyIntent).not.toHaveBeenCalled();
    });

    it("P1-A & P1-B: detail() exposes remainingVoidedAt on child requests and list() gates availableActions.canEdit by payment_plan.create + editable status", async () => {
      const now = new Date("2026-12-28T00:00:00.000Z");
      const voidedAt = new Date("2026-12-29T08:30:00.000Z");

      const listPrisma = {
        paymentPlan: {
          count: jest.fn().mockResolvedValue(2),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "plan-editable",
              code: "ZJJH-001",
              projectId: "proj-can-create",
              title: "可编辑计划",
              periodType: "weekly",
              periodStartDate: "2026-12-28",
              periodEndDate: "2027-01-03",
              status: "rejected",
              ourCompanyTotalCents: 100_000n,
              affiliateTotalCents: 0n,
              itemCount: 1,
              submissionCount: 1,
              createdByUserId: "u-creator",
              submittedByUserId: "u-creator",
              submittedAt: now,
              approvedAt: null,
              createdAt: now,
              updatedAt: now,
              project: { name: "可编项目" }
            },
            {
              id: "plan-readonly",
              code: "ZJJH-002",
              projectId: "proj-readonly",
              title: "只读项目计划",
              periodType: "weekly",
              periodStartDate: "2026-12-28",
              periodEndDate: "2027-01-03",
              status: "rejected",
              ourCompanyTotalCents: 100_000n,
              affiliateTotalCents: 0n,
              itemCount: 1,
              submissionCount: 1,
              createdByUserId: "u-creator",
              submittedByUserId: "u-creator",
              submittedAt: now,
              approvedAt: null,
              createdAt: now,
              updatedAt: now,
              project: { name: "只读项目" }
            }
          ])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "u-creator", name: "编制人" }])
        }
      };
      const visibility = {
        effectiveRoleKeys: jest.fn(async (_actor: string, pid: string) =>
          pid === "proj-can-create" ? ["comprehensive_director"] : ["finance_accountant"]
        )
      };
      const listService = new PaymentPlanService(
        listPrisma as never,
        visibility as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        { getBalancePreview: jest.fn() } as never
      );

      const listed = await listService.list({}, ["proj-can-create", "proj-readonly"], "u-actor");
      expect(listed.items.find((i) => i.id === "plan-editable")?.availableActions).toEqual({
        canEdit: true
      });
      expect(listed.items.find((i) => i.id === "plan-readonly")?.availableActions).toEqual({
        canEdit: false
      });

      const detailPrisma = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-voided-child",
            code: "ZJJH-003",
            projectId: "proj-can-create",
            title: "短结子单计划",
            periodType: "weekly",
            periodStartDate: "2026-12-28",
            periodEndDate: "2027-01-03",
            status: "approved",
            remark: null,
            ourCompanyTotalCents: 100_000n,
            affiliateTotalCents: 0n,
            itemCount: 1,
            submissionCount: 1,
            createdByUserId: "u-creator",
            submittedByUserId: "u-creator",
            submittedAt: now,
            approvedAt: now,
            currentApprovalInstanceId: null,
            voidedAt: null,
            voidedByUserId: null,
            voidReason: null,
            createdAt: now,
            updatedAt: now,
            project: { id: "proj-can-create", name: "可编项目", contractingMode: "self_operated" },
            items: [
              {
                id: "item-1",
                lineNo: 1,
                paymentSubjectType: "our_company",
                sourceType: "signed_settlement",
                contractId: null,
                contractVersionId: null,
                affiliateContractLedgerId: null,
                affiliateContractFactId: null,
                settlementId: null,
                signedSettlementId: null,
                affiliateSettlementFactId: null,
                contractTypeKeySnapshot: "material_purchase",
                contractNameSnapshot: "钢材合同",
                payeeNameSnapshot: "供应商",
                plannedPayerAccountScopeKey: "company:co-1",
                plannedPayerAccountNameSnapshot: "总公司",
                requestedAmountCents: 100_000n,
                paymentMatter: null,
                amountCalculationExplanation: null,
                remark: null,
                paymentRequestId: "pr-short-1",
                lastPaymentRequestId: "pr-short-1",
                paymentRequest: {
                  id: "pr-short-1",
                  code: "FK-SHORT-1",
                  status: "partially_paid",
                  paidAmountCents: 60_000n,
                  remainingWithdrawnCents: 40_000n,
                  remainingVoidedAt: voidedAt
                }
              }
            ]
          })
        },
        user: { findUnique: jest.fn().mockResolvedValue({ name: "编制人" }) },
        pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
      };
      const detailService = new PaymentPlanService(
        detailPrisma as never,
        visibility as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        {
          getBalancePreview: jest.fn().mockResolvedValue({
            balanceVisibility: "full",
            accountBalances: [],
            affiliateFunds: null
          })
        } as never
      );
      const detail = await detailService.detail("plan-voided-child", ["proj-can-create"], "u-actor");
      expect(detail.ourCompanyItems[0]).toMatchObject({
        paymentRequestStatus: "partially_paid",
        paidAmountCents: "60000",
        remainingWithdrawnCents: "40000",
        remainingVoidedAt: voidedAt.toISOString()
      });
    });
  });
});
