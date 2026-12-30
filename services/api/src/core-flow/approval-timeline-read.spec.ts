import { approvalTimelineForBusiness } from "./approval-timeline-read";

describe("approvalTimelineForBusiness", () => {
  it("maps approval logs to a detail timeline", async () => {
    const prisma = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({ id: "approval-instance-1" })
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-1",
            action: "approve",
            actorUserId: "user-1",
            comment: "同意进入下一步",
            metadata: {
              nodeName: "财务复核",
              approvedRoleKey: "finance_director",
              selfReview: true,
              selfReviewReason: "  紧急业务由本人发起  ",
              confirmationPassword: "must-never-be-exposed"
            },
            createdAt: new Date("2026-07-08T02:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "王财务" }])
      }
    };

    await expect(
      approvalTimelineForBusiness(prisma, "payment_request", "payment-1")
    ).resolves.toEqual([
      {
        id: "log-1",
        action: "approve",
        actionLabel: "同意",
        actorUserId: "user-1",
        actorName: "王财务",
        comment: "同意进入下一步",
        nodeName: "财务复核",
        roleName: "财务主管",
        selfReview: true,
        selfReviewReason: "紧急业务由本人发起",
        createdAt: "2026-07-08T02:00:00.000Z"
      }
    ]);
    expect(prisma.approvalInstance.findFirst).toHaveBeenCalledWith({
      where: { businessType: "payment_request", businessId: "payment-1" },
      orderBy: { createdAt: "desc" },
      select: { id: true }
    });
    expect(prisma.approvalActionLog.findMany).toHaveBeenCalledWith({
      where: { approvalInstanceId: "approval-instance-1" },
      orderBy: { createdAt: "asc" }
    });
  });

  it.each([
    { metadata: {}, expectedSelfReview: false, expectedReason: null },
    {
      metadata: { selfReview: "true", selfReviewReason: "不应显示" },
      expectedSelfReview: false,
      expectedReason: null
    },
    {
      metadata: { selfReview: true, selfReviewReason: "   " },
      expectedSelfReview: true,
      expectedReason: null
    }
  ])("maps self-review metadata strictly", async ({ metadata, expectedSelfReview, expectedReason }) => {
    const prisma = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue({ id: "approval-instance-1" }) },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-1",
            action: "approve",
            actorUserId: "user-1",
            comment: null,
            metadata,
            createdAt: new Date("2026-07-08T02:00:00.000Z")
          }
        ])
      }
    };

    await expect(
      approvalTimelineForBusiness(prisma, "payment_request", "payment-1")
    ).resolves.toContainEqual(
      expect.objectContaining({
        selfReview: expectedSelfReview,
        selfReviewReason: expectedReason
      })
    );
  });

  it("returns an empty timeline when no approval instance exists", async () => {
    const prisma = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      approvalActionLog: {
        findMany: jest.fn()
      }
    };

    await expect(
      approvalTimelineForBusiness(prisma, "contract_version", "contract-version-1")
    ).resolves.toEqual([]);
    expect(prisma.approvalActionLog.findMany).not.toHaveBeenCalled();
  });

  it("does not expose internal approval action, actor, or role values", async () => {
    const prisma = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({ id: "approval-instance-1" })
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-1",
            action: "internal_action",
            actorUserId: "internal-user-id",
            comment: null,
            metadata: { approvedRoleKey: "internal_role" },
            createdAt: new Date("2026-07-08T02:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    await expect(
      approvalTimelineForBusiness(prisma, "payment_request", "payment-1")
    ).resolves.toEqual([
      expect.objectContaining({
        action: "internal_action",
        actionLabel: "审批动作未读取",
        actorUserId: "internal-user-id",
        actorName: "审批人未读取",
        roleName: "审批角色未读取"
      })
    ]);
  });

  it("filters out legacy and normalized spot_parallel_duty_notification_v1 purchase events", async () => {
    const prisma = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue({ id: "inst-spot-1" }) },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "legacy-purchase-log",
            action: "system_notification",
            actorUserId: "applicant-1",
            comment: null,
            metadata: { kind: "spot_parallel_duty_notification_v1", event: "queued", phase: "purchase", recipientId: "staff-1" },
            createdAt: new Date("2026-12-21T01:00:00.000Z")
          },
          {
            id: "new-purchase-log",
            action: "system_notification",
            actorUserId: "applicant-1",
            comment: null,
            metadata: { kind: "spot_parallel_duty_notification_v1", event: "accepted", phase: "purchase", nodeIndex: 0, recipientId: "staff-1" },
            createdAt: new Date("2026-12-21T01:01:00.000Z")
          },
          {
            id: "approve-log",
            action: "approve",
            actorUserId: "director-1",
            comment: "同意",
            metadata: { nodeName: "物资主管" },
            approvedRoleKey: "material_director",
            createdAt: new Date("2026-12-21T00:59:00.000Z")
          }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "director-1", name: "张主管" }]) }
    };

    const timeline = await approvalTimelineForBusiness(prisma, "spot_procurement_version", "ver-1");
    expect(timeline.map((item) => item.id)).toEqual(["approve-log"]);
  });

  it("maps submit, return_to_previous, and canonical shared-domain engineering/comprehensive roles", async () => {
    const prisma = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue({ id: "inst-canonical-1" }) },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-submit",
            action: "submit",
            actorUserId: "u-1",
            comment: null,
            metadata: { nodeName: "发起提交" },
            approvedRoleKey: "engineering_foreman",
            createdAt: new Date("2026-12-24T01:00:00.000Z")
          },
          {
            id: "log-return-prev",
            action: "return_to_previous",
            actorUserId: "u-2",
            comment: "请补充明细",
            metadata: { nodeName: "技术审核" },
            approvedRoleKey: "engineering_tech",
            createdAt: new Date("2026-12-24T01:05:00.000Z")
          },
          {
            id: "log-dept-dir",
            action: "approve",
            actorUserId: "u-3",
            comment: "同意",
            metadata: { nodeName: "工程技术部审核" },
            approvedRoleKey: "engineering_department_director",
            createdAt: new Date("2026-12-24T01:10:00.000Z")
          },
          {
            id: "log-proj-eng",
            action: "approve",
            actorUserId: "u-4",
            comment: "同意",
            metadata: { nodeName: "项目技术总工审核" },
            approvedRoleKey: "engineering_director",
            createdAt: new Date("2026-12-24T01:15:00.000Z")
          },
          {
            id: "log-skip-eng",
            action: "node_skipped",
            actorUserId: "u-1",
            comment: "该项目暂未配置启用中的项目技术总工，已自动跳过本环节",
            metadata: { nodeName: "项目技术总工" },
            approvedRoleKey: null,
            createdAt: new Date("2026-12-24T01:18:00.000Z")
          },
          {
            id: "log-comp-staff",
            action: "approve",
            actorUserId: "u-5",
            comment: "同意",
            metadata: { nodeName: "综合部审核" },
            approvedRoleKey: "comprehensive_staff",
            createdAt: new Date("2026-12-24T01:20:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-1", name: "甲" },
          { id: "u-2", name: "乙" },
          { id: "u-3", name: "丙" },
          { id: "u-4", name: "丁" },
          { id: "u-5", name: "戊" }
        ])
      }
    };

    const timeline = await approvalTimelineForBusiness(prisma, "settlement", "set-1");
    expect(timeline.map((item) => [item.actionLabel, item.roleName])).toEqual([
      ["提交审批", "施工员"],
      ["退回上一节点", "技术负责人（已停用）"],
      ["同意", "工程技术部主管"],
      ["同意", "项目技术总工"],
      ["已跳过", null],
      ["同意", "综合部综合员"]
    ]);
  });
});
