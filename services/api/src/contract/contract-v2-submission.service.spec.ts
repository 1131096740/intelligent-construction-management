import { ContractV2SubmissionService } from "./contract-v2-submission.service";
import { contractParallelDutyIdentity } from "./contract-parallel-duty-access";

jest.mock("./contract-parallel-duty-access", () => ({
  ...jest.requireActual("./contract-parallel-duty-access"),
  contractParallelDutyIdentity: jest.fn()
}));

describe("ContractV2SubmissionService return_to_previous node cleanup (P2-9)", () => {
  it("clears approvedRoleKeys on both targetNodeIndex - 1 and targetNodeIndex on serial return_to_previous", async () => {
    const fingerprint = "a".repeat(64);
    const updatedAt = new Date("2026-12-20T08:00:00.000Z");
    const version = {
      id: "cv-1",
      contractId: "c-1",
      numericProtocolVersion: 2,
      signingSubjectType: "our_company",
      status: "in_approval",
      documentContentRevision: 1,
      documentContentFingerprint: fingerprint,
      updatedAt
    };
    const round = {
      id: "round-1",
      businessType: "contract_version",
      businessId: version.id,
      flowType: "contract.approve",
      status: "in_progress",
      applicantUserId: "u-staff",
      currentNodeIndex: 1,
      updatedAt,
      frozenNodes: [
        {
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          approvedRoleKeys: ["project_manager"],
          executionMode: "serial",
          protocolVersion: 1,
          submissionSnapshot: {
            submissionProtocolVersion: 2,
            contractVersionId: version.id,
            documentContentRevision: 1,
            documentContentFingerprint: fingerprint
          }
        },
        {
          name: "合同部会签",
          mode: "all",
          roleKeys: ["contract_director", "finance_director"],
          approvedRoleKeys: ["contract_director"],
          executionMode: "serial",
          protocolVersion: 1
        }
      ]
    };

    jest.mocked(contractParallelDutyIdentity).mockResolvedValue({
      approvedRoleKey: "finance_director",
      representedUserId: "u-fin",
      viaAssignment: false,
      delegationId: null
    });

    let persistedNodes: Array<{ approvedRoleKeys?: string[] }> = [];
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: string[] }) => {
        const sql = query?.strings?.join(" ") ?? "";
        if (sql.includes("AuditLog") || sql.includes("actorUserId")) {
          return [{ actorUserId: "u-staff" }];
        }
        return [];
      }),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        update: jest.fn().mockResolvedValue(version)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "proj-1",
          code: "HT-2026-001",
          voidedAt: null
        })
      },
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue(round),
        findMany: jest.fn().mockResolvedValue([round]),
        update: jest.fn(async ({ data }: { data: { frozenNodes: Array<{ approvedRoleKeys?: string[] }> } }) => {
          persistedNodes = data.frozenNodes;
          return { ...round, ...data };
        })
      },
      approvalActionLog: {
        create: jest.fn().mockResolvedValue({ id: "act-1" })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-fin", name: "财务主管" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };

    const service = new ContractV2SubmissionService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      audit as never,
      auth as never
    );

    const res = await service.reviewIfV2("cv-1", "u-fin", {
      decision: "return_to_previous",
      comment: "请项目经理补充说明",
      expectedApprovalInstanceId: "round-1",
      expectedNodeIndex: 1,
      expectedContractUpdatedAt: updatedAt.toISOString(),
      expectedApprovalUpdatedAt: updatedAt.toISOString()
    });

    expect(res).toMatchObject({ status: "in_approval" });
    expect(persistedNodes).toHaveLength(2);
    expect(persistedNodes[0]!.approvedRoleKeys).toEqual([]);
    expect(persistedNodes[1]!.approvedRoleKeys).toEqual([]);
  });

  function buildSerialEngineerFixture(options: {
    currentNodeIndex: number;
    frozenNodes: Array<Record<string, unknown>>;
    activeEngineers?: Array<{ projectId: string; userId: string; roleKey: string; userIsActive: boolean }>;
    actorName?: string;
  }) {
    const fingerprint = "a".repeat(64);
    const updatedAt = new Date("2026-12-30T08:00:00.000Z");
    const sigSha = "b".repeat(64);
    const version = {
      id: "cv-eng-1",
      contractId: "c-eng-1",
      numericProtocolVersion: 2,
      signingSubjectType: "our_company",
      status: "in_approval",
      documentContentRevision: 1,
      documentContentFingerprint: fingerprint,
      updatedAt
    };
    const round = {
      id: "round-eng-1",
      businessType: "contract_version",
      businessId: version.id,
      flowType: "contract.approve",
      status: "in_progress",
      applicantUserId: "u-staff",
      currentNodeIndex: options.currentNodeIndex,
      updatedAt,
      frozenNodes: options.frozenNodes.map((node, idx) =>
        idx === 0
          ? {
              ...node,
              originatorUserIds: ["u-staff"],
              submissionSnapshot: {
                submissionProtocolVersion: 2,
                contractVersionId: version.id,
                documentContentRevision: 1,
                documentContentFingerprint: fingerprint
              }
            }
          : {
              ...node,
              originatorUserIds: ["u-staff"]
            }
      )
    };
    const lockOrder: string[] = [];
    const createdLogs: Array<Record<string, unknown>> = [];
    let updatedRoundData: Record<string, unknown> | null = null;
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: string[] }) => {
        const sql = query?.strings?.join(" ") ?? "";
        if (sql.includes('FROM "ContractVersion"')) {
          lockOrder.push("ContractVersion");
          return [{ id: version.id }];
        }
        if (sql.includes('FROM "ApprovalInstance"')) {
          lockOrder.push("ApprovalInstance");
          return [{ id: round.id }];
        }
        if (sql.includes('FROM "Project"')) {
          lockOrder.push("Project");
          return [{ id: "proj-1" }];
        }
        if (sql.includes('FROM "ProjectMember"')) {
          lockOrder.push("ProjectAssignments");
          return options.activeEngineers ?? [];
        }
        if (sql.includes('FROM "User"')) {
          lockOrder.push("User");
          return [{ id: "u-pm", isActive: true, name: options.actorName ?? "项目经理甲" }];
        }
        if (sql.includes('FROM "HandwrittenSignatureVersion"')) {
          return [{ id: "sig-ver-1", fileId: "sig-file-1", contentSha256: sigSha }];
        }
        if (sql.includes('FROM "FileObject"')) {
          return [{ id: "sig-file-1", contentSha256: sigSha, storageStatus: "active" }];
        }
        return [];
      }),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        update: jest.fn().mockResolvedValue(version)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-eng-1",
          projectId: "proj-1",
          code: "HT-2026-099",
          voidedAt: null
        })
      },
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue(round),
        findMany: jest.fn().mockResolvedValue([round]),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          updatedRoundData = data;
          return { ...round, ...data };
        })
      },
      approvalActionLog: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const created = {
            id: `act-${createdLogs.length + 1}`,
            createdAt: (data.createdAt as Date | undefined) ?? new Date("2026-12-30T08:01:00.000Z"),
            ...data
          };
          createdLogs.push(created);
          return created;
        })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-pm", name: options.actorName ?? "项目经理甲" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const notifications = {
      queue: jest.fn().mockResolvedValue(undefined),
      queueCorrection: jest.fn().mockResolvedValue(undefined),
      afterCommit: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ContractV2SubmissionService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      audit as never,
      auth as never,
      notifications as never
    );
    return {
      service,
      version,
      round,
      updatedAt,
      lockOrder,
      createdLogs,
      notifications,
      getUpdatedRound: () => updatedRoundData
    };
  }

  it("auto-skips unconfigured project engineering_director on serial advance, logs node_skipped after approve, and notifies the next node", async () => {
    jest.mocked(contractParallelDutyIdentity).mockResolvedValue({
      approvedRoleKey: "project_manager",
      representedUserId: "u-pm",
      viaAssignment: false,
      delegationId: null
    });

    const fixture = buildSerialEngineerFixture({
      currentNodeIndex: 0,
      activeEngineers: [],
      frozenNodes: [
        {
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          roleScopesByRole: { project_manager: "project" },
          approvedRoleKeys: [],
          executionMode: "serial",
          protocolVersion: 1
        },
        {
          name: "项目技术总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          roleScopesByRole: { engineering_director: "project" },
          approvedRoleKeys: [],
          executionMode: "serial",
          protocolVersion: 1
        },
        {
          name: "合同部主管",
          mode: "any",
          roleKeys: ["contract_director"],
          roleScopesByRole: { contract_director: "global" },
          approvedRoleKeys: [],
          executionMode: "serial",
          protocolVersion: 1
        }
      ]
    });

    const res = await fixture.service.reviewIfV2("cv-eng-1", "u-pm", {
      decision: "approve",
      expectedApprovalInstanceId: "round-eng-1",
      expectedNodeIndex: 0,
      expectedContractUpdatedAt: fixture.updatedAt.toISOString(),
      expectedApprovalUpdatedAt: fixture.updatedAt.toISOString()
    });

    expect(res).toMatchObject({ status: "in_approval" });
    expect(fixture.lockOrder).toEqual([
      "ContractVersion",
      "ApprovalInstance",
      "Project",
      "ProjectAssignments",
      "User"
    ]);
    const updatedRound = fixture.getUpdatedRound() as {
      currentNodeIndex: number;
      status: string;
      frozenNodes: Array<Record<string, unknown>>;
    };
    expect(updatedRound.currentNodeIndex).toBe(2);
    expect(updatedRound.status).toBe("in_progress");
    expect(updatedRound.frozenNodes[0]).toMatchObject({ approvedRoleKeys: ["project_manager"] });
    expect(updatedRound.frozenNodes[1]).toMatchObject({
      skipped: true,
      skipReason: "project_engineering_director_unconfigured",
      approvedRoleKeys: []
    });
    expect(fixture.createdLogs).toHaveLength(2);
    expect(fixture.createdLogs[0]).toMatchObject({
      action: "approve",
      approvedRoleKey: "project_manager"
    });
    expect(fixture.createdLogs[1]).toMatchObject({
      action: "node_skipped",
      actorUserId: "u-pm",
      approvedRoleKey: null,
      comment: "该项目暂未配置启用中的项目技术总工，已自动跳过本环节",
      metadata: {
        nodeIndex: 1,
        nodeName: "项目技术总工",
        skippedRoleKey: "engineering_director",
        reason: "project_engineering_director_unconfigured",
        autoSkipped: true,
        approverName: "项目经理甲"
      }
    });
    expect(
      (fixture.createdLogs[1]!.createdAt as Date).getTime()
    ).toBeGreaterThan((fixture.createdLogs[0]!.createdAt as Date).getTime());
    expect(fixture.notifications.queue).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ status: "in_approval" }),
      expect.objectContaining({ currentNodeIndex: 2 }),
      "HT-2026-099"
    );
  });

  it("does NOT skip engineering_director when an active project engineering_director exists", async () => {
    jest.mocked(contractParallelDutyIdentity).mockResolvedValue({
      approvedRoleKey: "project_manager",
      representedUserId: "u-pm",
      viaAssignment: false,
      delegationId: null
    });

    const fixture = buildSerialEngineerFixture({
      currentNodeIndex: 0,
      activeEngineers: [
        { projectId: "proj-1", userId: "u-eng", roleKey: "engineering_director", userIsActive: true }
      ],
      frozenNodes: [
        {
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          roleScopesByRole: { project_manager: "project" },
          approvedRoleKeys: [],
          executionMode: "serial",
          protocolVersion: 1
        },
        {
          name: "项目技术总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          roleScopesByRole: { engineering_director: "project" },
          approvedRoleKeys: [],
          executionMode: "serial",
          protocolVersion: 1
        },
        {
          name: "合同部主管",
          mode: "any",
          roleKeys: ["contract_director"],
          roleScopesByRole: { contract_director: "global" },
          approvedRoleKeys: [],
          executionMode: "serial",
          protocolVersion: 1
        }
      ]
    });

    const res = await fixture.service.reviewIfV2("cv-eng-1", "u-pm", {
      decision: "approve",
      expectedApprovalInstanceId: "round-eng-1",
      expectedNodeIndex: 0,
      expectedContractUpdatedAt: fixture.updatedAt.toISOString(),
      expectedApprovalUpdatedAt: fixture.updatedAt.toISOString()
    });

    expect(res).toMatchObject({ status: "in_approval" });
    const updatedRound = fixture.getUpdatedRound() as {
      currentNodeIndex: number;
      frozenNodes: Array<Record<string, unknown>>;
    };
    expect(updatedRound.currentNodeIndex).toBe(1);
    expect(updatedRound.frozenNodes[1]?.skipped).toBeUndefined();
    expect(fixture.createdLogs).toHaveLength(1);
    expect(fixture.createdLogs[0]?.action).toBe("approve");
  });

  it("rewinds across a skipped engineering_director node on serial return_to_previous and clears skipped markers", async () => {
    jest.mocked(contractParallelDutyIdentity).mockResolvedValue({
      approvedRoleKey: "contract_director",
      representedUserId: "u-cd",
      viaAssignment: false,
      delegationId: null
    });

    const fixture = buildSerialEngineerFixture({
      currentNodeIndex: 2,
      frozenNodes: [
        {
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          roleScopesByRole: { project_manager: "project" },
          approvedRoleKeys: ["project_manager"],
          executionMode: "serial",
          protocolVersion: 1
        },
        {
          name: "项目技术总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          roleScopesByRole: { engineering_director: "project" },
          approvedRoleKeys: [],
          skipped: true,
          skipReason: "project_engineering_director_unconfigured",
          executionMode: "serial",
          protocolVersion: 1
        },
        {
          name: "合同部主管",
          mode: "any",
          roleKeys: ["contract_director"],
          roleScopesByRole: { contract_director: "global" },
          approvedRoleKeys: [],
          executionMode: "serial",
          protocolVersion: 1
        }
      ]
    });

    const res = await fixture.service.reviewIfV2("cv-eng-1", "u-cd", {
      decision: "return_to_previous",
      comment: "请项目经理补充技术参数",
      expectedApprovalInstanceId: "round-eng-1",
      expectedNodeIndex: 2,
      expectedContractUpdatedAt: fixture.updatedAt.toISOString(),
      expectedApprovalUpdatedAt: fixture.updatedAt.toISOString()
    });

    expect(res).toMatchObject({ status: "in_approval" });
    const updatedRound = fixture.getUpdatedRound() as {
      currentNodeIndex: number;
      status: string;
      frozenNodes: Array<Record<string, unknown>>;
    };
    expect(updatedRound.currentNodeIndex).toBe(0);
    expect(updatedRound.status).toBe("in_progress");
    expect(updatedRound.frozenNodes[0]?.approvedRoleKeys).toEqual([]);
    expect(updatedRound.frozenNodes[1]?.approvedRoleKeys).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(updatedRound.frozenNodes[1]!, "skipped")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(updatedRound.frozenNodes[1]!, "skipReason")).toBe(false);
    expect(updatedRound.frozenNodes[2]?.approvedRoleKeys).toEqual([]);
    expect(fixture.createdLogs[0]).toMatchObject({
      action: "return_to_previous",
      metadata: expect.objectContaining({
        nodeIndex: 2,
        targetNodeIndex: 0
      })
    });
  });

  it("blocks return_to_previous when every preceding node was skipped", async () => {
    const fixture = buildSerialEngineerFixture({
      currentNodeIndex: 1,
      frozenNodes: [
        {
          name: "项目技术总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          roleScopesByRole: { engineering_director: "project" },
          approvedRoleKeys: [],
          skipped: true,
          executionMode: "serial",
          protocolVersion: 1
        },
        {
          name: "合同部主管",
          mode: "any",
          roleKeys: ["contract_director"],
          roleScopesByRole: { contract_director: "global" },
          approvedRoleKeys: [],
          executionMode: "serial",
          protocolVersion: 1
        }
      ]
    });

    await expect(
      fixture.service.reviewIfV2("cv-eng-1", "u-cd", {
        decision: "return_to_previous",
        comment: "无前置可退节点",
        expectedApprovalInstanceId: "round-eng-1",
        expectedNodeIndex: 1,
        expectedContractUpdatedAt: fixture.updatedAt.toISOString(),
        expectedApprovalUpdatedAt: fixture.updatedAt.toISOString()
      })
    ).rejects.toThrow("前面没有可退回的已审节点，请选择退回经办人");
  });
});
