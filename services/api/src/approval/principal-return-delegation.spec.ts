import { BadRequestException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import { currentFundCompanyRoles } from "../fund-account/fund-account-duty";
import { resolvePrincipalReturnReviewIdentity } from "../fund-account/fund-principal-return.service";
import {
  createPrincipalReturnDelegation,
  loadPrincipalReturnDelegationDuty,
  principalReturnDelegationOptions,
} from "./principal-return-delegation";

jest.mock("../fund-account/fund-principal-return.service", () => ({
  ...jest.requireActual("../fund-account/fund-principal-return.service"),
  resolvePrincipalReturnReviewIdentity: jest.fn(),
}));
jest.mock("../fund-account/fund-account-duty", () => ({
  ...jest.requireActual("../fund-account/fund-account-duty"),
  currentFundCompanyRoles: jest.fn(),
}));

const resolveReview = jest.mocked(resolvePrincipalReturnReviewIdentity);
const mockCurrentFundCompanyRoles = jest.mocked(currentFundCompanyRoles);
const roundId = "round";
const current = {
  id: roundId, businessId: "application", businessType: "registered_principal_return",
  status: "approval_pending", currentNodeIndex: 0,
  frozenNodes: [
    { protocolVersion: 1, executionMode: "parallel", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] },
    { protocolVersion: 1, executionMode: "parallel", mode: "any", roleKeys: ["chairman"], approvedRoleKeys: ["chairman"] },
  ],
};
const serialInProgress = {
  id: "round-serial", businessId: "app-serial", businessType: "registered_principal_return",
  status: "in_progress", currentNodeIndex: 1,
  frozenNodes: [
    { protocolVersion: 1, executionMode: "serial", name: "项目经理审批", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: ["project_manager"] },
    { protocolVersion: 1, executionMode: "serial", name: "财务总监审批", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] },
    { protocolVersion: 1, executionMode: "serial", name: "董事长/总经理审批", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: [] },
  ],
};
const app = { id: "application", status: "pending", projectId: "project", contributorName: "合成出资人", createdByUserId: "applicant" };
const serialApp = { id: "app-serial", status: "pending", projectId: "project-2", contributorName: "串行出资人", createdByUserId: "applicant-2" };
const identity = { approvedRoleKey: "finance_director", representedUserId: "holder", viaAssignment: false } as const;

function database(application = app, round = current) {
  return {
    approvalInstance: { findUnique: jest.fn().mockResolvedValue(round) },
    registeredPrincipalReturnApplication: { findUnique: jest.fn().mockResolvedValue(application) },
  } as unknown as Prisma.TransactionClient;
}

describe("principal return delegation scope", () => {
  beforeEach(() => {
    resolveReview.mockReset();
    mockCurrentFundCompanyRoles.mockReset();
  });

  it("resolves the exact unfinished duty against the original project and current holder", async () => {
    resolveReview.mockResolvedValue({ identity, roles: ["finance_director"] });
    const tx = database();
    await expect(loadPrincipalReturnDelegationDuty(tx, "holder", "round:0")).resolves.toMatchObject({
      resourceId: "round:0", applicationId: "application", actionKey: "fund_account.principal_return.review",
    });
    expect(resolveReview).toHaveBeenCalledWith(tx, "holder", "project", "round", 0, current.frozenNodes[0], true);
  });

  it("resolves an active in_progress serial principal return duty", async () => {
    resolveReview.mockResolvedValue({ identity, roles: ["finance_director"] });
    const tx = database(serialApp, serialInProgress);
    await expect(loadPrincipalReturnDelegationDuty(tx, "holder", "round-serial:1")).resolves.toMatchObject({
      resourceId: "round-serial:1",
      applicationId: "app-serial",
      label: "串行出资人 · 财务总监审批",
      actionKey: "fund_account.principal_return.review",
      resourceType: "registered_principal_return",
    });
    expect(resolveReview).toHaveBeenCalledWith(tx, "holder", "project-2", "round-serial", 1, serialInProgress.frozenNodes[1], true);
  });

  it.each(["round:1", "round:00"])("rejects completed or noncanonical duty %s", async resourceId => {
    await expect(loadPrincipalReturnDelegationDuty(database(), "holder", resourceId)).rejects.toThrow("职责已结束或不匹配");
    expect(resolveReview).not.toHaveBeenCalled();
  });

  it("rejects a stale application binding or onward delegation by a representative", async () => {
    await expect(loadPrincipalReturnDelegationDuty(database({ ...app, id: "other" }), "holder", "round:0"))
      .rejects.toThrow("审批记录已变化");
    resolveReview.mockResolvedValue({ identity: { ...identity, viaAssignment: true }, roles: [] });
    await expect(loadPrincipalReturnDelegationDuty(database(), "delegate", "round:0")).rejects.toThrow("无权");
    await expect(loadPrincipalReturnDelegationDuty(database(), "delegate", "round:0", false)).resolves.toMatchObject({ applicationId: "application" });
  });

  it("lists both in_progress and approval_pending principal return rounds in delegation options while skipping unauthorized rounds", async () => {
    const unauthorizedRound = {
      ...serialInProgress,
      id: "round-other",
      businessId: "app-other",
      currentNodeIndex: 2,
    };
    const unauthorizedApp = { ...serialApp, id: "app-other", contributorName: "其他出资人" };
    const roundsById = new Map([
      [serialInProgress.id, serialInProgress],
      [current.id, current],
      [unauthorizedRound.id, unauthorizedRound],
    ]);
    const appsByRoundId = new Map([
      [serialInProgress.id, serialApp],
      [current.id, app],
      [unauthorizedRound.id, unauthorizedApp],
    ]);
    const findManyRounds = jest.fn().mockResolvedValue([serialInProgress, current, unauthorizedRound]);
    const tx = {
      approvalInstance: {
        findMany: findManyRounds,
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
          roundsById.get(where.id) ?? null
        ),
      },
      registeredPrincipalReturnApplication: {
        findMany: jest.fn(),
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { approvalInstanceId: string } }) =>
          appsByRoundId.get(where.approvalInstanceId) ?? null
        ),
      },
    } as unknown as Prisma.TransactionClient;

    resolveReview.mockImplementation(async (_tx, _actorId, _projectId, targetRoundId) =>
      targetRoundId === "round-other" ? null : { identity, roles: ["finance_director"] }
    );

    const options = await principalReturnDelegationOptions(tx, "holder");

    expect(findManyRounds).toHaveBeenCalledWith({
      where: {
        businessType: "registered_principal_return",
        status: { in: ["approval_pending", "in_progress"] },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    expect(options).toEqual([
      {
        value: "round-serial:1",
        label: "串行出资人 · 财务总监审批",
        actionKey: "fund_account.principal_return.review",
        resourceType: "registered_principal_return",
      },
      {
        value: "round:0",
        label: "合成出资人 · 本金归还审批",
        actionKey: "fund_account.principal_return.review",
        resourceType: "registered_principal_return",
      },
    ]);
  });

  it("returns empty options when registeredPrincipalReturnApplication delegate is unavailable", async () => {
    const tx = { approvalInstance: { findMany: jest.fn() } } as unknown as Prisma.TransactionClient;
    await expect(principalReturnDelegationOptions(tx, "holder")).resolves.toEqual([]);
    expect(tx.approvalInstance.findMany).not.toHaveBeenCalled();
  });

  it("P2-2: blocks delegating to an active super_admin via isActiveSuperAdmin even if currentFundCompanyRoles returns []", async () => {
    resolveReview.mockResolvedValue({ identity, roles: ["finance_director"] });
    mockCurrentFundCompanyRoles.mockResolvedValue([]);

    const createDelegation = jest.fn();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: roundId }]),
      approvalInstance: { findUnique: jest.fn().mockResolvedValue(current) },
      registeredPrincipalReturnApplication: { findUnique: jest.fn().mockResolvedValue(app) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) },
      approvalDelegation: { create: createDelegation },
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => unknown) => work(tx)),
    } as unknown as PrismaService;
    const audit = { record: jest.fn() } as unknown as AuditService;

    const startsAt = new Date(Date.now() - 60_000).toISOString();
    const endsAt = new Date(Date.now() + 3_600_000).toISOString();

    await expect(
      createPrincipalReturnDelegation(prisma, audit, "holder", {
        toUserId: "u-super-admin",
        startsAt,
        endsAt,
        actionKey: "fund_account.principal_return.review",
        resourceType: "registered_principal_return",
        resourceId: "round:0",
      })
    ).rejects.toThrow(new BadRequestException("技术管理员不能办理业务审批"));
    expect(createDelegation).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();

    // Non-super-admin active business user is still allowed
    tx.userPosition.findMany.mockResolvedValueOnce([{ positionId: "pos-fin", projectId: null }]);
    tx.position.findMany.mockResolvedValueOnce([{ id: "pos-fin", key: "finance_accountant" }]);
    createDelegation.mockResolvedValueOnce({ id: "del-1" });
    await expect(
      createPrincipalReturnDelegation(prisma, audit, "holder", {
        toUserId: "u-accountant",
        startsAt,
        endsAt,
        actionKey: "fund_account.principal_return.review",
        resourceType: "registered_principal_return",
        resourceId: "round:0",
      })
    ).resolves.toEqual({ id: "del-1" });
    expect(createDelegation).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });
});
