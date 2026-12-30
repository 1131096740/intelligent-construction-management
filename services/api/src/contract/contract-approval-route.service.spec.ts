import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { ContractApprovalRouteService } from "./contract-approval-route.service";

type RouteTx = Pick<Prisma.TransactionClient, "$queryRaw">;

interface CandidateRow {
  userId: string;
  roleKey: string;
}

function txFor(input?: {
  projectActive?: boolean;
  projectApplicantRoles?: CandidateRow[];
  globalApplicantRoles?: CandidateRow[];
  projectCandidates?: CandidateRow[];
  globalCandidates?: CandidateRow[];
}) {
  const responses = [
    input?.projectActive === false ? [{ id: "project-1", isActive: false }] : [{ id: "project-1", isActive: true }],
    input?.projectApplicantRoles ?? [{ userId: "staff-1", roleKey: "contract_staff" }],
    input?.globalApplicantRoles ?? [],
    input?.projectCandidates ?? [
      { userId: "manager-2", roleKey: "project_manager" },
      { userId: "engineer-2", roleKey: "engineering_director" }
    ],
    input?.globalCandidates ?? [
      { userId: "contract-director-2", roleKey: "contract_director" },
      { userId: "material-director-2", roleKey: "material_director" },
      { userId: "comprehensive-director-2", roleKey: "comprehensive_director" },
      { userId: "finance-director-2", roleKey: "finance_director" },
      { userId: "deputy-gm-2", roleKey: "deputy_general_manager" },
      { userId: "chairman-2", roleKey: "chairman" },
      { userId: "general-manager-2", roleKey: "general_manager" }
    ]
  ];
  const $queryRaw = jest.fn();
  for (const response of responses) {
    $queryRaw.mockResolvedValueOnce(response);
  }
  return { tx: { $queryRaw } as unknown as RouteTx, $queryRaw };
}

function contract(contractTypeKey: string | null, projectId = "project-1") {
  return { id: "contract-1", projectId, contractTypeKey };
}

describe("ContractApprovalRouteService", () => {
  const service = new ContractApprovalRouteService();

  function changeTx(input?: {
    projectApplicantRoles?: CandidateRow[];
    globalApplicantRoles?: CandidateRow[];
    projectCandidates?: CandidateRow[];
    globalCandidates?: CandidateRow[];
  }) {
    return {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: "project-1", isActive: true }])
        .mockResolvedValueOnce(input?.projectApplicantRoles ?? [{ userId: "staff-1", roleKey: "contract_staff" }])
        .mockResolvedValueOnce(input?.globalApplicantRoles ?? [])
        .mockResolvedValueOnce(input?.projectCandidates ?? [{ userId: "manager-1", roleKey: "project_manager" }])
        .mockResolvedValueOnce(input?.globalCandidates ?? [
          { userId: "director-1", roleKey: "contract_director" },
          { userId: "finance-1", roleKey: "finance_director" },
          { userId: "deputy-gm-1", roleKey: "deputy_general_manager" },
          { userId: "chairman-1", roleKey: "chairman" },
          { userId: "gm-1", roleKey: "general_manager" }
        ])
    };
  }

  it("freezes the single governed contract-change route with concrete candidates", async () => {
    const tx = changeTx();

    const result = await service.freezeContractChangeRoute(
      tx as unknown as Prisma.TransactionClient,
      contract("material_purchase"),
      "staff-1"
    );

    expect(result.map((node) => node.roleKeys.join("|"))).toEqual([
      "project_manager",
      "contract_director",
      "finance_director",
      "deputy_general_manager",
      "chairman|general_manager"
    ]);
    expect(result.map((node) => node.roleScopesByRole)).toEqual([
      { project_manager: "project" },
      { contract_director: "global" },
      { finance_director: "global" },
      { deputy_general_manager: "global" },
      { chairman: "global", general_manager: "global" }
    ]);
    expect(result.at(-2)?.candidateUserIds).toEqual(["deputy-gm-1"]);
    expect(result.at(-1)?.candidateUserIds).toEqual(["chairman-1", "gm-1"]);
  });

  it("freezes the contract-director self-review node when the company director initiates a change", async () => {
    const tx = changeTx({
      projectApplicantRoles: [],
      globalApplicantRoles: [{ userId: "director-1", roleKey: "contract_director" }],
      globalCandidates: [
        { userId: "director-1", roleKey: "contract_director" },
        { userId: "finance-1", roleKey: "finance_director" },
        { userId: "deputy-gm-1", roleKey: "deputy_general_manager" },
        { userId: "chairman-1", roleKey: "chairman" },
        { userId: "gm-1", roleKey: "general_manager" }
      ]
    });

    const result = await service.freezeContractChangeRoute(
      tx as unknown as Prisma.TransactionClient,
      contract("generic_contract"),
      "director-1"
    );

    expect(result.map((node) => node.roleKeys)).toEqual([
      ["project_manager"],
      ["contract_director"],
      ["finance_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
    expect(result[1]?.candidateUserIdsByRole).toEqual({ contract_director: ["director-1"] });
    expect(result.filter((_, idx) => idx !== 1).flatMap((node) => node.candidateUserIds)).not.toContain("director-1");
  });

  it("fails closed when the change applicant is not project contract staff or company director", async () => {
    const tx = changeTx({ projectApplicantRoles: [], globalApplicantRoles: [] });

    await expect(service.freezeContractChangeRoute(
      tx as unknown as Prisma.TransactionClient,
      contract("material_purchase"),
      "other-user"
    )).rejects.toThrow("仅允许该项目合同员、公司合同员或合同部主管发起合同变更");
  });

  it.each([
    [
      "material_purchase",
      ["project_manager", "material_director", "contract_director", "finance_director", "deputy_general_manager", "chairman|general_manager"]
    ],
    [
      "equipment_rental",
      ["project_manager", "material_director", "contract_director", "finance_director", "deputy_general_manager", "chairman|general_manager"]
    ],
    [
      "labor_subcontract",
      ["project_manager", "engineering_director", "contract_director", "finance_director", "deputy_general_manager", "chairman|general_manager"]
    ],
    [
      "professional_subcontract",
      ["project_manager", "engineering_director", "contract_director", "finance_director", "deputy_general_manager", "chairman|general_manager"]
    ],
    [
      "generic_contract",
      ["project_manager", "comprehensive_director", "contract_director", "finance_director", "deputy_general_manager", "chairman|general_manager"]
    ]
  ])("freezes the complete %s route and concrete candidates", async (contractTypeKey, expected) => {
    const { tx } = txFor();

    const frozen = await service.freezeNewContractRoute(
      tx as Prisma.TransactionClient,
      contract(contractTypeKey),
      "staff-1"
    );

    expect(frozen.map((node) => node.roleKeys.join("|"))).toEqual(expected);
    expect(frozen.every((node) => Object.prototype.hasOwnProperty.call(node, "candidateUserIdsByRole"))).toBe(true);
    expect(frozen.at(-1)).toMatchObject({
      candidateUserIds: ["chairman-2", "general-manager-2"],
      candidateUserIdsByRole: {
        chairman: ["chairman-2"],
        general_manager: ["general-manager-2"]
      }
    });
  });

  it("keeps the contract-director node for a project contract staff applicant", async () => {
    const { tx } = txFor();

    const frozen = await service.freezeNewContractRoute(
      tx as Prisma.TransactionClient,
      contract("material_purchase"),
      "staff-1"
    );

    expect(frozen[2]?.roleKeys).toEqual(["contract_director"]);
  });

  it("freezes the director self-review node but keeps later required nodes distinct", async () => {
    const { tx } = txFor({
      projectApplicantRoles: [],
      globalApplicantRoles: [{ userId: "director-1", roleKey: "contract_director" }],
      globalCandidates: [
        { userId: "director-1", roleKey: "contract_director" },
        { userId: "material-director-2", roleKey: "material_director" },
        { userId: "comprehensive-director-2", roleKey: "comprehensive_director" },
        { userId: "finance-director-2", roleKey: "finance_director" },
        { userId: "deputy-gm-2", roleKey: "deputy_general_manager" },
        { userId: "chairman-2", roleKey: "chairman" },
        { userId: "general-manager-2", roleKey: "general_manager" }
      ]
    });

    const frozen = await service.freezeNewContractRoute(
      tx as Prisma.TransactionClient,
      contract("generic_contract"),
      "director-1"
    );

    expect(frozen.map((node) => node.roleKeys)).toEqual([
      ["project_manager"],
      ["comprehensive_director"],
      ["contract_director"],
      ["finance_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
    expect(frozen[2]?.candidateUserIdsByRole).toEqual({ contract_director: ["director-1"] });
    expect(frozen.filter((_, index) => index !== 2).flatMap((node) => node.candidateUserIds)).not.toContain("director-1");
  });

  it("does not treat a project-scoped legacy contract director as an applicant role", async () => {
    const { tx } = txFor({ projectApplicantRoles: [], globalApplicantRoles: [] });

    await expect(
      service.freezeNewContractRoute(tx as Prisma.TransactionClient, contract("generic_contract"), "legacy-director")
    ).rejects.toThrow("仅允许该项目合同员、公司合同员或合同部主管发起新合同审批");
  });

  it.each(["other", "general_direct_payment", "general_settlement"] as const)(
    "routes %s through the 6-role comprehensive_director approval route",
    async (contractTypeKey) => {
      const { tx } = txFor();
      const frozen = await service.freezeNewContractRoute(
        tx as Prisma.TransactionClient,
        contract(contractTypeKey),
        "staff-1"
      );
      expect(frozen.map((node) => node.roleKeys)).toEqual([
        ["project_manager"],
        ["comprehensive_director"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);
    }
  );

  it.each([null, "", "unknown_type"])("fails closed for an unsupported type: %p", async (contractTypeKey) => {
    const { tx } = txFor();

    await expect(
      service.freezeNewContractRoute(tx as Prisma.TransactionClient, contract(contractTypeKey), "staff-1")
    ).rejects.toThrow("合同类型无法匹配审批路线，请先完善合同类型");
  });

  it("fails closed when the project is inactive", async () => {
    const { tx } = txFor({ projectActive: false });

    await expect(
      service.freezeNewContractRoute(tx as Prisma.TransactionClient, contract("material_purchase"), "staff-1")
    ).rejects.toThrow("合同所属项目不存在或已停用");
  });

  it("keeps candidates isolated to the locked contract project and uses only the transaction client", async () => {
    const { tx, $queryRaw } = txFor();

    await service.freezeNewContractRoute(
      tx as Prisma.TransactionClient,
      contract("material_purchase", "project-locked"),
      "staff-1"
    );

    expect($queryRaw).toHaveBeenCalledTimes(5);
    const sql = $queryRaw.mock.calls.map(([query]) => query.strings.join(" ")).join("\n");
    expect(sql).toContain('FROM "ProjectMember"');
    expect(sql).toContain('up."projectId" IS NULL');
    expect(sql).toContain('u."isActive" = TRUE');
    expect(sql).toContain('pm."positionKey" IN');
    expect(sql).toContain('p."key" IN');
    expect(sql).not.toContain("budget_staff");
  });

  it("checks project-engineer uniqueness before excluding the applicant", async () => {
    const { tx } = txFor({
      projectCandidates: [
        { userId: "staff-1", roleKey: "engineering_director" },
        { userId: "engineer-2", roleKey: "engineering_director" },
        { userId: "manager-2", roleKey: "project_manager" }
      ]
    });

    await expect(
      service.freezeNewContractRoute(tx as Prisma.TransactionClient, contract("labor_subcontract"), "staff-1")
    ).rejects.toThrow("所属项目的项目技术总工配置冲突");
  });

  it.each([
    ["labor_subcontract", false],
    ["labor_subcontract", "serial"],
    ["labor_subcontract", "parallel"],
    ["professional_subcontract", false],
    ["professional_subcontract", "serial"],
    ["professional_subcontract", "parallel"]
  ] as const)(
    "omits the project chief engineer node for %s (mode=%s) when no active engineering_director is configured",
    async (contractTypeKey, mode) => {
      const { tx } = txFor({
        projectCandidates: [{ userId: "manager-2", roleKey: "project_manager" }]
      });

      const frozen = await service.freezeNewContractRoute(
        tx as Prisma.TransactionClient,
        contract(contractTypeKey),
        "staff-1",
        mode
      );

      expect(frozen.map((node) => node.roleKeys.join("|"))).toEqual([
        "project_manager",
        "contract_director",
        "finance_director",
        "deputy_general_manager",
        "chairman|general_manager"
      ]);
      expect(frozen.some((node) => node.roleKeys.includes("engineering_director"))).toBe(false);
    }
  );

  it.each(["labor_subcontract", "professional_subcontract"] as const)(
    "automatically restores the 项目技术总工 node for %s once an active engineering_director is configured",
    async (contractTypeKey) => {
      const { tx } = txFor({
        projectCandidates: [
          { userId: "manager-2", roleKey: "project_manager" },
          { userId: "engineer-2", roleKey: "engineering_director" }
        ]
      });

      const frozen = await service.freezeNewContractRoute(
        tx as Prisma.TransactionClient,
        contract(contractTypeKey),
        "staff-1",
        "serial"
      );

      expect(frozen.map((node) => node.roleKeys.join("|"))).toEqual([
        "project_manager",
        "engineering_director",
        "contract_director",
        "finance_director",
        "deputy_general_manager",
        "chairman|general_manager"
      ]);
      expect(frozen[1]).toMatchObject({
        name: "项目技术总工",
        roleKeys: ["engineering_director"],
        candidateUserIds: ["engineer-2"],
        roleScopesByRole: { engineering_director: "project" }
      });
    }
  );

  it("retains the engineering_director node in relaxed V2 mode when multiple engineers exist, without skipping other unconfigured nodes", async () => {
    const { tx: conflictSerialTx } = txFor({
      projectCandidates: [
        { userId: "manager-2", roleKey: "project_manager" },
        { userId: "engineer-1", roleKey: "engineering_director" },
        { userId: "engineer-2", roleKey: "engineering_director" }
      ]
    });
    const serialNodes = await service.freezeNewContractRoute(
      conflictSerialTx as Prisma.TransactionClient,
      contract("labor_subcontract"),
      "staff-1",
      "serial"
    );
    expect(serialNodes[1]).toMatchObject({
      name: "项目技术总工",
      roleKeys: ["engineering_director"],
      candidateUserIds: ["engineer-1", "engineer-2"]
    });

    // Non-engineer nodes (project_manager, material_director, comprehensive_director, contract_director, finance_director, deputy_general_manager, chairman|general_manager) must NEVER be auto-skipped
    const { tx: missingPmSerialTx } = txFor({
      projectCandidates: [{ userId: "engineer-2", roleKey: "engineering_director" }]
    });
    const withEmptyPm = await service.freezeNewContractRoute(
      missingPmSerialTx as Prisma.TransactionClient,
      contract("labor_subcontract"),
      "staff-1",
      "serial"
    );
    expect(withEmptyPm[0]).toMatchObject({
      name: "项目经理",
      roleKeys: ["project_manager"],
      candidateUserIds: []
    });

    const { tx: missingMaterialV1Tx } = txFor({
      globalCandidates: [
        { userId: "contract-director-2", roleKey: "contract_director" },
        { userId: "finance-director-2", roleKey: "finance_director" },
        { userId: "deputy-gm-2", roleKey: "deputy_general_manager" },
        { userId: "chairman-2", roleKey: "chairman" }
      ]
    });
    await expect(
      service.freezeNewContractRoute(
        missingMaterialV1Tx as Prisma.TransactionClient,
        contract("material_purchase"),
        "staff-1"
      )
    ).rejects.toThrow("物资主管没有可审批本合同的人员，请先完善岗位配置");

    const { tx: missingCompV1Tx } = txFor({
      globalCandidates: [
        { userId: "contract-director-2", roleKey: "contract_director" },
        { userId: "finance-director-2", roleKey: "finance_director" },
        { userId: "deputy-gm-2", roleKey: "deputy_general_manager" },
        { userId: "chairman-2", roleKey: "chairman" }
      ]
    });
    await expect(
      service.freezeNewContractRoute(
        missingCompV1Tx as Prisma.TransactionClient,
        contract("generic_contract"),
        "staff-1"
      )
    ).rejects.toThrow("综合部主管没有可审批本合同的人员，请先完善岗位配置");
  });

  it("retains the applicant as the project engineer approver", async () => {
    const { tx } = txFor({
      projectCandidates: [
        { userId: "staff-1", roleKey: "engineering_director" },
        { userId: "manager-2", roleKey: "project_manager" }
      ]
    });

    await expect(
      service.freezeNewContractRoute(tx as Prisma.TransactionClient, contract("professional_subcontract"), "staff-1")
    ).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ roleKeys: ["engineering_director"], candidateUserIds: ["staff-1"] })]));
  });

  it("retains the applicant as the project manager approver", async () => {
    const { tx } = txFor({
      projectCandidates: [{ userId: "staff-1", roleKey: "project_manager" }]
    });

    await expect(
      service.freezeNewContractRoute(tx as Prisma.TransactionClient, contract("material_purchase"), "staff-1")
    ).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ roleKeys: ["project_manager"], candidateUserIds: ["staff-1"] })]));
  });

  it("keeps both OR role keys and accepts one remaining leader", async () => {
    const { tx } = txFor({
      globalCandidates: [
        { userId: "contract-director-2", roleKey: "contract_director" },
        { userId: "material-director-2", roleKey: "material_director" },
        { userId: "finance-director-2", roleKey: "finance_director" },
        { userId: "deputy-gm-2", roleKey: "deputy_general_manager" },
        { userId: "chairman-2", roleKey: "chairman" }
      ]
    });

    const frozen = await service.freezeNewContractRoute(
      tx as Prisma.TransactionClient,
      contract("material_purchase"),
      "staff-1"
    );

    expect(frozen.at(-1)).toMatchObject({
      roleKeys: ["chairman", "general_manager"],
      candidateUserIds: ["chairman-2"],
      candidateUserIdsByRole: { chairman: ["chairman-2"], general_manager: [] }
    });
  });

  it("blocks when no chairman or general manager remains after excluding the applicant", async () => {
    const { tx } = txFor({
      globalCandidates: [
        { userId: "contract-director-2", roleKey: "contract_director" },
        { userId: "material-director-2", roleKey: "material_director" },
        { userId: "finance-director-2", roleKey: "finance_director" },
        { userId: "deputy-gm-2", roleKey: "deputy_general_manager" }
      ]
    });

    await expect(
      service.freezeNewContractRoute(tx as Prisma.TransactionClient, contract("equipment_rental"), "staff-1")
    ).rejects.toThrow("董事长或总经理没有可审批本合同的人员，请先完善岗位配置");
  });

  it("blocks serial freeze when no active deputy_general_manager is configured and retains pending duty in parallel mode", async () => {
    const { tx: serialTx } = txFor({
      globalCandidates: [
        { userId: "contract-director-2", roleKey: "contract_director" },
        { userId: "material-director-2", roleKey: "material_director" },
        { userId: "finance-director-2", roleKey: "finance_director" },
        { userId: "chairman-2", roleKey: "chairman" }
      ]
    });

    await expect(
      service.freezeNewContractRoute(serialTx as Prisma.TransactionClient, contract("material_purchase"), "staff-1")
    ).rejects.toThrow("副总经理没有可审批本合同的人员，请先完善岗位配置");

    const { tx: parallelTx } = txFor({
      globalCandidates: [
        { userId: "contract-director-2", roleKey: "contract_director" },
        { userId: "material-director-2", roleKey: "material_director" },
        { userId: "finance-director-2", roleKey: "finance_director" },
        { userId: "chairman-2", roleKey: "chairman" }
      ]
    });

    const parallelNodes = await service.freezeNewContractRoute(
      parallelTx as Prisma.TransactionClient,
      contract("material_purchase"),
      "staff-1",
      true
    );
    expect(parallelNodes.at(-2)).toMatchObject({
      name: "副总经理",
      mode: "any",
      roleKeys: ["deputy_general_manager"],
      candidateUserIds: [],
      protocolVersion: 1,
      executionMode: "parallel",
      approvedRoleKeys: []
    });
    expect(parallelNodes.at(-1)).toMatchObject({
      name: "董事长/总经理",
      mode: "any",
      roleKeys: ["chairman", "general_manager"],
      protocolVersion: 1,
      executionMode: "parallel",
      approvedRoleKeys: []
    });
  });

  it("sorts and de-duplicates every frozen candidate list", async () => {
    const { tx } = txFor({
      globalCandidates: [
        { userId: "contract-z", roleKey: "contract_director" },
        { userId: "contract-a", roleKey: "contract_director" },
        { userId: "contract-a", roleKey: "contract_director" },
        { userId: "material-1", roleKey: "material_director" },
        { userId: "finance-1", roleKey: "finance_director" },
        { userId: "deputy-gm-1", roleKey: "deputy_general_manager" },
        { userId: "leader-z", roleKey: "chairman" },
        { userId: "leader-a", roleKey: "general_manager" }
      ]
    });

    const frozen = await service.freezeNewContractRoute(
      tx as Prisma.TransactionClient,
      contract("material_purchase"),
      "staff-1"
    );

    expect(frozen[2]?.candidateUserIds).toEqual(["contract-a", "contract-z"]);
    expect(frozen.at(-1)?.candidateUserIds).toEqual(["leader-a", "leader-z"]);
  });

  const integrationTest = process.env.RUN_CONTRACT_ROUTE_CONCURRENCY === "1" ? it : it.skip;
  integrationTest("serializes canonical role revocation against route freezing on two connections", async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl || process.env.NODE_ENV === "production") {
      throw new Error("合同路线并发测试必须连接非生产隔离数据库");
    }
    const schema = `contract_route_${randomUUID().replace(/-/g, "")}`;
    const admin = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    const isolatedUrl = new URL(databaseUrl);
    isolatedUrl.searchParams.set("schema", schema);
    const submitClient = new PrismaClient({ datasources: { db: { url: isolatedUrl.toString() } } });
    const roleClient = new PrismaClient({ datasources: { db: { url: isolatedUrl.toString() } } });

    try {
      await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await submitClient.$executeRawUnsafe(`CREATE TABLE "Project" ("id" TEXT PRIMARY KEY, "isActive" BOOLEAN NOT NULL)`);
      await submitClient.$executeRawUnsafe(`CREATE TABLE "User" ("id" TEXT PRIMARY KEY, "isActive" BOOLEAN NOT NULL)`);
      await submitClient.$executeRawUnsafe(`CREATE TABLE "Position" ("id" TEXT PRIMARY KEY, "key" TEXT NOT NULL UNIQUE)`);
      await submitClient.$executeRawUnsafe(`CREATE TABLE "UserPosition" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "positionId" TEXT NOT NULL, "projectId" TEXT)`);
      await submitClient.$executeRawUnsafe(`CREATE TABLE "ProjectMember" ("id" TEXT PRIMARY KEY, "projectId" TEXT NOT NULL, "userId" TEXT NOT NULL, "positionKey" TEXT NOT NULL)`);
      await submitClient.$executeRawUnsafe(`CREATE TABLE "ApprovalInstance" ("id" TEXT PRIMARY KEY, "frozenNodes" JSONB NOT NULL)`);
      await submitClient.$executeRawUnsafe(`INSERT INTO "Project" VALUES ('project-1', TRUE)`);
      await submitClient.$executeRawUnsafe(`
        INSERT INTO "User" VALUES
          ('staff-1', TRUE), ('manager-1', TRUE), ('contract-director-1', TRUE),
          ('material-director-1', TRUE), ('finance-director-1', TRUE), ('deputy-gm-1', TRUE), ('chairman-1', TRUE)
      `);
      await submitClient.$executeRawUnsafe(`
        INSERT INTO "Position" VALUES
          ('position-contract', 'contract_director'),
          ('position-material', 'material_director'),
          ('position-finance', 'finance_director'),
          ('position-deputy-gm', 'deputy_general_manager'),
          ('position-chairman', 'chairman')
      `);
      await submitClient.$executeRawUnsafe(`
        INSERT INTO "UserPosition" VALUES
          ('up-contract', 'contract-director-1', 'position-contract', NULL),
          ('up-material', 'material-director-1', 'position-material', NULL),
          ('up-finance', 'finance-director-1', 'position-finance', NULL),
          ('up-deputy-gm', 'deputy-gm-1', 'position-deputy-gm', NULL),
          ('up-chairman', 'chairman-1', 'position-chairman', NULL)
      `);
      await submitClient.$executeRawUnsafe(`
        INSERT INTO "ProjectMember" VALUES
          ('pm-staff', 'project-1', 'staff-1', 'contract_staff'),
          ('pm-manager', 'project-1', 'manager-1', 'project_manager')
      `);

      let routeLocked!: () => void;
      let releaseSubmit!: () => void;
      const routeLockedPromise = new Promise<void>((resolve) => { routeLocked = resolve; });
      const releaseSubmitPromise = new Promise<void>((resolve) => { releaseSubmit = resolve; });
      const submitFirst = submitClient.$transaction(async (tx) => {
        const nodes = await service.freezeContractChangeRoute(
          tx,
          contract("material_purchase"),
          "staff-1"
        );
        routeLocked();
        await releaseSubmitPromise;
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "ApprovalInstance" ("id", "frozenNodes")
          VALUES ('submit-first', ${JSON.stringify(nodes)}::jsonb)
        `);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      await routeLockedPromise;
      let projectRoleRevoked = false;
      const revokeProjectRole = roleClient.$transaction(async (tx) => {
        await tx.$executeRaw`DELETE FROM "ProjectMember" WHERE "id" = 'pm-manager'`;
        projectRoleRevoked = true;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(projectRoleRevoked).toBe(false);
      releaseSubmit();
      await Promise.all([submitFirst, revokeProjectRole]);
      const [submitFirstInstance] = await submitClient.$queryRaw<Array<{ frozenNodes: unknown }>>`
        SELECT "frozenNodes" FROM "ApprovalInstance" WHERE "id" = 'submit-first'
      `;
      expect(JSON.stringify(submitFirstInstance.frozenNodes)).toContain("manager-1");
      expect(await submitClient.$queryRaw`SELECT 1 FROM "ProjectMember" WHERE "id" = 'pm-manager'`)
        .toEqual([]);

      await submitClient.$executeRaw`INSERT INTO "ProjectMember" VALUES ('pm-manager', 'project-1', 'manager-1', 'project_manager')`;
      let globalRoleDeleted!: () => void;
      let releaseRoleDelete!: () => void;
      const globalRoleDeletedPromise = new Promise<void>((resolve) => { globalRoleDeleted = resolve; });
      const releaseRoleDeletePromise = new Promise<void>((resolve) => { releaseRoleDelete = resolve; });
      const revokeGlobalRoleFirst = roleClient.$transaction(async (tx) => {
        await tx.$executeRaw`DELETE FROM "UserPosition" WHERE "id" = 'up-material'`;
        globalRoleDeleted();
        await releaseRoleDeletePromise;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      await globalRoleDeletedPromise;
      const blockedSubmit = submitClient.$transaction(async (tx) => {
        const nodes = await service.freezeNewContractRoute(
          tx,
          contract("material_purchase"),
          "staff-1"
        );
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "ApprovalInstance" ("id", "frozenNodes")
          VALUES ('revoke-first', ${JSON.stringify(nodes)}::jsonb)
        `);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      await new Promise((resolve) => setTimeout(resolve, 30));
      releaseRoleDelete();
      await revokeGlobalRoleFirst;
      const blockedError = await blockedSubmit.catch((error: unknown) => error);
      expect(blockedError).toMatchObject({
        code: "P2010",
        meta: expect.objectContaining({ code: "40001" })
      });
      expect(await submitClient.$queryRaw`SELECT 1 FROM "ApprovalInstance" WHERE "id" = 'revoke-first'`)
        .toEqual([]);

      await submitClient.$executeRaw`
        INSERT INTO "ProjectMember" VALUES ('pm-staff', 'project-1', 'staff-1', 'contract_staff')
        ON CONFLICT ("id") DO NOTHING
      `;
      await submitClient.$executeRaw`
        INSERT INTO "UserPosition" VALUES ('up-material', 'material-director-1', 'position-material', NULL)
        ON CONFLICT ("id") DO NOTHING
      `;
      let applicantRouteLocked!: () => void;
      let releaseApplicantSubmit!: () => void;
      const applicantRouteLockedPromise = new Promise<void>((resolve) => { applicantRouteLocked = resolve; });
      const releaseApplicantSubmitPromise = new Promise<void>((resolve) => { releaseApplicantSubmit = resolve; });
      const applicantSubmitFirst = submitClient.$transaction(async (tx) => {
        const nodes = await service.freezeContractChangeRoute(
          tx,
          contract("material_purchase"),
          "staff-1"
        );
        applicantRouteLocked();
        await releaseApplicantSubmitPromise;
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "ApprovalInstance" ("id", "frozenNodes")
          VALUES ('applicant-submit-first', ${JSON.stringify(nodes)}::jsonb)
        `);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      await applicantRouteLockedPromise;
      let applicantRoleRevoked = false;
      const revokeApplicantRole = roleClient.$transaction(async (tx) => {
        await tx.$executeRaw`DELETE FROM "ProjectMember" WHERE "id" = 'pm-staff'`;
        applicantRoleRevoked = true;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(applicantRoleRevoked).toBe(false);
      releaseApplicantSubmit();
      await Promise.all([applicantSubmitFirst, revokeApplicantRole]);
      expect(await submitClient.$queryRaw`SELECT 1 FROM "ApprovalInstance" WHERE "id" = 'applicant-submit-first'`)
        .toHaveLength(1);
      expect(await submitClient.$queryRaw`SELECT 1 FROM "ProjectMember" WHERE "id" = 'pm-staff'`)
        .toEqual([]);

      let applicantRoleDeleted!: () => void;
      let releaseApplicantDelete!: () => void;
      const applicantRoleDeletedPromise = new Promise<void>((resolve) => { applicantRoleDeleted = resolve; });
      const releaseApplicantDeletePromise = new Promise<void>((resolve) => { releaseApplicantDelete = resolve; });
      await submitClient.$executeRaw`
        INSERT INTO "ProjectMember" VALUES ('pm-staff', 'project-1', 'staff-1', 'contract_staff')
      `;
      const revokeApplicantFirst = roleClient.$transaction(async (tx) => {
        await tx.$executeRaw`DELETE FROM "ProjectMember" WHERE "id" = 'pm-staff'`;
        applicantRoleDeleted();
        await releaseApplicantDeletePromise;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      await applicantRoleDeletedPromise;
      const applicantBlockedSubmit = submitClient.$transaction(async (tx) => {
        const nodes = await service.freezeContractChangeRoute(
          tx,
          contract("material_purchase"),
          "staff-1"
        );
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "ApprovalInstance" ("id", "frozenNodes")
          VALUES ('applicant-revoke-first', ${JSON.stringify(nodes)}::jsonb)
        `);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      await new Promise((resolve) => setTimeout(resolve, 30));
      releaseApplicantDelete();
      await revokeApplicantFirst;
      const applicantBlockedError = await applicantBlockedSubmit.catch((error: unknown) => error);
      expect(applicantBlockedError).toBeInstanceOf(Error);
      expect(await submitClient.$queryRaw`SELECT 1 FROM "ApprovalInstance" WHERE "id" = 'applicant-revoke-first'`)
        .toEqual([]);
    } finally {
      await Promise.allSettled([submitClient.$disconnect(), roleClient.$disconnect()]);
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
    }
  }, 20_000);
});
