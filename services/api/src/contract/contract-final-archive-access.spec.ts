import { resolveGovernedFinalArchiveAccess } from "./contract-final-archive-access";

describe("resolveGovernedFinalArchiveAccess", () => {
  const directorPosition = { id: "position-contract-director" };

  function client(options: {
    globalDirector?: boolean;
    projectContractStaff?: boolean;
    superAdmin?: boolean;
    active?: boolean;
  }) {
    return {
      position: {
        findUnique: jest.fn().mockResolvedValue(directorPosition),
        findMany: jest.fn().mockResolvedValue(
          options.superAdmin ? [{ id: "position-super-admin", key: "super_admin" }] : []
        )
      },
      userPosition: {
        findFirst: jest.fn().mockResolvedValue(
          options.globalDirector ? { id: "global-director-role" } : null
        ),
        findMany: jest.fn().mockResolvedValue(
          options.superAdmin ? [{ positionId: "position-super-admin" }] : []
        )
      },
      projectMember: {
        findFirst: jest.fn().mockResolvedValue(
          options.projectContractStaff ? { id: "project-contract-staff" } : null
        )
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: options.active ?? true })
      }
    };
  }

  it.each([
    ["current global director handler", { globalDirector: true }, {
      canUpload: true, canCollaborateUpload: true, canConfirm: true, canSelfConfirm: true, actingRoleKey: "contract_director"
    }],
    ["current contract staff handler", { projectContractStaff: true }, {
      canUpload: true, canCollaborateUpload: true, canConfirm: false, canSelfConfirm: false, actingRoleKey: "contract_staff"
    }],
    ["project-scoped director handler", {}, {
      canUpload: false, canCollaborateUpload: false, canConfirm: false, canSelfConfirm: false, actingRoleKey: null
    }],
    ["inactive global director handler", { globalDirector: true, active: false }, {
      canUpload: false, canCollaborateUpload: false, canConfirm: false, canSelfConfirm: false, actingRoleKey: null
    }],
    ["dual-role super_admin and global director handler", { superAdmin: true, globalDirector: true }, {
      canUpload: false, canCollaborateUpload: false, canConfirm: false, canSelfConfirm: false, actingRoleKey: null
    }],
    ["dual-role super_admin and contract staff handler", { superAdmin: true, projectContractStaff: true }, {
      canUpload: false, canCollaborateUpload: false, canConfirm: false, canSelfConfirm: false, actingRoleKey: null
    }],
    ["dual-role super_admin with both director and staff roles", { superAdmin: true, globalDirector: true, projectContractStaff: true }, {
      canUpload: false, canCollaborateUpload: false, canConfirm: false, canSelfConfirm: false, actingRoleKey: null
    }]
  ])("allows final archive capability only for %s", async (
    _label,
    options,
    expected
  ) => {
    await expect(resolveGovernedFinalArchiveAccess(client(options) as never, {
      actorUserId: "handler-1",
      projectId: "project-1",
      handlerUserId: "handler-1",
      uploadedByUserId: "handler-1"
    })).resolves.toEqual(expected);
  });

  it("recognizes the same handler after a project-to-global contract-director transfer", async () => {
    const globalAssignments = new Set<string>();
    const accessClient = client({});
    accessClient.userPosition.findFirst.mockImplementation(({ where }: {
      where: { userId: string; projectId: null; positionId: string };
    }) => Promise.resolve(globalAssignments.has(where.userId) ? { id: "global-director-role" } : null));

    await expect(resolveGovernedFinalArchiveAccess(accessClient as never, {
      actorUserId: "handler-1",
      projectId: "project-1",
      handlerUserId: "handler-1",
      uploadedByUserId: "handler-1"
    })).resolves.toMatchObject({ canUpload: false, canConfirm: false, canSelfConfirm: false });

    globalAssignments.add("handler-1");

    await expect(resolveGovernedFinalArchiveAccess(accessClient as never, {
      actorUserId: "handler-1",
      projectId: "project-1",
      handlerUserId: "handler-1",
      uploadedByUserId: "handler-1"
    })).resolves.toMatchObject({
      canUpload: true,
      canConfirm: true,
      canSelfConfirm: true,
      actingRoleKey: "contract_director"
    });
  });

  it("grants upload to company-level and project-level contract_staff and non-handler contract_director while keeping canSelfConfirm strictly handler-only", async () => {
    const mockDb = {
      position: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
          where.key === "contract_director"
            ? { id: "pos-director", key: "contract_director" }
            : where.key === "contract_staff"
              ? { id: "pos-staff", key: "contract_staff" }
              : null
        ),
        findMany: jest.fn(async () => [])
      },
      userPosition: {
        findFirst: jest.fn(async ({ where }: { where: { userId: string; positionId: string; projectId?: null; OR?: Array<{ projectId: string | null }> } }) => {
          if (where.positionId === "pos-director" && where.userId === "director-other") {
            return { id: "up-dir" };
          }
          if (where.positionId === "pos-staff" && where.userId === "company-staff") {
            return { id: "up-company-staff" };
          }
          if (where.positionId === "pos-staff" && where.userId === "project-up-staff") {
            return { id: "up-project-staff" };
          }
          return null;
        }),
        findMany: jest.fn(async () => [])
      },
      projectMember: {
        findFirst: jest.fn(async ({ where }: { where: { userId: string; positionKey: string } }) =>
          where.positionKey === "contract_staff" && where.userId === "project-member-staff"
            ? { id: "pm-staff" }
            : null
        )
      },
      user: {
        findUnique: jest.fn(async () => ({ isActive: true }))
      }
    };

    // Company-level contract_staff (projectId IS NULL) gets collaborative V2 upload
    // while strict handler-only canUpload remains false for V1 / work-completion isolation
    await expect(resolveGovernedFinalArchiveAccess(mockDb as never, {
      actorUserId: "company-staff",
      projectId: "project-1",
      handlerUserId: "handler-1",
      uploadedByUserId: "company-staff"
    })).resolves.toEqual({
      canUpload: false,
      canCollaborateUpload: true,
      canConfirm: false,
      canSelfConfirm: false,
      actingRoleKey: "contract_staff"
    });

    // Project-level UserPosition contract_staff gets collaborative V2 upload (canUpload remains false)
    await expect(resolveGovernedFinalArchiveAccess(mockDb as never, {
      actorUserId: "project-up-staff",
      projectId: "project-1",
      handlerUserId: "handler-1",
      uploadedByUserId: "project-up-staff"
    })).resolves.toEqual({
      canUpload: false,
      canCollaborateUpload: true,
      canConfirm: false,
      canSelfConfirm: false,
      actingRoleKey: "contract_staff"
    });

    // ProjectMember contract_staff colleague gets collaborative V2 upload (canUpload remains false)
    await expect(resolveGovernedFinalArchiveAccess(mockDb as never, {
      actorUserId: "project-member-staff",
      projectId: "project-1",
      handlerUserId: "handler-1",
      uploadedByUserId: "project-member-staff"
    })).resolves.toEqual({
      canUpload: false,
      canCollaborateUpload: true,
      canConfirm: false,
      canSelfConfirm: false,
      actingRoleKey: "contract_staff"
    });

    // Non-handler global contract_director can collaboratively upload AND confirm others' uploads,
    // while strict canUpload and canSelfConfirm remain false
    await expect(resolveGovernedFinalArchiveAccess(mockDb as never, {
      actorUserId: "director-other",
      projectId: "project-1",
      handlerUserId: "handler-1",
      uploadedByUserId: "director-other"
    })).resolves.toEqual({
      canUpload: false,
      canCollaborateUpload: true,
      canConfirm: true,
      canSelfConfirm: false,
      actingRoleKey: "contract_director"
    });
  });
});
