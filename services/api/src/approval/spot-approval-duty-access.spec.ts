import { scopedSpotDutyNodeIndexes } from "./spot-approval-duty-access";

describe("scopedSpotDutyNodeIndexes", () => {
  const serialNodes = [
    {
      name: "物资部主管审批",
      mode: "any",
      roleKeys: ["material_director"],
      approvedRoleKeys: [],
      protocolVersion: 1,
      executionMode: "serial"
    },
    {
      name: "财务主管审批",
      mode: "any",
      roleKeys: ["finance_director"],
      approvedRoleKeys: [],
      protocolVersion: 1,
      executionMode: "serial"
    }
  ];

  function makeTx() {
    return {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      $queryRaw: jest.fn().mockImplementation(async (sql: { strings: readonly string[] }) => {
        const text = sql.strings.join(" ");
        if (text.includes('FROM "ApprovalDelegation"')) {
          return [{ id: "del-1", fromUserId: "u-mat-dir", toUserId: "u-delegate" }];
        }
        if (text.includes("WITH members AS MATERIALIZED")) {
          return [
            {
              projectId: "proj-1",
              userId: "u-mat-dir",
              roleKey: "material_director",
              userIsActive: true
            }
          ];
        }
        return [];
      })
    };
  }

  it.each(["in_progress", "approval_pending"] as const)(
    "resolves delegated active serial spot duty when round status is %s",
    async (status) => {
      const tx = makeTx();
      const indexes = await scopedSpotDutyNodeIndexes(
        tx as never,
        { id: "round-1", status, frozenNodes: serialNodes, currentNodeIndex: 0 },
        "proj-1",
        "u-delegate"
      );
      expect(indexes).toEqual([0]);
    }
  );

  it.each(["approved", "rejected", "withdrawn"] as const)(
    "returns empty indexes for terminal round status %s",
    async (status) => {
      const tx = makeTx();
      const indexes = await scopedSpotDutyNodeIndexes(
        tx as never,
        { id: "round-1", status, frozenNodes: serialNodes, currentNodeIndex: 0 },
        "proj-1",
        "u-delegate"
      );
      expect(indexes).toEqual([]);
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    }
  );
});
