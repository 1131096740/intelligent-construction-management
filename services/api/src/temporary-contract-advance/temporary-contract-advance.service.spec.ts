import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { TemporaryContractAdvanceService } from "./temporary-contract-advance.service";

describe("TemporaryContractAdvanceService RBAC & pagination (P1-9)", () => {
  function createFixture() {
    const prisma = {
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn()
      },
      project: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn(), findMany: jest.fn() },
      fileObject: { findMany: jest.fn() }
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-a", "project-b"]),
      effectiveRoleKeysByProject: jest.fn(),
      effectiveRoleScopes: jest.fn()
    };
    const service = new TemporaryContractAdvanceService(
      prisma as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      {} as never,
      {} as never
    );
    return { service, prisma, projectVisibility };
  }

  it.each(["employee", "super_admin"] as const)(
    "blocks %s from listing temporary contract advances even on visible projects",
    async (role) => {
      const { service, prisma, projectVisibility } = createFixture();
      projectVisibility.effectiveRoleKeysByProject.mockResolvedValue(
        new Map([
          ["project-a", [role]],
          ["project-b", [role]]
        ])
      );

      const result = await service.list("actor-1");
      expect(result.items).toEqual([]);
      expect(result.summary.totalCount).toBe(0);
      expect(prisma.temporaryContractAdvance.findMany).not.toHaveBeenCalled();

      await expect(
        service.list("actor-1", { projectId: "project-a" })
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  );

  it("filters list to readable projects only and enforces default/max take=200", async () => {
    const { service, prisma, projectVisibility } = createFixture();
    projectVisibility.effectiveRoleKeysByProject.mockResolvedValue(
      new Map([
        ["project-a", ["contract_staff"]],
        ["project-b", ["employee"]]
      ])
    );

    await service.list("staff-1", { limit: "9999" });

    expect(prisma.temporaryContractAdvance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: { in: ["project-a"] } },
        take: 200
      })
    );

    await service.list("staff-1", { limit: "25" });
    expect(prisma.temporaryContractAdvance.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { projectId: { in: ["project-a"] } },
        take: 25
      })
    );

    await expect(
      service.list("staff-1", { projectId: "project-b" })
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      service.list("staff-1", { limit: "0" })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    { label: "employee", globalRoleKeys: ["employee"], projectRoleKeys: ["employee"] },
    { label: "super_admin", globalRoleKeys: ["super_admin"], projectRoleKeys: [] }
  ])(
    "blocks $label from reading temporary contract advance detail",
    async ({ globalRoleKeys, projectRoleKeys }) => {
      const { service, prisma, projectVisibility } = createFixture();
      prisma.temporaryContractAdvance.findFirst.mockResolvedValue({
        id: "adv-1",
        code: "TBF-001",
        projectId: "project-a",
        attachments: [],
        executions: [],
        contractConversions: [],
        refunds: [],
        expenseConversions: []
      });
      projectVisibility.effectiveRoleScopes.mockResolvedValue({
        globalRoleKeys,
        projectRoleKeys
      });

      await expect(service.detail("adv-1", "actor-1")).rejects.toBeInstanceOf(
        ForbiddenException
      );
      expect(prisma.approvalInstance.findFirst).not.toHaveBeenCalled();
      expect(prisma.fileObject.findMany).not.toHaveBeenCalled();
    }
  );
});
