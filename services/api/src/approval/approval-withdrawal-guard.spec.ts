import { ConflictException } from "@nestjs/common";
import {
  APPROVAL_WITHDRAWAL_BLOCKED_AFTER_APPROVAL_MESSAGE,
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawBeforeFirstApprovalFromLoaded,
  findApprovalInstanceIdsWithApprovals
} from "./approval-withdrawal-guard";

describe("approval-withdrawal-guard", () => {
  const serialNodesFresh = [
    { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
    { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
  ];

  const parallelNodesFresh = [
    { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "parallel" },
    { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "parallel" }
  ];

  it("allows withdrawal before any approver approves in serial or parallel rounds", async () => {
    const client = {
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };

    expect(
      await canWithdrawApprovalInstanceBeforeFirstApproval(client, {
        id: "inst-serial-1",
        currentNodeIndex: 0,
        frozenNodes: serialNodesFresh
      })
    ).toBe(true);

    expect(
      await canWithdrawApprovalInstanceBeforeFirstApproval(client, {
        id: "inst-parallel-1",
        currentNodeIndex: 0,
        frozenNodes: parallelNodesFresh
      })
    ).toBe(true);

    await expect(
      assertCanWithdrawApprovalInstanceBeforeFirstApproval(client, {
        id: "inst-serial-1",
        currentNodeIndex: 0,
        frozenNodes: serialNodesFresh
      })
    ).resolves.toBeUndefined();
  });

  it("blocks withdrawal when a frozen node already records approvedRoleKeys (including general_procurement V2)", async () => {
    const client = {
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const instance = {
      id: "inst-gp-v2",
      currentNodeIndex: 0,
      frozenNodes: [
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel" },
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "parallel" }
      ]
    };

    expect(await canWithdrawApprovalInstanceBeforeFirstApproval(client, instance)).toBe(false);
    await expect(
      assertCanWithdrawApprovalInstanceBeforeFirstApproval(client, instance)
    ).rejects.toThrow(new ConflictException(APPROVAL_WITHDRAWAL_BLOCKED_AFTER_APPROVAL_MESSAGE));
    expect(client.approvalActionLog.findFirst).not.toHaveBeenCalled();
  });

  it("blocks withdrawal when serial currentNodeIndex has advanced beyond the first node", async () => {
    const instance = {
      id: "inst-legacy-serial",
      currentNodeIndex: 1,
      frozenNodes: [
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"] }
      ]
    };

    expect(await canWithdrawApprovalInstanceBeforeFirstApproval(undefined, instance)).toBe(false);
    await expect(
      assertCanWithdrawApprovalInstanceBeforeFirstApproval(undefined, instance)
    ).rejects.toThrow(ConflictException);
  });

  it("blocks withdrawal when an approve action log exists even if return_to_previous reset node index and approvedRoleKeys", async () => {
    const client = {
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue({ id: "log-approve-1", action: "approve" })
      }
    };
    const instance = {
      id: "inst-returned-prev",
      currentNodeIndex: 0,
      frozenNodes: serialNodesFresh
    };

    expect(await canWithdrawApprovalInstanceBeforeFirstApproval(client, instance)).toBe(false);
    await expect(
      assertCanWithdrawApprovalInstanceBeforeFirstApproval(client, instance)
    ).rejects.toThrow(APPROVAL_WITHDRAWAL_BLOCKED_AFTER_APPROVAL_MESSAGE);
  });

  it("ignores non-approve action logs (submit, system_notification, remind) and allows withdrawal in a fresh resubmitted round", async () => {
    const oldRoundLogs = [
      { approvalInstanceId: "inst-round-1", action: "submit" },
      { approvalInstanceId: "inst-round-1", action: "approve" },
      { approvalInstanceId: "inst-round-1", action: "return_to_applicant" }
    ];
    const newRoundLogs = [
      { approvalInstanceId: "inst-round-2", action: "submit" },
      { approvalInstanceId: "inst-round-2", action: "system_notification" }
    ];

    expect(
      canWithdrawBeforeFirstApprovalFromLoaded(
        { id: "inst-round-1", currentNodeIndex: 0, frozenNodes: serialNodesFresh },
        oldRoundLogs
      )
    ).toBe(false);

    expect(
      canWithdrawBeforeFirstApprovalFromLoaded(
        { id: "inst-round-2", currentNodeIndex: 0, frozenNodes: serialNodesFresh },
        [...oldRoundLogs, ...newRoundLogs]
      )
    ).toBe(true);
  });

  it("batches approval checks across multiple instances for list endpoints", async () => {
    const findMany = jest.fn().mockResolvedValue([
      { approvalInstanceId: "inst-log-approved", action: "approve" },
      { approvalInstanceId: "inst-fresh", action: "submit" }
    ]);
    const approvedIds = await findApprovalInstanceIdsWithApprovals(
      { approvalActionLog: { findMany } },
      [
        { id: "inst-node-approved", currentNodeIndex: 1, frozenNodes: serialNodesFresh },
        { id: "inst-log-approved", currentNodeIndex: 0, frozenNodes: serialNodesFresh },
        { id: "inst-fresh", currentNodeIndex: 0, frozenNodes: serialNodesFresh }
      ]
    );

    expect([...approvedIds].sort()).toEqual(["inst-log-approved", "inst-node-approved"]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        approvalInstanceId: { in: ["inst-log-approved", "inst-fresh"] },
        action: "approve"
      },
      select: { approvalInstanceId: true, action: true }
    });
  });
});
