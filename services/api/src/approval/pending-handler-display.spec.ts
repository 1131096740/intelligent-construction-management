import { ROLE_KEYS } from "@jiangkong/shared-domain";
import { APPROVAL_PDF_ROLE_LABELS, approvalPdfRoleLabel } from "./approval-pdf-labels";
import {
  approvalRoleLabel,
  formatApprovalNodeName,
  formatPendingApprovalSubtitle,
  resolvePendingHandlersForInstances,
  resolveRoleHolderNamesBatch,
  sanitizeApprovalDisplayText
} from "./pending-handler-display";

const RAW_ENGLISH_ROLE_REGEX =
  /\b(chairman|general_manager|deputy_general_manager|project_manager|contract_director|contract_staff|budget_director|budget_staff|finance_director|finance_accountant|finance_staff|material_director|material_staff|engineering_department_director|engineering_department_member|engineering_director|engineering_foreman|engineering_tech|comprehensive_director|comprehensive_staff|employee|super_admin)\b/u;

describe("pending-handler-display", () => {
  describe("approvalRoleLabel & sanitizeApprovalDisplayText", () => {
    it("maps all English role keys to Chinese and never leaks raw English keys", () => {
      expect(approvalRoleLabel("chairman")).toBe("董事长");
      expect(approvalRoleLabel("general_manager")).toBe("总经理");
      expect(approvalRoleLabel("finance_director")).toBe("财务主管");
      expect(approvalRoleLabel("engineering_foreman")).toBe("施工员");
      expect(approvalRoleLabel("engineering_tech")).toBe("技术负责人");
      expect(approvalPdfRoleLabel("engineering_foreman")).toBe("施工员");
      expect(approvalPdfRoleLabel("engineering_tech")).toBe("技术负责人");
      expect(APPROVAL_PDF_ROLE_LABELS.engineering_director).toBe("技术总工");
      expect(APPROVAL_PDF_ROLE_LABELS.engineering_department_director).toBe("工程技术部主管");
      expect(APPROVAL_PDF_ROLE_LABELS.engineering_department_member).toBe("工程技术部成员");
      expect(APPROVAL_PDF_ROLE_LABELS.engineering_director).not.toBe(
        APPROVAL_PDF_ROLE_LABELS.engineering_department_director
      );
      for (const roleKey of ROLE_KEYS) {
        expect(APPROVAL_PDF_ROLE_LABELS[roleKey]).toBeTruthy();
      }
      expect(approvalRoleLabel("unknown_internal_role")).toBe("审批岗位");

      const cleaned = sanitizeApprovalDisplayText("general_manager / chairman");
      expect(cleaned).toBe("董事长或总经理");
      expect(cleaned).not.toMatch(RAW_ENGLISH_ROLE_REGEX);
    });

    it("rewrites technical jargon to plain Chinese while preserving business codes and currency", () => {
      expect(sanitizeApprovalDisplayText("董事长/总经理或签")).toBe("董事长/总经理任一人审批");
      expect(sanitizeApprovalDisplayText("董事长/总经理（或签）")).toBe("董事长/总经理（任一人审批）");
      expect(sanitizeApprovalDisplayText("并联审批")).toBe("多人审批");
      expect(sanitizeApprovalDisplayText("工作项")).toBe("待办事项");
      expect(sanitizeApprovalDisplayText("上游资金事实确认")).toBe("上游资金信息确认");
      expect(sanitizeApprovalDisplayText("业务事实链")).toBe("业务业务记录".replace("业务业务", "业务"));
      expect(sanitizeApprovalDisplayText("BX-20261215-007 ¥12,345.00")).toBe(
        "BX-20261215-007 ¥12,345.00"
      );
      expect(sanitizeApprovalDisplayText("CJ20261216-001 外部往来")).toBe(
        "CJ20261216-001 外部往来"
      );
    });
  });

  describe("formatApprovalNodeName", () => {
    it("formats historical frozenNodes without name (e.g. outbound_loan OR-sign node) into plain Chinese", () => {
      const node = {
        protocolVersion: 1,
        executionMode: "parallel",
        mode: "any",
        roleKeys: ["general_manager", "chairman"],
        approvedRoleKeys: []
      };
      const label = formatApprovalNodeName(node);
      expect(label).toBe("董事长或总经理任一人审批");
      expect(label).not.toMatch(RAW_ENGLISH_ROLE_REGEX);
    });

    it("formats single-role historical node without name into Chinese", () => {
      expect(formatApprovalNodeName({ roleKeys: ["finance_director"], mode: "any" })).toBe(
        "财务主管审批"
      );
      expect(formatApprovalNodeName({ roleKeys: ["comprehensive_director"], mode: "any" })).toBe(
        "综合部主管审批"
      );
    });
  });

  describe("resolvePendingHandlersForInstances", () => {
    it("resolves historical frozenNodes without name to Chinese subtitle + real user names via role holders", async () => {
      const prisma = {
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "pos-gm", key: "general_manager" },
            { id: "pos-chair", key: "chairman" }
          ])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "u-gm", positionId: "pos-gm", projectId: null },
            { userId: "u-chair", positionId: "pos-chair", projectId: null }
          ])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-gm", name: "王总", isActive: true },
            { id: "u-chair", name: "赵董", isActive: true }
          ])
        }
      };

      const resolved = await resolvePendingHandlersForInstances(prisma as never, [
        {
          id: "inst-loan-1",
          businessId: "loan-1",
          projectId: null,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["comprehensive_director"],
              approvedRoleKeys: ["comprehensive_director"],
              roleScopesByRole: { comprehensive_director: "global" }
            },
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: ["finance_director"],
              roleScopesByRole: { finance_director: "global" }
            },
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["general_manager", "chairman"],
              approvedRoleKeys: [],
              roleScopesByRole: { general_manager: "global", chairman: "global" }
            }
          ]
        }
      ]);

      const summary = resolved.get("inst-loan-1")!;
      expect(summary.currentNodeName).toBe("董事长或总经理任一人审批");
      expect(summary.currentHandlerNames).toEqual(["王总", "赵董"]);
      expect(summary.currentHandlerMode).toBe("any");
      expect(summary.currentHandlerSubtitle).toBe("董事长或总经理任一人审批");
      expect(JSON.stringify(summary)).not.toMatch(RAW_ENGLISH_ROLE_REGEX);
    });

    it("returns ALL unfinished approver names across parallel duties and sorts current user first", async () => {
      const prisma = {
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-comp", name: "周综合", isActive: true },
            { id: "u-fin", name: "李财务", isActive: true },
            { id: "u-gm", name: "王总", isActive: true },
            { id: "u-chair", name: "赵董", isActive: true }
          ])
        }
      };

      const resolved = await resolvePendingHandlersForInstances(
        prisma as never,
        [
          {
            id: "inst-par-1",
            businessId: "pay-1",
            projectId: "proj-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                protocolVersion: 1,
                executionMode: "parallel",
                name: "项目经理审批",
                mode: "any",
                roleKeys: ["project_manager"],
                approvedRoleKeys: ["project_manager"],
                candidateUserIds: ["u-pm"]
              },
              {
                protocolVersion: 1,
                executionMode: "parallel",
                name: "综合部主管审批",
                mode: "any",
                roleKeys: ["comprehensive_director"],
                approvedRoleKeys: [],
                candidateUserIds: ["u-comp"]
              },
              {
                protocolVersion: 1,
                executionMode: "parallel",
                name: "财务主管审批",
                mode: "any",
                roleKeys: ["finance_director"],
                approvedRoleKeys: [],
                candidateUserIds: ["u-fin"]
              },
              {
                protocolVersion: 1,
                executionMode: "parallel",
                name: "董事长/总经理或签",
                mode: "any",
                roleKeys: ["chairman", "general_manager"],
                approvedRoleKeys: [],
                candidateUserIds: ["u-chair", "u-gm"]
              }
            ]
          }
        ],
        { prioritizeUserId: "u-fin" }
      );

      const summary = resolved.get("inst-par-1")!;
      expect(summary.currentHandlerNames[0]).toBe("李财务");
      expect(summary.currentHandlerNames).toEqual(["李财务", "周综合", "赵董", "王总"]);
      expect(summary.currentHandlerMode).toBe("all");
      expect(summary.currentHandlerSubtitle).toBe("多人审批（已批 1/4）");
      expect(summary.currentNodeName).not.toContain("或签");
      expect(JSON.stringify(summary)).not.toMatch(RAW_ENGLISH_ROLE_REGEX);
    });

    it("falls back to 待配置<岗位> when role lookup confirms no active role holder", async () => {
      const prisma = {
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_director" }])
        },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const resolved = await resolvePendingHandlersForInstances(prisma as never, [
        {
          id: "inst-missing-1",
          businessId: "b-1",
          projectId: null,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [{ name: "财务主管", mode: "any", roleKeys: ["finance_director"] }]
        }
      ]);

      const summary = resolved.get("inst-missing-1")!;
      expect(summary.currentHandlerNames).toEqual([]);
      expect(summary.currentHandlerMode).toBe("single");
      expect(summary.currentHandlerSubtitle).toBe("待配置财务主管");
    });

    it("resolves non-approval role holders in a single batch without N+1", async () => {
      const prisma = {
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-cashier", key: "finance_staff" }])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "u-cashier", positionId: "pos-cashier", projectId: null }
          ])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-cashier", name: "陈出纳", isActive: true }
          ])
        }
      };

      const holders = await resolveRoleHolderNamesBatch(prisma as never, [
        { key: "p-1", roleKeys: ["finance_staff"], projectId: "proj-1" },
        { key: "p-2", roleKeys: ["finance_staff"], projectId: "proj-2" }
      ]);

      expect(holders.get("p-1")).toEqual(["陈出纳"]);
      expect(holders.get("p-2")).toEqual(["陈出纳"]);
      expect(prisma.position.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.userPosition.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe("formatPendingApprovalSubtitle", () => {
    it("formats single-role node subtitle with 待 prefix cleanly", () => {
      expect(
        formatPendingApprovalSubtitle({
          activeNodes: [{ name: "财务主管", mode: "any", roleKeys: ["finance_director"] }],
          isParallel: false,
          completedCount: 0,
          totalCount: 1,
          resolvedNameCount: 1,
          roleLookupPerformed: true
        })
      ).toBe("待财务主管审批");
    });
  });
});
