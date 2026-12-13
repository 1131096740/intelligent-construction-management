import type { Prisma } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import type { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  GENERAL_REQUEST_DUTY_RESOURCE,
  generalRequestActor,
  generalRequestCanRead,
  generalRequestDutyId,
  generalRequestDutyIdentity
} from "./general-procurement-request-access";

interface UserRoleFixtures {
  isActive?: boolean;
  globalRoles?: RoleKey[];
  projectRoles?: RoleKey[];
}

function createAccessMocks(users: Record<string, UserRoleFixtures>, delegations: Array<{
  id: string;
  fromUserId: string;
  toUserId: string;
  resourceId: string;
}> = []) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        const entry = users[where.id];
        if (!entry) return null;
        return {
          id: where.id,
          name: `用户-${where.id}`,
          isActive: entry.isActive ?? true
        };
      }),
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in
          .filter((id) => Boolean(users[id]))
          .map((id) => ({ id, isActive: users[id].isActive ?? true }))
      )
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
        (users[where.userId]?.globalRoles ?? []).map((role) => ({
          positionId: `pos-${role}`
        }))
      )
    },
    position: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({
          id,
          key: id.replace(/^pos-/, "") as RoleKey
        }))
      )
    },
    approvalDelegation: {
      groupBy: jest.fn(async ({ where }: { where: { toUserId: string; resourceId: string; actionKey: string; resourceType: string } }) =>
        delegations
          .filter(
            (row) =>
              row.toUserId === where.toUserId &&
              row.resourceId === where.resourceId &&
              where.actionKey === "general_procurement.approve" &&
              where.resourceType === GENERAL_REQUEST_DUTY_RESOURCE
          )
          .map((row) => ({ fromUserId: row.fromUserId }))
      ),
      findMany: jest.fn(async ({ where }: { where: { toUserId: string; resourceId: string; actionKey: string; resourceType: string } }) =>
        delegations
          .filter(
            (row) =>
              row.toUserId === where.toUserId &&
              row.resourceId === where.resourceId &&
              where.actionKey === "general_procurement.approve" &&
              where.resourceType === GENERAL_REQUEST_DUTY_RESOURCE
          )
          .map((row) => ({ fromUserId: row.fromUserId }))
      ),
      findFirst: jest.fn(async ({ where }: { where: { fromUserId: string; toUserId: string; resourceId: string } }) => {
        const hit = delegations.find(
          (row) =>
            row.fromUserId === where.fromUserId &&
            row.toUserId === where.toUserId &&
            row.resourceId === where.resourceId
        );
        return hit ? { id: hit.id } : null;
      }),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        const hit = delegations.find((row) => row.id === where.id);
        if (!hit) return null;
        return {
          ...hit,
          enabled: true,
          startsAt: new Date(Date.now() - 60_000),
          endsAt: new Date(Date.now() + 60_000)
        };
      })
    }
  } as unknown as Prisma.TransactionClient;

  const visibility = {
    effectiveRoleScopesInTransaction: jest.fn(async (_tx, userId: string) => ({
      globalRoleKeys: users[userId]?.globalRoles ?? [],
      projectRoleKeys: users[userId]?.projectRoles ?? []
    }))
  } as unknown as ProjectVisibilityService;

  return { tx, visibility };
}

describe("general-procurement-request-access", () => {
  const parallelRound = {
    id: "round-1",
    currentNodeIndex: 0,
    frozenNodes: [
      {
        name: "项目经理审批",
        mode: "any",
        roleKeys: ["project_manager"],
        protocolVersion: 1,
        executionMode: "parallel"
      },
      {
        name: "综合部主管审批",
        mode: "any",
        roleKeys: ["comprehensive_director"],
        protocolVersion: 1,
        executionMode: "parallel"
      }
    ]
  };

  it("strips business roles from dual-role super_admin actors while preserving read visibility", async () => {
    const { tx, visibility } = createAccessMocks({
      "dual-global": { globalRoles: ["super_admin", "comprehensive_director"] },
      "dual-project": { globalRoles: ["super_admin"], projectRoles: ["project_manager"] },
      "dual-dirty-project": { projectRoles: ["super_admin", "comprehensive_director"] },
      "clean-pm": { projectRoles: ["project_manager"] }
    });

    const companyActor = await generalRequestActor(tx, visibility, "dual-global", null);
    expect(companyActor.globalRoleKeys).toEqual(["super_admin"]);
    expect(companyActor.projectRoleKeys).toEqual([]);
    expect(generalRequestCanRead({ applicantUserId: "someone-else" }, companyActor)).toBe(true);

    const projectActor = await generalRequestActor(tx, visibility, "dual-project", "project-1");
    expect(projectActor.globalRoleKeys).toEqual(["super_admin"]);
    expect(projectActor.projectRoleKeys).toEqual([]);

    const dirtyProjectActor = await generalRequestActor(tx, visibility, "dual-dirty-project", "project-1");
    expect(dirtyProjectActor.globalRoleKeys).toEqual(["super_admin"]);
    expect(dirtyProjectActor.projectRoleKeys).toEqual([]);

    const cleanActor = await generalRequestActor(tx, visibility, "clean-pm", "project-1");
    expect(cleanActor.projectRoleKeys).toEqual(["project_manager"]);
  });

  it("blocks direct approval duties for dual-role super_admin across project and company_daily scopes", async () => {
    const { tx, visibility } = createAccessMocks({
      "dual-pm": { globalRoles: ["super_admin"], projectRoles: ["project_manager"] },
      "dual-comp-global": { globalRoles: ["super_admin", "comprehensive_director"] },
      "dual-comp-project": { projectRoles: ["super_admin", "comprehensive_director"] },
      "clean-pm": { projectRoles: ["project_manager"] },
      "clean-comp": { globalRoles: ["comprehensive_director"] }
    });

    await expect(
      generalRequestDutyIdentity(
        tx,
        visibility,
        { projectId: "project-1", scope: "project" },
        parallelRound,
        0,
        "dual-pm"
      )
    ).resolves.toBeNull();

    await expect(
      generalRequestDutyIdentity(
        tx,
        visibility,
        { projectId: null, scope: "company_daily" },
        parallelRound,
        1,
        "dual-comp-global"
      )
    ).resolves.toBeNull();

    await expect(
      generalRequestDutyIdentity(
        tx,
        visibility,
        { projectId: "project-1", scope: "project" },
        parallelRound,
        1,
        "dual-comp-project"
      )
    ).resolves.toBeNull();

    await expect(
      generalRequestDutyIdentity(
        tx,
        visibility,
        { projectId: "project-1", scope: "project" },
        parallelRound,
        0,
        "clean-pm"
      )
    ).resolves.toEqual({
      approvedRoleKey: "project_manager",
      representedUserId: "clean-pm",
      delegationId: null
    });

    await expect(
      generalRequestDutyIdentity(
        tx,
        visibility,
        { projectId: null, scope: "company_daily" },
        parallelRound,
        1,
        "clean-comp"
      )
    ).resolves.toEqual({
      approvedRoleKey: "comprehensive_director",
      representedUserId: "clean-comp",
      delegationId: null
    });
  });

  it("blocks delegated approval duties when either the delegatee (including dual-role) or delegator holds super_admin", async () => {
    const dutyId = generalRequestDutyId("round-1", 0);
    const { tx, visibility } = createAccessMocks(
      {
        "clean-pm": { projectRoles: ["project_manager"] },
        "dual-pm": { globalRoles: ["super_admin"], projectRoles: ["project_manager"] },
        "pure-super-admin": { globalRoles: ["super_admin"] },
        "dual-delegatee": { globalRoles: ["super_admin", "employee"], projectRoles: ["employee"] },
        "clean-employee": { globalRoles: ["employee"], projectRoles: ["employee"] }
      },
      [
        {
          id: "del-pure-sa",
          fromUserId: "clean-pm",
          toUserId: "pure-super-admin",
          resourceId: dutyId
        },
        {
          id: "del-dual-delegatee",
          fromUserId: "clean-pm",
          toUserId: "dual-delegatee",
          resourceId: dutyId
        },
        {
          id: "del-dual-delegator",
          fromUserId: "dual-pm",
          toUserId: "clean-employee",
          resourceId: dutyId
        }
      ]
    );

    await expect(
      generalRequestDutyIdentity(
        tx,
        visibility,
        { projectId: "project-1", scope: "project" },
        parallelRound,
        0,
        "pure-super-admin",
        true,
        true
      )
    ).resolves.toBeNull();

    await expect(
      generalRequestDutyIdentity(
        tx,
        visibility,
        { projectId: "project-1", scope: "project" },
        parallelRound,
        0,
        "dual-delegatee",
        true,
        true
      )
    ).resolves.toBeNull();

    await expect(
      generalRequestDutyIdentity(
        tx,
        visibility,
        { projectId: "project-1", scope: "project" },
        parallelRound,
        0,
        "clean-employee",
        true,
        true
      )
    ).resolves.toBeNull();

    // Control: clean delegator -> clean delegatee succeeds
    const valid = createAccessMocks(
      {
        "clean-pm": { projectRoles: ["project_manager"] },
        "clean-employee": { globalRoles: ["employee"], projectRoles: ["employee"] }
      },
      [
        {
          id: "del-valid",
          fromUserId: "clean-pm",
          toUserId: "clean-employee",
          resourceId: dutyId
        }
      ]
    );
    await expect(
      generalRequestDutyIdentity(
        valid.tx,
        valid.visibility,
        { projectId: "project-1", scope: "project" },
        parallelRound,
        0,
        "clean-employee",
        true,
        true
      )
    ).resolves.toEqual({
      approvedRoleKey: "project_manager",
      representedUserId: "clean-pm",
      delegationId: "del-valid"
    });
  });
});
