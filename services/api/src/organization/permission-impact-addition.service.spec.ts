import { PermissionImpactService } from "./permission-impact.service";

const EVALUATED_AT = new Date("2026-07-12T04:00:00.000Z");

interface Fixture {
  users: Array<{ id: string; isActive: boolean }>;
  positions: Array<{ id: string; key: string }>;
  userPositions: Array<{ id: string; userId: string; positionId: string; projectId: string | null }>;
  projectMembers: Array<{ id: string; userId: string; projectId: string; positionKey: string }>;
  projects: Array<{ id: string; isActive: boolean }>;
  instances: Array<{
    id: string;
    businessType: string;
    businessId: string;
    applicantUserId: string;
    currentNodeIndex: number;
    frozenNodes: unknown;
  }>;
  delegations: Array<{
    id: string;
    fromUserId: string;
    toUserId: string;
    startsAt: Date;
    endsAt: Date;
    enabled: boolean;
  }>;
  contractVersions: Array<{ id: string; contractId: string }>;
  contracts: Array<{ id: string; projectId: string }>;
  settlements: Array<{ id: string; projectId: string }>;
  payments: Array<{ id: string; projectId: string }>;
  expenses: Array<{ id: string; projectId: string }>;
  expenseClaims: Array<{ id: string; projectId: string }>;
  generalProcurements: Array<{ id: string; projectId: string }>;
}

function fixture(): Fixture {
  return {
    users: [
      { id: "target", isActive: true },
      { id: "applicant", isActive: true },
      { id: "finance", isActive: true },
      { id: "inactive", isActive: false }
    ],
    positions: [
      { id: "position-admin", key: "super_admin" },
      { id: "position-manager", key: "project_manager" },
      { id: "position-budget", key: "budget_director" },
      { id: "position-finance", key: "finance_director" },
      { id: "position-finance-staff", key: "finance_staff" },
      { id: "position-contract-staff", key: "contract_staff" },
      { id: "position-contract-director", key: "contract_director" },
      { id: "position-engineering-member", key: "engineering_department_member" },
      { id: "position-engineering-director", key: "engineering_department_director" },
      { id: "position-chief-engineer", key: "engineering_director" },
      { id: "position-chairman", key: "chairman" }
    ],
    userPositions: [],
    projectMembers: [],
    projects: [
      { id: "project-1", isActive: true },
      { id: "project-2", isActive: true }
    ],
    instances: [],
    delegations: [],
    contractVersions: [],
    contracts: [],
    settlements: [],
    payments: [],
    expenses: [],
    expenseClaims: [],
    generalProcurements: []
  };
}

function prisma(data: Fixture) {
  return {
    user: { findMany: jest.fn().mockResolvedValue(data.users) },
    position: { findMany: jest.fn().mockResolvedValue(data.positions) },
    userPosition: { findMany: jest.fn().mockResolvedValue(data.userPositions) },
    projectMember: { findMany: jest.fn().mockResolvedValue(data.projectMembers) },
    project: { findMany: jest.fn().mockResolvedValue(data.projects) },
    approvalInstance: { findMany: jest.fn().mockResolvedValue(data.instances) },
    approvalDelegation: { findMany: jest.fn().mockResolvedValue(data.delegations) },
    contractVersion: { findMany: jest.fn().mockResolvedValue(data.contractVersions) },
    contract: { findMany: jest.fn().mockResolvedValue(data.contracts) },
    settlement: { findMany: jest.fn().mockResolvedValue(data.settlements) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue(data.payments) },
    projectExpenseRequest: { findMany: jest.fn().mockResolvedValue(data.expenses) },
    expenseClaim: { findMany: jest.fn().mockResolvedValue(data.expenseClaims) },
    generalProcurement: { findMany: jest.fn().mockResolvedValue(data.generalProcurements) }
  };
}

function integrity(ready = true) {
  return {
    policy: {
      globalWriteSource: "UserPosition(projectId=null)",
      projectWriteSource: "ProjectMember",
      legacyProjectUserPositionReadCompatibility: true,
      projectSuperAdminAllowed: false
    },
    readiness: { canonicalRoleWritesReady: ready, legacyMigrationReady: ready },
    summary: {
      globalAssignments: 0,
      canonicalProjectAssignments: 0,
      legacyProjectAssignments: 0,
      duplicateGlobalGroups: 0,
      dualSourceOverlaps: 0,
      invalidRoleAssignments: 0,
      orphanAssignments: 0,
      blockingIssues: ready ? 0 : 1,
      warningIssues: 0
    },
    issues: ready
      ? []
      : [
          {
            code: "project_super_admin",
            severity: "blocking",
            source: "project_member",
            assignmentIds: ["bad"],
            message: "bad"
          }
        ]
  };
}

async function evaluate(
  data: Fixture,
  input: {
    operation: "add";
    userId: string;
    scope: "global" | "project";
    projectId?: string | null;
    roleKey:
      | "super_admin"
      | "project_manager"
      | "budget_director"
      | "contract_staff"
      | "contract_director"
      | "finance_director"
      | "finance_staff"
      | "engineering_department_member"
      | "engineering_department_director"
      | "engineering_director"
      | "chairman";
  },
  ready = true
) {
  const client = prisma(data);
  const organization = {
    evaluatePermissionIntegrity: jest.fn().mockResolvedValue(integrity(ready))
  };
  const service = new PermissionImpactService(client as never, organization as never);
  const result = await service.evaluateRoleAddition(client as never, input, EVALUATED_AT);
  return { result, client, organization };
}

function addSettlement(
  data: Fixture,
  input: {
    id: string;
    projectId?: string;
    applicantUserId?: string;
    currentNodeIndex?: number;
    frozenNodes: unknown;
  }
) {
  data.instances.push({
    id: input.id,
    businessType: "settlement",
    businessId: `settlement-${input.id}`,
    applicantUserId: input.applicantUserId ?? "applicant",
    currentNodeIndex: input.currentNodeIndex ?? 0,
    frozenNodes: input.frozenNodes
  });
  data.settlements.push({
    id: `settlement-${input.id}`,
    projectId: input.projectId ?? "project-1"
  });
}

function addContractVersion(
  data: Fixture,
  input: {
    id: string;
    projectId?: string;
    applicantUserId?: string;
    currentNodeIndex?: number;
    frozenNodes: unknown;
  }
) {
  data.instances.push({
    id: input.id,
    businessType: "contract_version",
    businessId: `version-${input.id}`,
    applicantUserId: input.applicantUserId ?? "applicant",
    currentNodeIndex: input.currentNodeIndex ?? 0,
    frozenNodes: input.frozenNodes
  });
  data.contractVersions.push({
    id: `version-${input.id}`,
    contractId: `contract-${input.id}`
  });
  data.contracts.push({
    id: `contract-${input.id}`,
    projectId: input.projectId ?? "project-1"
  });
}

describe("PermissionImpactService role addition", () => {
  it("允许已有公司财务岗位的人员按项目受任财务，不要求扩大公司权限", async () => {
    const data = fixture();
    data.userPositions.push({ id: "company-finance", userId: "target", positionId: "position-finance-staff", projectId: null });
    const { result } = await evaluate(data, {
      operation: "add", userId: "target", scope: "project", projectId: "project-2", roleKey: "finance_staff"
    });
    expect(result.preview).toMatchObject({ canApply: true, blockingIssues: [] });
    expect(result.targetCreate).toEqual({ source: "project_member", userId: "target", projectId: "project-2", roleKey: "finance_staff" });
  });

  it("允许合同员分别获得公司级与项目级岗位", async () => {
    const global = await evaluate(fixture(), {
      operation: "add",
      userId: "target",
      scope: "global",
      roleKey: "contract_staff"
    });
    expect(global.result.preview).toMatchObject({ canApply: true, blockingIssues: [] });
    expect(global.result.targetCreate).toEqual({
      source: "user_position",
      userId: "target",
      projectId: null,
      positionId: "position-contract-staff",
      roleKey: "contract_staff"
    });

    const project = await evaluate(fixture(), {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "contract_staff"
    });
    expect(project.result.preview).toMatchObject({ canApply: true, blockingIssues: [] });
    expect(project.result.targetCreate).toEqual({
      source: "project_member",
      userId: "target",
      projectId: "project-1",
      roleKey: "contract_staff"
    });
  });

  it("合成全局/项目规范事实并返回服务端 create target", async () => {
    const global = await evaluate(fixture(), {
      operation: "add",
      userId: "target",
      scope: "global",
      roleKey: "finance_director"
    });
    expect(global.result.preview).toMatchObject({ canApply: true, blockingIssues: [] });
    expect(global.result.targetCreate).toEqual({
      source: "user_position",
      userId: "target",
      projectId: null,
      roleKey: "finance_director",
      positionId: "position-finance"
    });

    const project = await evaluate(fixture(), {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });
    expect(project.result.preview.canApply).toBe(true);
    expect(project.result.targetCreate).toEqual({
      source: "project_member",
      userId: "target",
      projectId: "project-1",
      roleKey: "project_manager"
    });
  });

  it.each([
    {
      operation: "add" as const,
      userId: "target",
      scope: "global" as const,
      projectId: "project-1",
      roleKey: "finance_director" as const
    },
    {
      operation: "add" as const,
      userId: "target",
      scope: "project" as const,
      roleKey: "project_manager" as const
    }
  ])("拒绝范围与 projectId 不一致的新增坐标", async (input) => {
    await expect(evaluate(fixture(), input)).rejects.toMatchObject({ status: 400 });
  });

  it("允许在干净事实上新增全局 super_admin，但绝不把它合成业务审批 direct fact", async () => {
    const clean = await evaluate(fixture(), {
      operation: "add",
      userId: "target",
      scope: "global",
      roleKey: "super_admin"
    });
    expect(clean.result.preview).toMatchObject({ canApply: true, impacts: [] });
    expect(clean.result.targetCreate).toMatchObject({
      source: "user_position",
      roleKey: "super_admin",
      positionId: "position-admin"
    });

    for (const node of [
      { name: "bad-role", mode: "any", roleKeys: ["super_admin"] },
      {
        name: "bad-approved",
        mode: "all",
        roleKeys: ["project_manager", "super_admin"],
        approvedRoleKeys: ["super_admin"]
      },
      {
        name: "bad-assignment",
        mode: "any",
        roleKeys: ["project_manager"],
        assignments: [{ toUserId: "target", fromRoleKey: "super_admin" }]
      }
    ]) {
      const data = fixture();
      addSettlement(data, { id: `invalid-${node.name}`, frozenNodes: [node] });
      const result = await evaluate(data, {
        operation: "add",
        userId: "target",
        scope: "global",
        roleKey: "super_admin"
      });
      expect(result.result.preview.canApply).toBe(false);
      expect(result.result.preview.impacts[0]).toMatchObject({
        blocking: true,
        reasonCode: "invalid_approval_instance_data",
        targetAfter: { channel: null, roleKey: null }
      });
    }
  });

  it.each([
    ["target_user_missing", (data: Fixture) => { data.users = data.users.filter((row) => row.id !== "target"); }],
    ["target_user_inactive", (data: Fixture) => { data.users.find((row) => row.id === "target")!.isActive = false; }],
    ["target_position_missing", (data: Fixture) => { data.positions = data.positions.filter((row) => row.key !== "project_manager"); }],
    ["target_project_missing", (data: Fixture) => { data.projects = data.projects.filter((row) => row.id !== "project-1"); }],
    ["target_project_inactive", (data: Fixture) => { data.projects.find((row) => row.id === "project-1")!.isActive = false; }],
    ["target_assignment_exists", (data: Fixture) => { data.projectMembers.push({ id: "existing", userId: "target", projectId: "project-1", positionKey: "project_manager" }); }],
    ["legacy_shadow_assignment", (data: Fixture) => { data.userPositions.push({ id: "legacy", userId: "target", positionId: "position-manager", projectId: "project-1" }); }]
  ] as const)("%s 时 fail closed", async (code, mutate) => {
    const data = fixture();
    mutate(data);
    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });
    expect(result.preview.canApply).toBe(false);
    expect(result.preview.blockingIssues).toContainEqual(expect.objectContaining({ code }));
  });

  it("目标重复、project super_admin 或完整性 readiness 未通过时 fail closed", async () => {
    const duplicate = fixture();
    duplicate.projectMembers.push(
      { id: "one", userId: "target", projectId: "project-1", positionKey: "project_manager" },
      { id: "two", userId: "target", projectId: "project-1", positionKey: "project_manager" }
    );
    expect(
      (await evaluate(duplicate, { operation: "add", userId: "target", scope: "project", projectId: "project-1", roleKey: "project_manager" })).result.preview.blockingIssues
    ).toContainEqual(expect.objectContaining({ code: "target_assignment_ambiguous" }));
    expect(
      (await evaluate(fixture(), { operation: "add", userId: "target", scope: "project", projectId: "project-1", roleKey: "super_admin" })).result.preview.blockingIssues
    ).toContainEqual(expect.objectContaining({ code: "project_super_admin_forbidden" }));
    const notReady = await evaluate(
      fixture(),
      { operation: "add", userId: "target", scope: "global", roleKey: "finance_director" },
      false
    );
    expect(notReady.result.preview).toMatchObject({ canApply: false });
    expect(notReady.result.preview.blockingIssues).toContainEqual(
      expect.objectContaining({ code: "canonical_role_writes_not_ready" })
    );
  });

  it("普通工程技术部成员按项目受任，不要求先成为项目经理", async () => {
    const missingManager = await evaluate(fixture(), {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_department_member"
    });
    expect(missingManager.result.preview).toMatchObject({ canApply: true, blockingIssues: [] });

    const eligible = fixture();
    eligible.projectMembers.push({
      id: "target-manager",
      userId: "target",
      projectId: "project-1",
      positionKey: "project_manager"
    });
    const result = await evaluate(eligible, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_department_member"
    });
    expect(result.result.preview).toMatchObject({ canApply: true, blockingIssues: [] });
  });

  it("公司工程技术部主管不要求成员或项目经理经历，仍限全公司一名启用人员", async () => {
    const eligible = fixture();
    expect(
      (await evaluate(eligible, {
        operation: "add",
        userId: "target",
        scope: "global",
        roleKey: "engineering_department_director"
      })).result.preview
    ).toMatchObject({ canApply: true, blockingIssues: [] });

    eligible.userPositions.push({
      id: "existing-director",
      userId: "finance",
      positionId: "position-engineering-director",
      projectId: null
    });
    expect(
      (await evaluate(eligible, {
        operation: "add",
        userId: "target",
        scope: "global",
        roleKey: "engineering_department_director"
      })).result.preview.blockingIssues
    ).toContainEqual(expect.objectContaining({ code: "engineering_director_already_active" }));
  });

  it("全局岗位和项目岗位不能写入错误范围", async () => {
    expect(
      (await evaluate(fixture(), {
        operation: "add",
        userId: "target",
        scope: "project",
        projectId: "project-1",
        roleKey: "finance_director"
      })).result.preview.blockingIssues
    ).toContainEqual(expect.objectContaining({ code: "global_role_scope_required" }));
    expect(
      (await evaluate(fixture(), {
        operation: "add",
        userId: "target",
        scope: "global",
        roleKey: "project_manager"
      })).result.preview.blockingIssues
    ).toContainEqual(expect.objectContaining({ code: "project_role_scope_required" }));
  });

  it("扫描当前到末尾的未完成节点，后续节点 first-role 自审反转也阻断", async () => {
    const data = fixture();
    data.userPositions.push({
      id: "target-chairman",
      userId: "target",
      positionId: "position-chairman",
      projectId: null
    });
    addContractVersion(data, {
      id: "future-self-review",
      applicantUserId: "target",
      frozenNodes: [
        { name: "当前财务节点", mode: "any", roleKeys: ["finance_director"] },
        { name: "后续混合节点", mode: "any", roleKeys: ["budget_director", "chairman"] }
      ]
    });
    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "global",
      roleKey: "budget_director"
    });
    expect(result.preview.summary).toEqual({ affectedNodes: 1, blockingNodes: 1 });
    expect(result.preview.canApply).toBe(false);
    expect(result.preview.impacts[0]).toMatchObject({
      nodeIndex: 1,
      targetBefore: {
        channel: "direct",
        roleKey: "chairman",
        canReview: true,
        requiresSelfReviewConfirmation: true
      },
      targetAfter: {
        channel: "direct",
        roleKey: "budget_director",
        canReview: false,
        requiresSelfReviewConfirmation: false
      },
      blocking: true,
      reasonCode: "no_executable_current_approver"
    });
  });

  it("即使另有审批人，first-role 自审反转导致目标丧失审批能力仍阻断", async () => {
    const data = fixture();
    data.userPositions.push(
      {
        id: "target-chairman",
        userId: "target",
        positionId: "position-chairman",
        projectId: null
      },
      {
        id: "other-finance",
        userId: "finance",
        positionId: "position-finance",
        projectId: null
      }
    );
    addContractVersion(data, {
      id: "self-review-capability-regression",
      applicantUserId: "target",
      frozenNodes: [
        {
          name: "混合审批节点",
          mode: "any",
          roleKeys: ["budget_director", "chairman", "finance_director"]
        }
      ]
    });

    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "global",
      roleKey: "budget_director"
    });

    expect(result.preview).toMatchObject({
      canApply: false,
      summary: { affectedNodes: 1, blockingNodes: 1 }
    });
    expect(result.preview.impacts[0]).toMatchObject({
      targetBefore: { roleKey: "chairman", canReview: true },
      targetAfter: { roleKey: "budget_director", canReview: false },
      blocking: true,
      reasonCode: "role_addition_revokes_target_review_capability"
    });
  });

  it("合同审批冻结节点包含非 contract.approve 岗位时失败关闭", async () => {
    const data = fixture();
    data.userPositions.push(
      {
        id: "target-chairman",
        userId: "target",
        positionId: "position-chairman",
        projectId: null
      },
      {
        id: "other-budget",
        userId: "finance",
        positionId: "position-budget",
        projectId: null
      }
    );
    data.instances.push({
      id: "dirty-contract-node",
      businessType: "contract_version",
      businessId: "contract-version-1",
      applicantUserId: "target",
      currentNodeIndex: 0,
      frozenNodes: [
        {
          name: "脏合同审批节点",
          mode: "any",
          roleKeys: ["budget_director", "finance_staff"]
        }
      ]
    });
    data.contractVersions.push({ id: "contract-version-1", contractId: "contract-1" });
    data.contracts.push({ id: "contract-1", projectId: "project-1" });

    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "global",
      roleKey: "budget_director"
    });

    expect(result.preview).toMatchObject({
      canApply: false,
      summary: { affectedNodes: 1, blockingNodes: 1 }
    });
    expect(result.preview.impacts[0]).toMatchObject({
      blocking: true,
      reasonCode: "invalid_approval_instance_data"
    });
  });

  it.each([
    {
      name: "approvedRoleKeys",
      node: {
        name: "脏已审批岗位",
        mode: "any",
        roleKeys: ["chairman"],
        approvedRoleKeys: ["budget_director"]
      }
    },
    {
      name: "assignment.fromRoleKey",
      node: {
        name: "脏转办岗位",
        mode: "any",
        roleKeys: ["chairman"],
        assignments: [{ toUserId: "finance", fromRoleKey: "budget_director" }]
      }
    }
  ])("合同审批冻结 $name 超出动作白名单时失败关闭", async ({ node }) => {
    const data = fixture();
    data.instances.push({
      id: "dirty-contract-detail",
      businessType: "contract_version",
      businessId: "contract-version-detail",
      applicantUserId: "applicant",
      currentNodeIndex: 0,
      frozenNodes: [node]
    });
    data.contractVersions.push({
      id: "contract-version-detail",
      contractId: "contract-detail"
    });
    data.contracts.push({ id: "contract-detail", projectId: "project-1" });

    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "global",
      roleKey: "chairman"
    });

    expect(result.preview).toMatchObject({ canApply: false });
    expect(result.preview.impacts[0]).toMatchObject({
      blocking: true,
      reasonCode: "invalid_approval_instance_data"
    });
  });

  it("无动作岗位且仅有冻结 assignment 的接收人不能兜底执行节点", async () => {
    const data = fixture();
    addSettlement(data, {
      id: "assignment-without-guard-role",
      applicantUserId: "target",
      frozenNodes: [
        {
          name: "无入口授权的转办",
          mode: "any",
          roleKeys: ["project_manager", "finance_director"],
          assignments: [{ toUserId: "finance", fromRoleKey: "finance_director" }]
        }
      ]
    });

    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });

    expect(result.preview).toMatchObject({
      canApply: false,
      summary: { affectedNodes: 1, blockingNodes: 1 }
    });
    expect(result.preview.impacts[0]).toMatchObject({
      blocking: true,
      reasonCode: "no_executable_current_approver"
    });
    expect(result.preview.impacts[0].roleCoverage).toContainEqual(
      expect.objectContaining({
        roleKey: "finance_director",
        assignmentApproverUserIds: [],
        executable: false
      })
    );
  });

  it("目标本人仅有冻结 assignment 且无 Guard 入口资格时 before 不可审批", async () => {
    const data = fixture();
    addSettlement(data, {
      id: "target-assignment-without-guard-role",
      frozenNodes: [
        {
          name: "目标无入口授权的转办",
          mode: "any",
          roleKeys: ["project_manager", "finance_director"],
          assignments: [{ toUserId: "target", fromRoleKey: "finance_director" }]
        }
      ]
    });

    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });

    expect(result.preview.impacts[0]).toMatchObject({
      targetBefore: { channel: null, roleKey: null, canReview: false },
      targetAfter: { channel: "direct", roleKey: "project_manager", canReview: true }
    });
  });

  it("新增节点外动作岗位会解锁目标已有 assignment 并纳入影响", async () => {
    const data = fixture();
    addSettlement(data, {
      id: "assignment-unlocked-by-action-role",
      frozenNodes: [
        {
          name: "财务审批",
          mode: "any",
          roleKeys: ["finance_director"],
          assignments: [{ toUserId: "target", fromRoleKey: "finance_director" }]
        }
      ]
    });

    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });

    expect(result.preview).toMatchObject({
      canApply: true,
      summary: { affectedNodes: 1, blockingNodes: 0 }
    });
    expect(result.preview.impacts[0]).toMatchObject({
      approvalInstanceId: "assignment-unlocked-by-action-role",
      targetBefore: { channel: null, roleKey: null, canReview: false },
      targetAfter: { channel: "assignment", roleKey: "finance_director", canReview: true },
      blocking: false,
      reasonCode: null
    });

    const changedAssignment = structuredClone(data);
    (
      (changedAssignment.instances[0].frozenNodes as Array<Record<string, unknown>>)[0]
        .assignments as Array<Record<string, unknown>>
    ).push({ toUserId: "finance", fromRoleKey: "finance_director" });
    const changed = await evaluate(changedAssignment, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });
    expect(changed.result.preview.snapshotHash).not.toBe(result.preview.snapshotHash);
  });

  it("新增 direct 优先于冻结 assignment 和有效 delegation", async () => {
    const data = fixture();
    data.userPositions.push({ id: "finance-role", userId: "finance", positionId: "position-finance", projectId: null });
    data.delegations.push({
      id: "delegation",
      fromUserId: "finance",
      toUserId: "target",
      startsAt: new Date("2026-07-12T00:00:00.000Z"),
      endsAt: new Date("2026-07-13T00:00:00.000Z"),
      enabled: true
    });
    addSettlement(data, {
      id: "assignment",
      frozenNodes: [
        {
          name: "assignment",
          mode: "any",
          roleKeys: ["project_manager", "finance_director"],
          assignments: [{ toUserId: "target", fromRoleKey: "finance_director" }]
        },
        {
          name: "delegation",
          mode: "any",
          roleKeys: ["project_manager", "finance_director"]
        }
      ]
    });
    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });
    expect(result.preview.canApply).toBe(true);
    expect(result.preview.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeIndex: 0,
          targetBefore: expect.objectContaining({ channel: "assignment", roleKey: "finance_director" }),
          targetAfter: expect.objectContaining({ channel: "direct", roleKey: "project_manager" })
        }),
        expect.objectContaining({
          nodeIndex: 1,
          targetBefore: expect.objectContaining({ channel: "delegation", roleKey: "finance_director" }),
          targetAfter: expect.objectContaining({ channel: "direct", roleKey: "project_manager" })
        })
      ])
    );
  });

  it("停用委托人不会让受托人在岗位新增前获得节点权限", async () => {
    const data = fixture();
    data.userPositions.push({
      id: "inactive-finance-role",
      userId: "inactive",
      positionId: "position-finance",
      projectId: null
    });
    data.delegations.push({
      id: "inactive-from-delegation",
      fromUserId: "inactive",
      toUserId: "target",
      startsAt: new Date("2026-07-12T00:00:00.000Z"),
      endsAt: new Date("2026-07-13T00:00:00.000Z"),
      enabled: true
    });
    addSettlement(data, {
      id: "inactive-from-delegation",
      frozenNodes: [
        {
          name: "停用委托人节点",
          mode: "any",
          roleKeys: ["project_manager", "finance_director"]
        }
      ]
    });

    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });

    expect(result.preview.impacts[0]).toMatchObject({
      targetBefore: { channel: null, roleKey: null, canReview: false },
      targetAfter: { channel: "direct", roleKey: "project_manager", canReview: true }
    });
  });

  it("停用受托人不进入岗位新增的节点解析", async () => {
    const data = fixture();
    data.users.find((user) => user.id === "target")!.isActive = false;
    data.userPositions.push({
      id: "finance-role",
      userId: "finance",
      positionId: "position-finance",
      projectId: null
    });
    data.delegations.push({
      id: "inactive-to-delegation",
      fromUserId: "finance",
      toUserId: "target",
      startsAt: new Date("2026-07-12T00:00:00.000Z"),
      endsAt: new Date("2026-07-13T00:00:00.000Z"),
      enabled: true
    });
    addSettlement(data, {
      id: "inactive-to-delegation",
      frozenNodes: [
        {
          name: "停用受托人节点",
          mode: "any",
          roleKeys: ["project_manager", "finance_director"]
        }
      ]
    });

    const { result } = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });

    expect(result.targetCreate).toBeNull();
    expect(result.preview.blockingIssues).toContainEqual(
      expect.objectContaining({ code: "target_user_inactive" })
    );
    expect(result.preview.impacts).toEqual([]);
  });

  it("多岗位 all、非法业务映射和 super_admin 冻结节点统一 fail closed", async () => {
    const all = fixture();
    addSettlement(all, {
      id: "all",
      frozenNodes: [{ name: "all", mode: "all", roleKeys: ["project_manager", "finance_director"] }]
    });
    const allResult = await evaluate(all, { operation: "add", userId: "target", scope: "project", projectId: "project-1", roleKey: "project_manager" });
    expect(allResult.result.preview).toMatchObject({ canApply: false });
    expect(allResult.result.preview.impacts[0]).toMatchObject({ reasonCode: "approval_execution_semantics_not_safe" });

    const missingBusiness = fixture();
    missingBusiness.instances.push({
      id: "missing",
      businessType: "settlement",
      businessId: "missing",
      applicantUserId: "applicant",
      currentNodeIndex: 0,
      frozenNodes: [{ name: "missing", mode: "any", roleKeys: ["project_manager"] }]
    });
    expect((await evaluate(missingBusiness, { operation: "add", userId: "target", scope: "global", roleKey: "project_manager" })).result.preview.canApply).toBe(false);

    const invalidAdminNode = fixture();
    addSettlement(invalidAdminNode, {
      id: "admin-node",
      frozenNodes: [{ name: "bad", mode: "any", roleKeys: ["super_admin"] }]
    });
    const adminResult = await evaluate(invalidAdminNode, { operation: "add", userId: "target", scope: "global", roleKey: "super_admin" });
    expect(adminResult.result.preview.canApply).toBe(false);
    expect(adminResult.result.preview.impacts[0]).toMatchObject({ reasonCode: "invalid_approval_instance_data" });
  });

  it("全局新增跨所有项目，项目新增只扫目标项目，且先并集再按冻结顺序选岗", async () => {
    const data = fixture();
    data.userPositions.push({ id: "chairman", userId: "target", positionId: "position-chairman", projectId: null });
    data.projectMembers.push({ id: "budget-p1", userId: "target", projectId: "project-1", positionKey: "budget_director" });
    addContractVersion(data, { id: "p1", projectId: "project-1", frozenNodes: [{ name: "p1", mode: "any", roleKeys: ["budget_director", "chairman", "finance_director", "project_manager"] }] });
    addContractVersion(data, { id: "p2", projectId: "project-2", frozenNodes: [{ name: "p2", mode: "any", roleKeys: ["chairman", "finance_director"] }] });

    const global = await evaluate(data, { operation: "add", userId: "target", scope: "global", roleKey: "finance_director" });
    expect(global.result.preview.impacts.map((row) => row.approvalInstanceId)).toEqual(["p1", "p2"]);
    expect(global.result.preview.impacts.find((row) => row.approvalInstanceId === "p1")?.targetBefore).toMatchObject({ roleKey: "budget_director" });

    const project = await evaluate(data, { operation: "add", userId: "target", scope: "project", projectId: "project-1", roleKey: "project_manager" });
    expect(project.result.preview.impacts.map((row) => row.approvalInstanceId)).toEqual(["p1"]);
  });

  it("查询返回顺序和 evaluatedAt 不改变 hash，后续冻结节点事实改变会改变 hash", async () => {
    const data = fixture();
    addSettlement(data, {
      id: "hash",
      frozenNodes: [
        { name: "current", mode: "any", roleKeys: ["finance_director"] },
        { name: "future", mode: "any", roleKeys: ["project_manager", "finance_director"] }
      ]
    });
    addSettlement(data, {
      id: "another-hash",
      frozenNodes: [
        { name: "another-current", mode: "any", roleKeys: ["project_manager", "finance_director"] }
      ]
    });
    const input = { operation: "add" as const, userId: "target", scope: "project" as const, projectId: "project-1", roleKey: "project_manager" as const };
    const first = await evaluate(data, input);
    const reversed = structuredClone(data);
    reversed.users.reverse();
    reversed.positions.reverse();
    reversed.projects.reverse();
    reversed.instances.reverse();
    reversed.settlements.reverse();
    const second = await evaluate(reversed, input);
    expect(second.result.preview.snapshotHash).toBe(first.result.preview.snapshotHash);

    const changed = structuredClone(data);
    (changed.instances[0].frozenNodes as Array<Record<string, unknown>>)[1].roleKeys = ["finance_director", "project_manager"];
    const third = await evaluate(changed, input);
    expect(third.result.preview.snapshotHash).not.toBe(first.result.preview.snapshotHash);
  });

  it("费用报销并联审批存在乱序已批准节点时跳过已完结职责，不误报实例数据不完整，且全完结畸形实例仍 fail closed", async () => {
    const data = fixture();
    data.expenseClaims.push({ id: "claim-1", projectId: "project-1" });
    data.instances.push({
      id: "expense-parallel-1",
      businessType: "expense_claim",
      businessId: "claim-1",
      applicantUserId: "applicant",
      currentNodeIndex: 1,
      frozenNodes: [
        {
          name: "综合部主管",
          mode: "any",
          roleKeys: ["comprehensive_director"],
          approvedRoleKeys: ["comprehensive_director"],
          executionMode: "parallel",
          protocolVersion: 1,
          candidatePolicy: "current_role_scope",
          candidateUserIds: ["comp-1"],
          roleScopesByRole: { comprehensive_director: "global" },
          candidateUserIdsByRole: { comprehensive_director: ["comp-1"] }
        },
        {
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          executionMode: "parallel",
          protocolVersion: 1,
          candidatePolicy: "current_role_scope",
          candidateUserIds: ["pm-1"],
          roleScopesByRole: { project_manager: "project" },
          candidateUserIdsByRole: { project_manager: ["pm-1"] }
        },
        {
          name: "财务主管",
          mode: "any",
          roleKeys: ["finance_director"],
          approvedRoleKeys: ["finance_director"],
          executionMode: "parallel",
          protocolVersion: 1,
          candidatePolicy: "current_role_scope",
          candidateUserIds: ["finance"],
          roleScopesByRole: { finance_director: "global" },
          candidateUserIdsByRole: { finance_director: ["finance"] }
        },
        {
          name: "董事长/总经理",
          mode: "any",
          roleKeys: ["chairman", "general_manager"],
          executionMode: "parallel",
          protocolVersion: 1,
          candidatePolicy: "current_role_scope",
          candidateUserIds: ["chair-1"],
          roleScopesByRole: { chairman: "global", general_manager: "global" },
          candidateUserIdsByRole: { chairman: ["chair-1"], general_manager: [] }
        }
      ]
    });

    const addAdmin = await evaluate(data, {
      operation: "add",
      userId: "target",
      scope: "global",
      roleKey: "super_admin"
    });
    expect(addAdmin.result.preview.canApply).toBe(true);
    expect(addAdmin.result.preview.impacts).toEqual([]);

    const corrupted = structuredClone(data);
    (corrupted.instances[0].frozenNodes as Array<Record<string, unknown>>)[1].approvedRoleKeys = ["project_manager"];
    (corrupted.instances[0].frozenNodes as Array<Record<string, unknown>>)[3].approvedRoleKeys = ["chairman"];
    const corruptedResult = await evaluate(corrupted, {
      operation: "add",
      userId: "target",
      scope: "global",
      roleKey: "super_admin"
    });
    expect(corruptedResult.result.preview.canApply).toBe(false);
    expect(corruptedResult.result.preview.impacts[0]).toMatchObject({
      approvalInstanceId: "expense-parallel-1",
      reasonCode: "invalid_approval_instance_data",
      blocking: true
    });
  });

  it("费用报销并联审批按 current_role_scope 动态判定项目经理，补配项目经理放行且旧冻结快照仍 fail closed", async () => {
    const buildDynamicExpense = (applicantUserId: string) => {
      const data = fixture();
      data.expenseClaims.push({ id: "claim-empty-pm", projectId: "project-1" });
      data.instances.push({
        id: "expense-parallel-empty-pm",
        businessType: "expense_claim",
        businessId: "claim-empty-pm",
        applicantUserId,
        currentNodeIndex: 0,
        frozenNodes: [
          {
            name: "综合部主管",
            mode: "any",
            roleKeys: ["comprehensive_director"],
            executionMode: "parallel",
            protocolVersion: 1,
            candidatePolicy: "current_role_scope",
            candidateUserIds: ["comp-1"],
            roleScopesByRole: { comprehensive_director: "global" },
            candidateUserIdsByRole: { comprehensive_director: ["comp-1"] }
          },
          {
            name: "项目经理",
            mode: "any",
            roleKeys: ["project_manager"],
            executionMode: "parallel",
            protocolVersion: 1,
            candidatePolicy: "current_role_scope",
            candidateUserIds: [],
            roleScopesByRole: { project_manager: "project" },
            candidateUserIdsByRole: { project_manager: [] }
          },
          {
            name: "财务主管",
            mode: "any",
            roleKeys: ["finance_director"],
            executionMode: "parallel",
            protocolVersion: 1,
            candidatePolicy: "current_role_scope",
            candidateUserIds: ["finance"],
            roleScopesByRole: { finance_director: "global" },
            candidateUserIdsByRole: { finance_director: ["finance"] }
          }
        ]
      });
      return data;
    };

    const added = await evaluate(buildDynamicExpense("applicant"), {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });
    expect(added.result.preview.canApply).toBe(true);
    expect(added.result.preview.summary).toEqual({ affectedNodes: 1, blockingNodes: 0 });
    expect(added.result.preview.impacts[0]).toMatchObject({
      approvalInstanceId: "expense-parallel-empty-pm",
      businessType: "expense_claim",
      nodeName: "项目经理",
      blocking: false,
      reasonCode: null,
      targetBefore: {
        channel: null,
        roleKey: null,
        canReview: false,
        requiresSelfReviewConfirmation: false
      },
      targetAfter: {
        channel: "direct",
        roleKey: "project_manager",
        canReview: true,
        requiresSelfReviewConfirmation: false
      }
    });

    const selfApplicant = await evaluate(buildDynamicExpense("target"), {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });
    expect(selfApplicant.result.preview.canApply).toBe(true);
    expect(selfApplicant.result.preview.impacts[0]).toMatchObject({
      blocking: false,
      reasonCode: null,
      targetAfter: {
        channel: "direct",
        roleKey: "project_manager",
        canReview: true,
        requiresSelfReviewConfirmation: true
      }
    });

    const legacyFrozen = buildDynamicExpense("applicant");
    delete (legacyFrozen.instances[0].frozenNodes as Array<Record<string, unknown>>)[1].candidatePolicy;
    const legacyBlocked = await evaluate(legacyFrozen, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "project_manager"
    });
    expect(legacyBlocked.result.preview.canApply).toBe(false);
    expect(legacyBlocked.result.preview.impacts[0]).toMatchObject({
      blocking: true,
      reasonCode: "no_executable_current_approver",
      targetAfter: {
        channel: null,
        roleKey: null,
        canReview: false
      }
    });
  });

  it("新版 V2 串行合同卡在空岗项目技术总工时，给该项目补配 engineering_director 不再死锁且准确算出前后可办状态", async () => {
    const buildV2SerialContract = (applicantUserId: string) => {
      const data = fixture();
      addContractVersion(data, {
        id: "contract-v2-empty-chief-engineer",
        applicantUserId,
        currentNodeIndex: 1,
        frozenNodes: [
          {
            protocolVersion: 1,
            executionMode: "serial",
            name: "项目经理",
            mode: "any",
            roleKeys: ["project_manager"],
            approvedRoleKeys: ["project_manager"],
            candidateUserIds: ["pm-1"],
            candidateUserIdsByRole: { project_manager: ["pm-1"] },
            roleScopesByRole: { project_manager: "project" }
          },
          {
            protocolVersion: 1,
            executionMode: "serial",
            name: "项目技术总工",
            mode: "any",
            roleKeys: ["engineering_director"],
            approvedRoleKeys: [],
            candidateUserIds: [],
            candidateUserIdsByRole: { engineering_director: [] },
            roleScopesByRole: { engineering_director: "project" }
          },
          {
            protocolVersion: 1,
            executionMode: "serial",
            name: "合同部主管",
            mode: "any",
            roleKeys: ["contract_director"],
            approvedRoleKeys: [],
            candidateUserIds: ["cd-1"],
            candidateUserIdsByRole: { contract_director: ["cd-1"] },
            roleScopesByRole: { contract_director: "global" }
          }
        ]
      });
      return data;
    };

    const unblocked = await evaluate(buildV2SerialContract("applicant"), {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_director"
    });
    expect(unblocked.result.preview).toMatchObject({
      canApply: true,
      blockingIssues: [],
      summary: { affectedNodes: 1, blockingNodes: 0 }
    });
    expect(unblocked.result.preview.impacts[0]).toMatchObject({
      approvalInstanceId: "contract-v2-empty-chief-engineer",
      businessType: "contract_version",
      nodeIndex: 1,
      nodeName: "项目技术总工",
      blocking: false,
      reasonCode: null,
      targetBefore: {
        channel: null,
        roleKey: null,
        canReview: false,
        requiresSelfReviewConfirmation: false
      },
      targetAfter: {
        channel: "direct",
        roleKey: "engineering_director",
        canReview: true,
        requiresSelfReviewConfirmation: false
      }
    });
    expect(unblocked.result.preview.impacts[0].roleCoverage).toEqual([
      expect.objectContaining({
        roleKey: "engineering_director",
        targetStillDirectAfter: true,
        directApproverUserIdsAfter: ["target"],
        requiresSelfReviewConfirmation: false,
        executable: true
      })
    ]);

    // V2 合同本人发起补配项目技术总工：允许自审并标记 requiresSelfReviewConfirmation
    const selfApplicant = await evaluate(buildV2SerialContract("target"), {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_director"
    });
    expect(selfApplicant.result.preview).toMatchObject({
      canApply: true,
      summary: { affectedNodes: 1, blockingNodes: 0 }
    });
    expect(selfApplicant.result.preview.impacts[0]).toMatchObject({
      blocking: false,
      reasonCode: null,
      targetBefore: { channel: null, roleKey: null, canReview: false, requiresSelfReviewConfirmation: false },
      targetAfter: {
        channel: "direct",
        roleKey: "engineering_director",
        canReview: true,
        requiresSelfReviewConfirmation: true
      }
    });
    expect(selfApplicant.result.preview.impacts[0].roleCoverage[0]).toMatchObject({
      directApproverUserIdsAfter: ["target"],
      requiresSelfReviewConfirmation: true,
      executable: true
    });

    // 若目标人已持有全局 super_admin，则即使在项目上新增 engineering_director 也不得获得 V2 合同审批资格
    const superAdminTarget = buildV2SerialContract("applicant");
    superAdminTarget.userPositions.push({
      id: "target-super-admin",
      userId: "target",
      positionId: "position-admin",
      projectId: null
    });
    const superAdminBlocked = await evaluate(superAdminTarget, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_director"
    });
    expect(superAdminBlocked.result.preview.canApply).toBe(false);
    expect(superAdminBlocked.result.preview.impacts[0]).toMatchObject({
      blocking: true,
      reasonCode: "no_executable_current_approver",
      targetAfter: { channel: null, roleKey: null, canReview: false }
    });

    // 缺失 roleScopesByRole 时 fail closed
    const missingScope = buildV2SerialContract("applicant");
    delete (missingScope.instances[0].frozenNodes as Array<Record<string, unknown>>)[1].roleScopesByRole;
    const missingScopeBlocked = await evaluate(missingScope, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_director"
    });
    expect(missingScopeBlocked.result.preview.canApply).toBe(false);
    expect(missingScopeBlocked.result.preview.impacts[0]).toMatchObject({
      blocking: true,
      reasonCode: "no_executable_current_approver",
      targetAfter: { channel: null, roleKey: null, canReview: false }
    });
  });

  it("新版 V2 并联合同跳过已审节点与 skipped=true 节点，老 V1 与 cutover 合同仍严守冻结候选人不放宽", async () => {
    const parallelV2 = fixture();
    addContractVersion(parallelV2, {
      id: "contract-v2-parallel",
      currentNodeIndex: 0,
      frozenNodes: [
        {
          protocolVersion: 1,
          executionMode: "parallel",
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          approvedRoleKeys: ["project_manager"],
          candidateUserIds: ["pm-1"],
          candidateUserIdsByRole: { project_manager: ["pm-1"] },
          roleScopesByRole: { project_manager: "project" }
        },
        {
          protocolVersion: 1,
          executionMode: "parallel",
          name: "项目技术总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          approvedRoleKeys: [],
          candidateUserIds: [],
          candidateUserIdsByRole: { engineering_director: [] },
          roleScopesByRole: { engineering_director: "project" }
        },
        {
          protocolVersion: 1,
          executionMode: "parallel",
          name: "合同部主管",
          mode: "any",
          roleKeys: ["contract_director"],
          approvedRoleKeys: ["contract_director"],
          candidateUserIds: ["cd-1"],
          candidateUserIdsByRole: { contract_director: ["cd-1"] },
          roleScopesByRole: { contract_director: "global" }
        }
      ]
    });
    const parallelResult = await evaluate(parallelV2, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_director"
    });
    expect(parallelResult.result.preview).toMatchObject({
      canApply: true,
      summary: { affectedNodes: 1, blockingNodes: 0 }
    });
    expect(parallelResult.result.preview.impacts[0]).toMatchObject({
      nodeIndex: 1,
      blocking: false,
      targetBefore: { canReview: false },
      targetAfter: { channel: "direct", roleKey: "engineering_director", canReview: true }
    });

    // skipped: true 的空岗节点不再作为待办阻断节点
    const skippedV2 = fixture();
    addContractVersion(skippedV2, {
      id: "contract-v2-skipped-engineer",
      currentNodeIndex: 0,
      frozenNodes: [
        {
          protocolVersion: 1,
          executionMode: "serial",
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          approvedRoleKeys: [],
          candidateUserIds: ["pm-1"],
          candidateUserIdsByRole: { project_manager: ["pm-1"] },
          roleScopesByRole: { project_manager: "project" }
        },
        {
          protocolVersion: 1,
          executionMode: "serial",
          name: "项目技术总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          approvedRoleKeys: [],
          skipped: true,
          candidateUserIds: [],
          candidateUserIdsByRole: { engineering_director: [] },
          roleScopesByRole: { engineering_director: "project" }
        },
        {
          protocolVersion: 1,
          executionMode: "serial",
          name: "合同部主管",
          mode: "any",
          roleKeys: ["contract_director"],
          approvedRoleKeys: [],
          candidateUserIds: ["cd-1"],
          candidateUserIdsByRole: { contract_director: ["cd-1"] },
          roleScopesByRole: { contract_director: "global" }
        }
      ]
    });
    const skippedResult = await evaluate(skippedV2, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_director"
    });
    expect(skippedResult.result.preview).toMatchObject({
      canApply: true,
      summary: { affectedNodes: 0, blockingNodes: 0 },
      impacts: []
    });

    // 老 V1 未版本化合同：空 candidateUserIds 仍严格 fail closed，不放宽
    const legacyV1 = fixture();
    addContractVersion(legacyV1, {
      id: "contract-v1-frozen-empty",
      currentNodeIndex: 0,
      frozenNodes: [
        {
          name: "所属项目总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          candidateUserIds: [],
          candidateUserIdsByRole: { engineering_director: [] },
          roleScopesByRole: { engineering_director: "project" }
        }
      ]
    });
    const legacyV1Result = await evaluate(legacyV1, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_director"
    });
    expect(legacyV1Result.result.preview.canApply).toBe(false);
    expect(legacyV1Result.result.preview.impacts[0]).toMatchObject({
      blocking: true,
      reasonCode: "no_executable_current_approver",
      targetAfter: { channel: null, roleKey: null, canReview: false }
    });

    // 老 V1 切换并联（isLegacyContractParallelRound）：仍严格按冻结候选人认人
    const legacyCutover = fixture();
    addContractVersion(legacyCutover, {
      id: "contract-v1-cutover",
      currentNodeIndex: 0,
      frozenNodes: [
        {
          protocolVersion: 1,
          executionMode: "parallel",
          legacyContractCutover: true,
          name: "所属项目总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          approvedRoleKeys: [],
          candidateUserIds: ["other-frozen-engineer"],
          candidateUserIdsByRole: { engineering_director: ["other-frozen-engineer"] },
          roleScopesByRole: { engineering_director: "project" }
        },
        {
          protocolVersion: 1,
          executionMode: "parallel",
          legacyContractCutover: true,
          name: "董事长/总经理",
          mode: "any",
          roleKeys: ["chairman", "general_manager"],
          approvedRoleKeys: [],
          candidateUserIds: ["chair-1"],
          candidateUserIdsByRole: { chairman: ["chair-1"], general_manager: [] },
          roleScopesByRole: { chairman: "global", general_manager: "global" }
        }
      ]
    });
    const legacyCutoverResult = await evaluate(legacyCutover, {
      operation: "add",
      userId: "target",
      scope: "project",
      projectId: "project-1",
      roleKey: "engineering_director"
    });
    expect(legacyCutoverResult.result.preview.canApply).toBe(false);
    expect(legacyCutoverResult.result.preview.impacts[0]).toMatchObject({
      blocking: true,
      reasonCode: "no_executable_current_approver",
      targetAfter: { channel: null, roleKey: null, canReview: false }
    });
  });

  it("明确拦截已停用退役岗位 engineering_tech 的新增预览", async () => {
    const client = prisma(fixture());
    const organization = {
      evaluatePermissionIntegrity: jest.fn().mockResolvedValue(integrity(true))
    };
    const service = new PermissionImpactService(client as never, organization as never);
    await expect(
      service.previewRoleAddition(
        {
          operation: "add",
          userId: "target",
          scope: "project",
          projectId: "project-1",
          roleKey: "engineering_tech" as never
        },
        EVALUATED_AT
      )
    ).rejects.toThrow("该岗位已停用移除，不能新增配置");
  });
});
