import { PrismaService } from "../database/prisma.service";
import { BusinessPartyService } from "./business-party.service";
import { createHash } from "node:crypto";
import { BusinessEntryCreateTargetService } from "../business-entry-definition/business-entry-create-target.service";

describe("BusinessPartyService", () => {
  const audit = { record: jest.fn() };

  beforeEach(() => {
    audit.record.mockReset();
  });

  function globalRole(roleKey: "comprehensive_director" | "chairman" = "comprehensive_director") {
    return {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "position-1" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-1", key: roleKey }])
      }
    };
  }

  it("projects the server create capability and current freeze state", async () => {
    const assertCanWrite = jest.fn();
    const resolveActiveRoleScopes = jest.fn().mockResolvedValue(["comprehensive_director"]);
    const service = new BusinessPartyService(
      {} as PrismaService,
      audit as never,
      { resolveActiveRoleScopes } as never,
      undefined,
      { assertCanWrite } as never
    );

    await expect(service.getCreateCapability("staff-1")).resolves.toEqual({
      canCreate: true,
      availableActions: ["business_party.create"]
    });
    expect(resolveActiveRoleScopes).toHaveBeenCalledWith("staff-1");
    expect(assertCanWrite).toHaveBeenCalledWith("master_data");
  });

  it("rejects creation when the global maintainer role is withdrawn before the transaction", async () => {
    const tx = {
      businessParty: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "party-1" })
      },
      businessPartyVersion: { create: jest.fn().mockResolvedValue({ id: "version-1" }) }
    };
    const resolver = {
      resolveActiveRoleScopes: jest.fn().mockResolvedValue(["comprehensive_director"]),
      resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["contract_staff"])
    };
    const service = new BusinessPartyService(prismaWithTransaction(tx), audit as never, resolver as never);
    await expect(service.createParty("staff-1", { name: "撤权后禁止创建", attachments: [] }))
      .rejects.toThrow("只有公司级综合部主管、综合部综合员和董事长");
    expect(tx.businessParty.create).not.toHaveBeenCalled();
    expect(tx.businessPartyVersion.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("allows company-wide comprehensive_staff to inspect create capability", async () => {
    const resolver = {
      resolveActiveRoleScopes: jest.fn().mockResolvedValue(["comprehensive_staff"])
    };
    const assertCanWrite = jest.fn();
    const service = new BusinessPartyService(
      {} as never,
      audit as never,
      resolver as never,
      undefined,
      { assertCanWrite } as never
    );
    await expect(service.getCreateCapability("comp-staff-1")).resolves.toEqual({
      canCreate: true,
      availableActions: ["business_party.create"]
    });
    expect(assertCanWrite).toHaveBeenCalledWith("master_data");
  });

  it("returns 200-ready empty create capability without invoking write freeze for unauthorized or project-only active users, while keeping maintenance-capability forbidden", async () => {
    const assertCanWrite = jest.fn();
    const unauthorizedService = new BusinessPartyService(
      { user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) } } as unknown as PrismaService,
      audit as never,
      { resolveActiveRoleScopes: jest.fn().mockResolvedValue(["contract_staff"]) } as never,
      undefined,
      { assertCanWrite } as never
    );

    await expect(unauthorizedService.getCreateCapability("contract-1")).resolves.toEqual({
      canCreate: false,
      availableActions: []
    });
    expect(assertCanWrite).not.toHaveBeenCalled();
    await expect(unauthorizedService.getMaintenanceCapability("party-1", "contract-1")).rejects.toThrow(
      "只有公司级综合部主管、综合部综合员和董事长"
    );

    const projectOnlyService = new BusinessPartyService(
      { user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) } } as unknown as PrismaService,
      audit as never,
      { resolveActiveRoleScopes: jest.fn().mockRejectedValue(new Error("当前账号不可用或岗位数据异常")) } as never,
      undefined,
      { assertCanWrite } as never
    );
    await expect(projectOnlyService.getCreateCapability("proj-only-1")).resolves.toEqual({
      canCreate: false,
      availableActions: []
    });

    const inactiveService = new BusinessPartyService(
      { user: { findUnique: jest.fn().mockResolvedValue({ isActive: false }) } } as unknown as PrismaService,
      audit as never,
      { resolveActiveRoleScopes: jest.fn().mockRejectedValue(new Error("当前账号不可用或岗位数据异常")) } as never,
      undefined,
      { assertCanWrite } as never
    );
    await expect(inactiveService.getCreateCapability("inactive-1")).rejects.toThrow(
      "当前账号不可用"
    );
  });

  it("returns only the completed party id for the current actor and company scope", async () => {
    const idempotencyKey = "11111111-1111-4111-8111-111111111111";
    const fingerprint = "a".repeat(64);
    const findIdempotency = jest.fn().mockResolvedValue({
      actorUserId: "staff-1",
      action: "business_party.create",
      fingerprint,
      businessPartyId: "party-1",
      completedAt: new Date("2026-08-26T00:00:00.000Z")
    });
    const findParty = jest.fn().mockResolvedValue({ id: "party-1" });
    const resolveActiveRoleScopes = jest.fn().mockResolvedValue(["comprehensive_director"]);
    const service = new BusinessPartyService(
      {
        businessPartyCreateIdempotency: { findUnique: findIdempotency },
        businessParty: { findUnique: findParty }
      } as unknown as PrismaService,
      audit as never,
      { resolveActiveRoleScopes } as never
    );

    await expect(service.getCreationResult("staff-1", idempotencyKey, fingerprint))
      .resolves.toEqual({ status: "completed", partyId: "party-1" });
    expect(resolveActiveRoleScopes).toHaveBeenCalledWith("staff-1");
    expect(findIdempotency).toHaveBeenCalledWith({
      where: { idempotencyKey },
      select: {
        actorUserId: true,
        action: true,
        fingerprint: true,
        businessPartyId: true,
        completedAt: true
      }
    });
    expect(findParty).toHaveBeenCalledWith({
      where: { id: "party-1" },
      select: { id: true }
    });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    [null],
    [{
      actorUserId: "another-user",
      action: "business_party.create",
      fingerprint: "b".repeat(64),
      businessPartyId: "party-secret",
      completedAt: new Date("2026-08-26T00:00:00.000Z")
    }],
    [{
      actorUserId: "staff-1",
      action: "business_party.create",
      fingerprint: "c".repeat(64),
      businessPartyId: "party-secret",
      completedAt: new Date("2026-08-26T00:00:00.000Z")
    }],
    [{
      actorUserId: "staff-1",
      action: "business_party.create",
      fingerprint: "b".repeat(64),
      businessPartyId: null,
      completedAt: null
    }]
  ])("returns missing without probing a party for an unavailable recovery fact", async (fact) => {
    const findParty = jest.fn();
    const service = new BusinessPartyService(
      {
        businessPartyCreateIdempotency: { findUnique: jest.fn().mockResolvedValue(fact) },
        businessParty: { findUnique: findParty }
      } as unknown as PrismaService,
      audit as never,
      { resolveActiveRoleScopes: jest.fn().mockResolvedValue(["comprehensive_director"]) } as never
    );

    await expect(service.getCreationResult(
      "staff-1",
      "22222222-2222-4222-8222-222222222222",
      "b".repeat(64)
    )).resolves.toEqual({ status: "missing" });
    expect(findParty).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects malformed recovery identifiers before reading an idempotency fact", async () => {
    const findUnique = jest.fn();
    const service = new BusinessPartyService(
      { businessPartyCreateIdempotency: { findUnique } } as unknown as PrismaService,
      audit as never,
      { resolveActiveRoleScopes: jest.fn().mockResolvedValue(["comprehensive_director"]) } as never
    );

    await expect(service.getCreationResult("staff-1", "not-a-uuid", "not-a-fingerprint"))
      .rejects.toThrow("合作单位创建结果查询参数无效");
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("returns controlled creator names without raw creator identifiers", async () => {
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "合同经办人" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ key: "comprehensive_director" }])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      businessParty: {
        findUnique: jest.fn().mockResolvedValue({
          id: "party-1",
          name: "受控合作单位",
          createdByUserId: "user-1",
          createdAt: new Date("2026-08-25T00:00:00.000Z")
        })
      },
      businessPartyVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "version-1",
          businessPartyId: "party-1",
          versionNo: 1,
          snapshot: { name: "受控合作单位" },
          createdByUserId: "user-1",
          createdAt: new Date("2026-08-25T00:00:00.000Z")
        }])
      }
    };
    const service = new BusinessPartyService(prisma as unknown as PrismaService, audit as never);

    const detail = await service.get("party-1", "director-1");

    expect(detail).toMatchObject({
      party: { id: "party-1", createdByName: "合同经办人" },
      versions: [{ id: "version-1", createdByName: "合同经办人" }]
    });
    expect(JSON.stringify(detail)).not.toContain("createdByUserId");
  });

  it("restricts ordinary employee list to minimal active fields and blocks detail reads", async () => {
    const findMany = jest.fn().mockResolvedValue([
      { id: "party-1", type: "organization", name: "受控供应商", categories: ["supplier"], status: "active" }
    ]);
    const findUnique = jest.fn();
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: { projectId: unknown } }) =>
          where.projectId === null ? [{ positionId: "pos-emp" }] : []
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([{ key: "employee" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      businessParty: { findMany, findUnique }
    };
    const service = new BusinessPartyService(prisma as unknown as PrismaService, audit as never);

    await expect(service.list("供应商", undefined, "emp-1")).resolves.toHaveLength(1);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: "active" }),
      select: {
        id: true,
        type: true,
        name: true,
        categories: true,
        status: true
      }
    }));
    await expect(service.get("party-1", "emp-1")).rejects.toThrow("没有查看合作单位详情与敏感档案信息的权限");
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("blocks super_admin without business roles from listing or reading business parties", async () => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: { projectId: unknown } }) =>
          where.projectId === null ? [{ positionId: "pos-sa" }] : []
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([{ key: "super_admin" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      businessParty: { findMany: jest.fn(), findUnique: jest.fn() }
    };
    const service = new BusinessPartyService(prisma as unknown as PrismaService, audit as never);

    await expect(service.list(undefined, undefined, "sa-1")).rejects.toThrow("没有查看合作单位档案的权限");
    await expect(service.get("party-1", "sa-1")).rejects.toThrow("没有查看合作单位档案的权限");
  });

  it("allows project-level contract_staff to read business party details", async () => {
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "维护人" }])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "contract_staff" }]) },
      businessParty: {
        findUnique: jest.fn().mockResolvedValue({
          id: "party-1",
          name: "受控供应商",
          createdByUserId: "u-1"
        })
      },
      businessPartyVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "v-1", versionNo: 1, snapshot: { name: "受控供应商", bankAccountNo: "6222" }, createdByUserId: "u-1" }
        ])
      }
    };
    const service = new BusinessPartyService(prisma as unknown as PrismaService, audit as never);
    await expect(service.get("party-1", "contract-staff-1")).resolves.toMatchObject({
      party: { id: "party-1" },
      versions: [{ id: "v-1" }]
    });
  });

  it("validates existence, active status, and uploader ownership for new attachments in createVersion", async () => {
    const makeTx = (fileRows: Array<{ id: string; storageStatus: string; purgeReceiptId: string | null; uploadedByUserId: string }>) => ({
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "party-1" }]),
      ...globalRole(),
      businessParty: {
        findUnique: jest.fn().mockResolvedValue({ id: "party-1", unifiedSocialCreditCode: null }),
        update: jest.fn().mockResolvedValue({ id: "party-1" })
      },
      businessPartyVersion: {
        findFirst: jest.fn().mockResolvedValue({ versionNo: 1, snapshot: { name: "老单位", attachments: [] } }),
        create: jest.fn().mockResolvedValue({ id: "v-2", versionNo: 2 })
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue(fileRows)
      }
    });

    const missingService = new BusinessPartyService(prismaWithTransaction(makeTx([])), audit as never);
    await expect(missingService.createVersion("party-1", "staff-1", {
      expectedVersionNo: 1,
      name: "新单位",
      attachments: [{ category: "business_license", fileId: "file-missing", name: "执照.pdf" }]
    })).rejects.toThrow("不存在或已失效");

    const inactiveService = new BusinessPartyService(
      prismaWithTransaction(makeTx([{ id: "file-purged", storageStatus: "purged", purgeReceiptId: "purge-1", uploadedByUserId: "staff-1" }])),
      audit as never
    );
    await expect(inactiveService.createVersion("party-1", "staff-1", {
      expectedVersionNo: 1,
      name: "新单位",
      attachments: [{ category: "business_license", fileId: "file-purged", name: "执照.pdf" }]
    })).rejects.toThrow("不存在或已失效");

    const foreignService = new BusinessPartyService(
      prismaWithTransaction(makeTx([{ id: "file-other", storageStatus: "active", purgeReceiptId: null, uploadedByUserId: "other-user" }])),
      audit as never
    );
    await expect(foreignService.createVersion("party-1", "staff-1", {
      expectedVersionNo: 1,
      name: "新单位",
      attachments: [{ category: "business_license", fileId: "file-other", name: "执照.pdf" }]
    })).rejects.toThrow("不能绑定他人上传的文件");

    const ownedTx = makeTx([{ id: "file-owned", storageStatus: "active", purgeReceiptId: null, uploadedByUserId: "staff-1" }]);
    const ownedService = new BusinessPartyService(prismaWithTransaction(ownedTx), audit as never);
    await expect(ownedService.createVersion("party-1", "staff-1", {
      expectedVersionNo: 1,
      name: "新单位",
      attachments: [{ category: "business_license", fileId: "file-owned", name: "执照.pdf" }]
    })).resolves.toMatchObject({ versionNo: 2 });
  });

  function contractPartyBoundaryQuery(
    hardFormal: Partial<Record<
      | "hasSignedFormalFile"
      | "hasActiveSealTask"
      | "hasArchiveFile"
      | "hasSettlement"
      | "hasPaymentRequest",
      boolean
    >> = {},
    hasHistoricalTakeoverRelation = false
  ) {
    return jest.fn().mockImplementation(async (query: { strings?: string[] }) => {
      const sql = query.strings?.join(" ") ?? "";
      if (sql.includes('FROM "Contract" c')) {
        return [{ id: "contract-1", contractId: "contract-1" }];
      }
      if (sql.includes("FOR UPDATE OF cv")) {
        return [{
          id: "contract-version-1",
          contractId: "contract-1",
          hasHistoricalTakeoverRelation
        }];
      }
      return [{
        hasSignedFormalFile: false,
        hasActiveSealTask: false,
        hasArchiveFile: false,
        hasSettlement: false,
        hasPaymentRequest: false,
        ...hardFormal
      }];
    });
  }

  function prismaWithTransaction<T extends object>(tx: T) {
    const client = tx as T & {
      user?: { findUnique: jest.Mock };
      $queryRaw?: jest.Mock;
      userPosition?: { findMany: jest.Mock };
      position?: { findMany: jest.Mock };
      businessPartyCreateIdempotency?: {
        findUnique: jest.Mock;
        create: jest.Mock;
      };
      contractVersion?: { updateMany?: jest.Mock };
      contract?: { updateMany?: jest.Mock };
      contractGeneratedDocument?: { updateMany: jest.Mock };
    };
    client.user ??= { findUnique: jest.fn().mockResolvedValue({ isActive: true }) };
    if (client.contractVersion && !client.$queryRaw) {
      client.$queryRaw = contractPartyBoundaryQuery();
    }
    if (client.contractVersion && !client.contractVersion.updateMany) {
      client.contractVersion.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    }
    if (client.contract && !client.contract.updateMany) {
      client.contract.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    }
    client.contractGeneratedDocument ??= {
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    };
    return {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: client.userPosition,
      position: client.position,
      businessPartyCreateIdempotency: client.businessPartyCreateIdempotency,
      $transaction: jest.fn(async (callback: (client: T) => unknown) => callback(tx))
    } as unknown as PrismaService;
  }

  const snapshot = {
    name: "  华东建设有限公司  ",
    unifiedSocialCreditCode: " 91350211m000100y46 ",
    legalRepresentative: "张三",
    address: "上海市",
    contactName: "李四",
    contactPhone: "13800000000",
    attachments: [
      {
        category: "qualification" as const,
        fileId: "file-qualification-1",
        name: "建筑业企业资质证书",
        validUntil: "2027-12-31"
      }
    ]
  };

  it("creates version 1 and normalizes unified social credit code", async () => {
    const tx = {
      ...globalRole(),
      businessParty: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "party-1",
          name: "华东建设有限公司",
          unifiedSocialCreditCode: "91350211M000100Y46"
        })
      },
      businessPartyVersion: {
        create: jest.fn().mockResolvedValue({ id: "party-version-1", versionNo: 1 })
      }
    };
    const service = new BusinessPartyService(prismaWithTransaction(tx), audit as never);

    const result = await service.createParty("staff-1", snapshot);

    expect(result.version.versionNo).toBe(1);
    expect(tx.businessParty.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: "华东建设有限公司",
        unifiedSocialCreditCode: "91350211M000100Y46",
        createdByUserId: "staff-1"
      })
    });
    expect(tx.businessPartyVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessPartyId: "party-1",
        versionNo: 1,
        snapshot: expect.objectContaining({
          unifiedSocialCreditCode: "91350211M000100Y46"
        })
      })
    });
  });

  it("requires a bound create intent and records the idempotent creation fact atomically", async () => {
    const idempotencyKey = "11111111-1111-4111-8111-111111111111";
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({
        attachments: [],
        name: "受控单位",
        type: "organization",
        unifiedSocialCreditCode: "91350211M000100Y46"
      }))
      .digest("hex");
    const tx = {
      ...globalRole(),
      businessParty: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "party-intent-1",
          name: "受控单位",
          normalizedName: "受控单位",
          unifiedSocialCreditCode: "91350211M000100Y46"
        })
      },
      businessPartyVersion: {
        create: jest.fn().mockResolvedValue({ id: "party-intent-version-1", versionNo: 1 })
      },
      businessPartyCreateIdempotency: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ idempotencyKey })
      }
    };
    const prisma = prismaWithTransaction(tx);
    const service = new BusinessPartyService(prisma, audit as never);
    const targetService = new BusinessEntryCreateTargetService();
    const target = targetService.issue({
      actorUserId: "staff-1",
      action: "business_party.create",
      scene: "business_party",
      entityType: "business_party",
      scope: "global",
      definitionKey: "business_party",
      definitionVersion: 1,
      idempotencyKey,
      fingerprint,
      purpose: "submission"
    });

    const result = await service.createPartyWithIntent("staff-1", {
      target: { entityType: "business_party", createTarget: target.createTarget },
      definitionKey: "business_party",
      definitionVersion: 1,
      idempotencyKey,
      values: {
        name: "受控单位",
        unifiedSocialCreditCode: "91350211m000100y46",
        attachments: []
      }
    });

    expect(result).toMatchObject({ party: { id: "party-intent-1" }, version: { versionNo: 1 } });
    expect(tx.businessPartyCreateIdempotency.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        idempotencyKey,
        action: "business_party.create",
        fingerprint,
        businessPartyId: "party-intent-1"
      })
    });
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: "business_party.create",
      metadata: expect.objectContaining({ idempotencyKey, fingerprint })
    }));
  });

  it("never replays an idempotent result across actors or definition bindings", async () => {
    const idempotencyKey = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({
        attachments: [],
        name: "受控单位",
        type: "organization",
        unifiedSocialCreditCode: "91350211M000100Y46"
      }))
      .digest("hex");
    const targetService = new BusinessEntryCreateTargetService();
    const target = targetService.issue({
      actorUserId: "staff-2",
      action: "business_party.create",
      scene: "business_party",
      entityType: "business_party",
      scope: "global",
      definitionKey: "business_party",
      definitionVersion: 1,
      idempotencyKey,
      fingerprint,
      purpose: "submission"
    });
    const service = new BusinessPartyService(
      {
        businessPartyCreateIdempotency: {
          findUnique: jest.fn().mockResolvedValue({
            idempotencyKey,
            actorUserId: "staff-1",
            action: "business_party.create",
            definitionKey: "business_party",
            definitionVersion: 1,
            fingerprint,
            businessPartyId: "party-1",
            completedAt: new Date("2026-08-26T00:00:00.000Z")
          })
        },
        businessParty: { findUnique: jest.fn().mockResolvedValue({ id: "party-1" }) },
        businessPartyVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "version-1", versionNo: 1 })
        }
      } as unknown as PrismaService,
      audit as never,
      { resolveActiveRoleScopes: jest.fn().mockResolvedValue(["comprehensive_director"]) } as never,
      targetService
    );

    await expect(service.createPartyWithIntent("staff-2", {
      target: { entityType: "business_party", createTarget: target.createTarget },
      definitionKey: "business_party",
      definitionVersion: 1,
      idempotencyKey,
      values: {
        name: "受控单位",
        unifiedSocialCreditCode: "91350211M000100Y46",
        attachments: []
      }
    })).rejects.toThrow("该幂等键已绑定其他创建意图");
  });

  it("rejects a definition probe when the request reaches the create write seam", async () => {
    const idempotencyKey = "22222222-2222-4222-8222-222222222222";
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({
        attachments: [],
        name: "探针单位",
        type: "organization",
        unifiedSocialCreditCode: "91350211M000100Y46"
      }))
      .digest("hex");
    const tx = {
      ...globalRole(),
      businessParty: { findUnique: jest.fn(), create: jest.fn() },
      businessPartyVersion: { create: jest.fn() },
      businessPartyCreateIdempotency: { findUnique: jest.fn(), create: jest.fn() }
    };
    const service = new BusinessPartyService(prismaWithTransaction(tx), audit as never);
    const targetService = new BusinessEntryCreateTargetService();
    const probe = targetService.issue({
      actorUserId: "staff-1",
      action: "business_party.create",
      scene: "business_party",
      entityType: "business_party",
      scope: "global",
      definitionKey: "business_party",
      definitionVersion: 1,
      idempotencyKey,
      fingerprint,
      purpose: "definition_probe"
    });

    await expect(service.createPartyWithIntent("staff-1", {
      target: { entityType: "business_party", createTarget: probe.createTarget },
      definitionKey: "business_party",
      definitionVersion: 1,
      idempotencyKey,
      values: {
        name: "探针单位",
        unifiedSocialCreditCode: "91350211M000100Y46",
        attachments: []
      }
    })).rejects.toThrow("新建目标令牌无效");
    expect(tx.businessParty.create).not.toHaveBeenCalled();
  });

  it("rejects duplicate unified social credit code", async () => {
    const tx = {
      ...globalRole("chairman"),
      businessParty: {
        findUnique: jest.fn().mockResolvedValue({ id: "party-existing" }),
        create: jest.fn()
      },
      businessPartyVersion: { create: jest.fn() }
    };
    const service = new BusinessPartyService(prismaWithTransaction(tx), audit as never);

    await expect(service.createParty("director-1", snapshot)).rejects.toMatchObject({
      response: {
        message: "统一社会信用代码已存在，请核对既有合作单位档案",
        partyId: "party-existing"
      }
    });
    expect(tx.businessParty.create).not.toHaveBeenCalled();
  });

  it.each([false, true])("changes only current status and records the actor when isActive is %s", async (isActive) => {
    const tx = {
      ...globalRole(),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "party-1" }]),
      businessParty: {
        findUnique: jest.fn().mockResolvedValue({ id: "party-1", status: isActive ? "inactive" : "active" }),
        update: jest.fn(), delete: jest.fn()
      },
      businessPartyVersion: { update: jest.fn(), deleteMany: jest.fn() },
      contractPartySnapshot: { updateMany: jest.fn() }
    };
    const service = new BusinessPartyService(prismaWithTransaction(tx), audit as never);
    await expect(service.updateStatus("party-1", "staff-1", { isActive }))
      .resolves.toMatchObject({ status: isActive ? "active" : "inactive", unchanged: false });
    expect(tx.businessParty.update).toHaveBeenCalledWith({
      where: { id: "party-1" }, data: { status: isActive ? "active" : "inactive" }
    });
    expect(tx.businessParty.delete).not.toHaveBeenCalled();
    expect(tx.businessPartyVersion.update).not.toHaveBeenCalled();
    expect(tx.businessPartyVersion.deleteMany).not.toHaveBeenCalled();
    expect(tx.contractPartySnapshot.updateMany).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      actorUserId: "staff-1", action: isActive ? "business_party.enable" : "business_party.disable"
    }));
  });

  it("creates a new immutable version instead of overwriting history", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "party-1" }]),
      ...globalRole(),
      businessParty: {
        findUnique: jest.fn().mockResolvedValue({
          id: "party-1",
          unifiedSocialCreditCode: "91350211M000100Y46"
        }),
        update: jest.fn().mockResolvedValue({ id: "party-1", name: "华东建设集团有限公司" })
      },
      businessPartyVersion: {
        findFirst: jest.fn().mockResolvedValue({ versionNo: 1, snapshot: { ...snapshot, contactName: "原联系人" } }),
        create: jest.fn().mockResolvedValue({ id: "party-version-2", versionNo: 2 }),
        update: jest.fn()
      }
    };
    const service = new BusinessPartyService(prismaWithTransaction(tx), audit as never);

    const result = await service.createVersion("party-1", "staff-1", {
      expectedVersionNo: 1,
      name: "华东建设集团有限公司"
    });

    expect(result.versionNo).toBe(2);
    await expect(service.createVersion("party-1", "staff-1", { name: "过时修改", expectedVersionNo: 0 })).rejects.toThrow("合作单位资料已变化");
    expect(tx.businessPartyVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessPartyId: "party-1",
        versionNo: 2,
        snapshot: expect.objectContaining({ contactName: "原联系人", attachments: snapshot.attachments })
      })
    });
    expect(tx.businessPartyVersion.update).not.toHaveBeenCalled();
    expect(
      (tx as typeof tx & {
        contractGeneratedDocument: { updateMany: jest.Mock };
      }).contractGeneratedDocument.updateMany
    ).not.toHaveBeenCalled();
  });

  it("derives empty attachments for a newly created business-party version", async () => {
    const tx = {
      ...globalRole(),
      businessParty: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "party-1" })
      },
      businessPartyVersion: {
        create: jest.fn().mockResolvedValue({ id: "party-version-1", versionNo: 1 })
      }
    };
    const service = new BusinessPartyService(prismaWithTransaction(tx), audit as never);

    await service.createParty("staff-1", snapshot);

    expect(tx.businessPartyVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        snapshot: expect.objectContaining({
          attachments: []
        })
      })
    });
  });

  it("keeps an identical aggregate party snapshot stable", async () => {
    const currentSnapshot = { name: "乙方", attachments: [] };
    const tx = {
      businessPartyVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "party-version-b", snapshot: currentSnapshot }
        ])
      },
      contractPartySnapshot: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-party-b",
            roleKey: "party_b",
            displayOrder: 1,
            businessPartyVersionId: "party-version-b",
            snapshot: currentSnapshot
          }
        ]),
        deleteMany: jest.fn(),
        update: jest.fn(),
        createMany: jest.fn()
      }
    };
    const service = new BusinessPartyService({} as PrismaService, audit as never);

    await expect(
      service.replaceContractPartiesInTransaction(
        tx as never,
        "contract-version-1",
        [
          {
            roleKey: "party_b",
            displayOrder: 1,
            businessPartyVersionId: "party-version-b",
            snapshot: {}
          }
        ]
      )
    ).resolves.toEqual({ changed: false });
    expect(tx.contractPartySnapshot.deleteMany).not.toHaveBeenCalled();
    expect(tx.contractPartySnapshot.update).not.toHaveBeenCalled();
    expect(tx.contractPartySnapshot.createMany).not.toHaveBeenCalled();
  });

  it.each([false, true])("inactive party rejects new reference but preserves existing reference: %s", async (existing) => {
    const party = { roleKey: "party_b", displayOrder: 1, businessPartyVersionId: "version-inactive", snapshot: { name: "历史单位" } };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "inactive", status: "inactive" }]),
      businessPartyVersion: { findMany: jest.fn().mockResolvedValue([{ id: "version-inactive", businessPartyId: "inactive", snapshot: party.snapshot }]) },
      contractPartySnapshot: {
        findMany: jest.fn().mockResolvedValue(existing ? [{ id: "old", ...party }] : []),
        deleteMany: jest.fn(), update: jest.fn(), createMany: jest.fn()
      }
    };
    const service = new BusinessPartyService({} as PrismaService, audit as never);
    const result = service.replaceContractPartiesInTransaction(tx as never, "draft", [party]);
    if (existing) await expect(result).resolves.toEqual({ changed: false });
    else await expect(result).rejects.toThrow("合作单位已停用");
    expect(tx.contractPartySnapshot.createMany).not.toHaveBeenCalled();
  });

  it("uses the authoritative party version snapshot during aggregate replacement", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "active-party", status: "active" }]),
      businessPartyVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "party-version-b", businessPartyId: "active-party",
            snapshot: { name: "数据库权威乙方", attachments: [] }
          }
        ])
      },
      contractPartySnapshot: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
        update: jest.fn(),
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const service = new BusinessPartyService({} as PrismaService, audit as never);

    await expect(
      service.replaceContractPartiesInTransaction(
        tx as never,
        "contract-version-1",
        [
          {
            roleKey: "party_b",
            displayOrder: 1,
            businessPartyVersionId: "party-version-b",
            snapshot: { name: "客户端伪造乙方" }
          }
        ]
      )
    ).resolves.toEqual({ changed: true });
    expect(tx.contractPartySnapshot.createMany).toHaveBeenCalledWith({
      data: [
        {
          contractVersionId: "contract-version-1",
          roleKey: "party_b",
          displayOrder: 1,
          businessPartyVersionId: "party-version-b",
          snapshot: { name: "数据库权威乙方", attachments: [] }
        }
      ]
    });
  });

  it.each([
    {
      input: { ...snapshot, name: "" },
      message: "请填写合作单位名称"
    },
    {
      input: { ...snapshot, attachments: null },
      message: "合作单位附件必须是数组"
    },
    {
      input: {
        ...snapshot,
        attachments: [{ category: "invalid", fileId: "file-1", name: "附件" }]
      },
      message: "合作单位附件信息不正确"
    }
  ])("合作单位资料无效时返回中文错误", async ({ input, message }) => {
    const tx = {
      ...globalRole(),
      businessParty: { findUnique: jest.fn(), create: jest.fn() },
      businessPartyVersion: { create: jest.fn() }
    };
    const service = new BusinessPartyService(prismaWithTransaction(tx), audit as never);

    await expect(service.createParty("staff-1", input as never)).rejects.toThrow(message);
    expect(tx.businessParty.create).not.toHaveBeenCalled();
  });

  it("非公司级综合部主管或董事长不能维护合作单位档案", async () => {
    const tx = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn() },
      businessParty: { create: jest.fn() },
      businessPartyVersion: { create: jest.fn() }
    };
    const service = new BusinessPartyService(prismaWithTransaction(tx), audit as never);

    await expect(service.createParty("employee-1", snapshot)).rejects.toThrow(
      "当前账号不可用或岗位数据异常"
    );
    expect(tx.businessParty.create).not.toHaveBeenCalled();
  });

  it("permanently removes retired contract-party mutation methods from the service surface", () => {
    expect("addContractParty" in BusinessPartyService.prototype).toBe(false);
    expect("updateContractPartyRole" in BusinessPartyService.prototype).toBe(false);
    expect("removeContractParty" in BusinessPartyService.prototype).toBe(false);
  });

  it.each(["engineering_department_director", "engineering_director"] as const)(
    "allows %s to read business party detail without 403",
    async (roleKey) => {
      const prisma = {
        user: {
          findUnique: jest.fn().mockResolvedValue({ isActive: true }),
          findMany: jest.fn().mockResolvedValue([{ id: "creator-1", name: "综合主管" }])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValueOnce([{ positionId: "pos-1" }]).mockResolvedValueOnce([])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ key: roleKey }]) },
        businessParty: {
          findUnique: jest.fn().mockResolvedValue({
            id: "party-1",
            name: "测试合作单位",
            status: "active",
            createdByUserId: "creator-1"
          })
        },
        businessPartyVersion: {
          findMany: jest.fn().mockResolvedValue([
            { id: "ver-1", businessPartyId: "party-1", versionNo: 1, createdByUserId: "creator-1", snapshot: {} }
          ])
        }
      };
      const service = new BusinessPartyService(prisma as never, audit as never);

      await expect(service.get("party-1", "eng-1")).resolves.toMatchObject({
        party: expect.objectContaining({ id: "party-1", name: "测试合作单位", createdByName: "综合主管" }),
        versions: [expect.objectContaining({ id: "ver-1", versionNo: 1 })]
      });
    }
  );
});
