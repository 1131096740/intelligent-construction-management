jest.mock("../contract-ledger/contract-bank-event",()=>({requireContractBankEvent:jest.fn().mockResolvedValue({id:"verified-bank"}),claimContractBankEvent:jest.fn()}));
import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";
import type { RecordProjectProxyPaymentDto } from "./dto/record-project-proxy-payment.dto";
import type { RecordProjectUpstreamSettlementDto } from "./dto/record-project-upstream-settlement.dto";
import { createHash } from "node:crypto";
import { projectMoneyToApi, ProjectService } from "./project.service";

function addApprovalSignatureQueries<T extends Record<string, unknown>>(
  tx: T
): T & { $queryRaw: jest.Mock } {
  const client = tx as T & {
    projectFinancingQuota?: {
      findFirst?: jest.Mock;
      updateMany?: jest.Mock;
    };
    approvalInstance?: {
      findFirst?: jest.Mock;
      updateMany?: jest.Mock;
    };
    approvalActionLog?: {
      findUnique?: jest.Mock;
    };
  };
  if (client.projectFinancingQuota) {
    client.projectFinancingQuota.updateMany ??=
      jest.fn().mockResolvedValue({ count: 1 });
  }
  if (client.approvalInstance) {
    client.approvalInstance.updateMany ??=
      jest.fn().mockResolvedValue({ count: 1 });
  }
  if (client.approvalActionLog) {
    client.approvalActionLog.findUnique ??=
      jest.fn().mockResolvedValue(null);
  }
  return Object.assign(tx, {
    $queryRaw: jest.fn().mockImplementation(async (query: unknown) => {
      const text = query && typeof query === "object" && "strings" in query
        ? ((query as { strings: string[] }).strings ?? []).join("?")
        : String(query);
      if (text.includes('FROM "ProjectFinancingQuota"')) {
        return client.projectFinancingQuota?.findFirst
          ? [await client.projectFinancingQuota.findFirst({})]
          : [];
      }
      if (text.includes('FROM "ApprovalInstance"')) {
        return client.approvalInstance?.findFirst
          ? [await client.approvalInstance.findFirst({})]
          : [];
      }
      if (text.includes('FROM "Project"')) return [{ id: "project-1" }];
      if (text.includes('FROM "User"')) {
        return [{ id: "signature-user", isActive: true, name: "签批人甲" }];
      }
      if (text.includes('FROM "HandwrittenSignatureVersion"')) {
        return [{
          id: "signature-version-1",
          fileId: "signature-file-1",
          contentSha256: "a".repeat(64)
        }];
      }
      if (text.includes('FROM "FileObject"')) {
        return [{
          id: "signature-file-1",
          contentSha256: "a".repeat(64),
          storageStatus: "active"
        }];
      }
      throw new Error(`Unexpected approval signature query: ${text}`);
    })
  });
}

function financingQuotaLifecycleTokenForTest(
  quota: Record<string, unknown>,
  approval: Record<string, unknown>
) {
  const validUntil = quota.validUntil as Date | null;
  return createHash("sha256").update(JSON.stringify({
    quota: {
      id: quota.id,
      projectId: quota.projectId,
      status: quota.status,
      amountCents: (quota.amountCents as bigint).toString(),
      reason: quota.reason,
      validUntil: validUntil?.toISOString() ?? null,
      attachmentFileId: quota.attachmentFileId,
      attachmentFileSha256Snapshot: quota.attachmentFileSha256Snapshot,
      requestedByUserId: quota.requestedByUserId,
      requestedByRoleKey: quota.requestedByRoleKey,
      updatedAt: (quota.updatedAt as Date).toISOString()
    },
    approval: {
      id: approval.id,
      businessId: approval.businessId,
      applicantUserId: approval.applicantUserId,
      status: approval.status,
      currentNodeIndex: approval.currentNodeIndex,
      frozenNodes: approval.frozenNodes,
      updatedAt: (approval.updatedAt as Date).toISOString()
    }
  })).digest("hex");
}

function addAffiliateSubjectTables<T extends Record<string, unknown>>(tx: T): T {
  const subjectTx = tx as T & {
    projectAffiliateAssignment?: { findMany?: jest.Mock };
    contractVersion?: { findFirst?: jest.Mock; findMany?: jest.Mock };
  };
  subjectTx.projectAffiliateAssignment ??= {};
  subjectTx.projectAffiliateAssignment.findMany ??= jest.fn().mockResolvedValue([
    {
      id: "assignment-legacy-test",
      businessPartyId: "party-legacy-test",
      businessPartyVersionId: "party-version-legacy-test",
      affiliateNameSnapshot: "测试挂靠企业",
      affiliateCreditCodeSnapshot: "91310000TEST",
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z")
    }
  ]);
  subjectTx.contractVersion ??= {};
  subjectTx.contractVersion.findFirst ??= jest.fn().mockResolvedValue({
    id: "contract-version-legacy-test",
    signingSubjectType: "affiliate",
    affiliateAssignmentId: "assignment-legacy-test",
    affiliateBusinessPartyVersionId: "party-version-legacy-test",
    affiliateNameSnapshot: "测试挂靠企业"
  });
  subjectTx.contractVersion.findMany ??= jest.fn().mockResolvedValue([]);
  return tx;
}


describe("project money API boundary", () => {
  it("returns large bigint values as exact decimal strings", () => {
    expect(projectMoneyToApi(9_007_199_254_740_993n)).toBe("9007199254740993");
  });
});

describe("ProjectService", () => {
  it("stops every legacy project receipt write before opening a transaction", async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectService(prisma as never);

    await expect(
      service.recordReceipt("project-1", "finance-1", {} as never)
    ).rejects.toThrow(
      "旧项目收款入口已停止新增；请分别登记业主付款、施工企业向我方拨款、施工企业扣款或待核对到账差额"
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    {
      method: "createProject",
      input: { code: "", name: "项目" },
      message: "请填写项目编号"
    },
    {
      method: "createProject",
      input: { code: "XM-001", name: "" },
      message: "请填写项目名称"
    }
  ])("项目基础信息无效时返回中文错误", async ({ method, input, message }) => {
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectService(prisma as never);

    await expect(
      (service[method as "createProject"] as never as (
        actorUserId: string,
        value: unknown
      ) => Promise<unknown>)("user-1", input)
    ).rejects.toThrow(message);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { field: "reportedAmountCents", value: "0", message: "对上结算报送金额必须大于零" },
    { field: "approvedAmountCents", value: "0", message: "对上结算审定金额必须大于零" },
    { field: "settledAt", value: "bad-date", message: "对上结算日期不正确，请重新选择" },
    { field: "approvingPartyName", value: "", message: "请填写对上结算审定方名称" },
    { field: "periodLabel", value: "", message: "请填写对上结算期间" },
    { field: "voucherFileId", value: "", message: "请上传对上结算凭证" }
  ])("对上结算 $field 无效时返回中文错误", async ({ field, value, message }) => {
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectService(prisma as never);
    const input = {
      settledAt: "2026-07-02T00:00:00.000Z",
      reportedAmountCents: "100",
      approvedAmountCents: "100",
      approvingPartyName: "建设单位",
      periodLabel: "2026-06",
      voucherFileId: "file-1",
      [field]: value
    };

    await expect(
      service.recordUpstreamSettlement("project-1", "budget-1", input as never)
    ).rejects.toThrow(message);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { field: "ownerName", value: "", message: "请填写业主名称" },
    { field: "contractName", value: "", message: "请填写业主主合同名称" },
    { field: "contractCode", value: "", message: "请填写业主主合同编号" },
    { field: "signedAt", value: "bad-date", message: "业主主合同签订日期不正确，请重新选择" },
    { field: "amountCents", value: "0", message: "业主主合同金额必须大于零" },
    { field: "taxRateBps", value: undefined, message: "业主主合同税率必须是 0 到 10000 之间的整数" },
    { field: "pricingMethod", value: "", message: "请填写业主主合同计价方式" },
    { field: "paymentTermsSummary", value: "", message: "请填写业主主合同付款条款摘要" },
    { field: "retentionSummary", value: "", message: "请填写业主主合同质保金摘要" },
    { field: "fileId", value: "", message: "请上传业主主合同文件" }
  ])("业主主合同 $field 无效时返回中文错误", async ({ field, value, message }) => {
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectService(prisma as never);
    const input = {
      ownerName: "建设单位",
      contractName: "施工总承包合同",
      contractCode: "YZ-001",
      signedAt: "2026-07-02T00:00:00.000Z",
      amountCents: "100",
      taxRateBps: 900,
      pricingMethod: "fixed_total",
      paymentTermsSummary: "按进度支付",
      retentionSummary: "3% 质保金",
      fileId: "file-1",
      [field]: value
    };

    await expect(
      service.recordOwnerContract("project-1", "staff-1", input as never)
    ).rejects.toThrow(message);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { field: "contractId", value: "", message: "请选择结算例外额度关联合同" },
    { field: "amountCents", value: "0", message: "结算例外额度必须大于零" },
    { field: "reason", value: "", message: "请填写结算例外额度申请原因" },
    { field: "validUntil", value: "bad-date", message: "结算例外额度有效期不正确，请重新选择" },
    { field: "attachmentFileId", value: "", message: "请上传结算例外额度附件" }
  ])("结算例外额度 $field 无效时返回中文错误", async ({ field, value, message }) => {
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectService(prisma as never);
    const input = {
      contractId: "contract-1",
      amountCents: "100",
      reason: "临时额度",
      validUntil: "2099-07-02T00:00:00.000Z",
      attachmentFileId: "file-1",
      [field]: value
    };

    await expect(
      service.requestSettlementExceptionQuota("project-1", "manager-1", input as never)
    ).rejects.toThrow(message);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { input: { decision: "invalid", confirmationPassword: "password" }, message: "结算例外额度审批动作无效" },
    { input: { decision: "approve", confirmationPassword: "" }, message: "请输入当前登录密码" }
  ])("结算例外额度审批参数无效时返回中文错误", async ({ input, message }) => {
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectService(prisma as never);

    await expect(
      service.reviewSettlementExceptionQuota("project-1", "quota-1", "manager-1", input as never)
    ).rejects.toThrow(message);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("creates a project and records an audit log", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "chairman-position" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "chairman-position", key: "chairman" }]) },
      businessEntrySubmissionSnapshot: { create: jest.fn().mockResolvedValue({ id: "snapshot-1" }) },
      project: {
        create: jest.fn().mockResolvedValue({ id: "project-1", code: "KM-2023-001", name: "昆明项目" })
      }
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(addAffiliateSubjectTables(tx)))
    };
    const audit = { record: jest.fn().mockResolvedValue({}) };
    const service = new ProjectService(prisma as never, audit as never);

    await expect(
      service.createProject("chairman-1", { code: " KM-2023-001 ", name: " 昆明项目 " })
    ).resolves.toMatchObject({ id: "project-1", code: "KM-2023-001", name: "昆明项目" });
    expect(tx.project.create).toHaveBeenCalledWith({
      data: { code: "KM-2023-001", name: "昆明项目" },
      select: { id: true, code: true, name: true }
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "chairman-1",
        action: "project.create",
        businessType: "project",
        businessId: "project-1"
      })
    );
  });

  it("updates a project name and records an audit log", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "chairman-position" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "chairman-position", key: "chairman" }]) },
      project: {
        update: jest.fn().mockResolvedValue({ id: "project-1", code: "KM-2023-001", name: "昆明项目" })
      }
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(addAffiliateSubjectTables(tx)))
    };
    const audit = { record: jest.fn().mockResolvedValue({}) };
    const service = new ProjectService(prisma as never, audit as never);

    await expect(service.updateProject("project-1", "chairman-1", { name: " 昆明项目 " })).resolves.toEqual({
      id: "project-1",
      code: "KM-2023-001",
      name: "昆明项目"
    });
    expect(tx.project.update).toHaveBeenCalledWith({
      where: { id: "project-1" },
      data: { name: "昆明项目" },
      select: { id: true, code: true, name: true }
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "chairman-1",
        action: "project.update",
        businessType: "project",
        businessId: "project-1"
      })
    );
  });

  it("lists all active project options for global funds overview positions", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "position-finance" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-finance", key: "finance_director" }])
      },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-1", code: "JG-001", name: "总部综合楼" }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.listActiveOptions("finance-user")).resolves.toEqual([
      { id: "project-1", code: "JG-001", name: "总部综合楼" }
    ]);
    expect(prisma.userPosition.findMany).toHaveBeenCalledWith({
      where: { userId: "finance-user", projectId: null }
    });
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { isActive: true, id: { in: ["project-1"] } },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    });
  });

  it("lists only scoped active projects for project funds overview positions", async () => {
    const prisma = {
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ projectId: "project-2", positionId: "position-manager" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-manager", key: "project_manager" }])
      },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "employee" },
          { projectId: "project-3", positionKey: "finance_staff" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-2", code: "JG-002", name: "二标段" },
          { id: "project-3", code: "JG-003", name: "三标段" }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.listActiveOptions("scoped-user")).resolves.toEqual([
      { id: "project-2", code: "JG-002", name: "二标段" },
      { id: "project-3", code: "JG-003", name: "三标段" }
    ]);
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { isActive: true, id: { in: ["project-2", "project-3"] } },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    });
  });

  it("lists all active project options for global contract takeover positions", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "position-contract-director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-contract-director", key: "contract_director" }
        ])
      },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-1", code: "JG-001", name: "总部综合楼" }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.listActiveOptions("contract-director")).resolves.toEqual([
      { id: "project-1", code: "JG-001", name: "总部综合楼" }
    ]);
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { isActive: true, id: { in: ["project-1"] } },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    });
  });

  it("does not promote a project-only budget role stored globally", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "position-budget" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-budget", key: "budget_staff" }])
      },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-1", code: "JG-001", name: "总部综合楼" }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.listActiveOptions("budget-staff")).resolves.toEqual([]);
  });

  it("lists scoped project options for project contract takeover members", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "contract_staff" },
          { projectId: "project-2", positionKey: "employee" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-1", code: "JG-001", name: "总部综合楼" }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.listActiveOptions("contract-staff")).resolves.toEqual([
      { id: "project-1", code: "JG-001", name: "总部综合楼" }
    ]);
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { isActive: true, id: { in: ["project-1"] } },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    });
  });

  it("lists only active projects where the actor can create contracts", async () => {
    const prisma = {
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            { projectId: "project-1", positionId: "position-contract-staff" },
            { projectId: "project-2", positionId: "position-project-manager" }
          ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-contract-staff", key: "contract_staff" },
          { id: "position-project-manager", key: "project_manager" }
        ])
      },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-3", positionKey: "contract_director" },
          { projectId: "project-4", positionKey: "employee" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-1", code: "JG-001", name: "一标段" },
          { id: "project-2", code: "JG-002", name: "二标段" },
          { id: "project-3", code: "JG-003", name: "三标段" },
          { id: "project-4", code: "JG-004", name: "四标段" }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.listContractCreateOptions("contract-user")).resolves.toEqual([
      { id: "project-1", code: "JG-001", name: "一标段" },
      { id: "project-3", code: "JG-003", name: "三标段" }
    ]);
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { isActive: true },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    });
  });

  it("lists project memberships for employees without financial overview rights", async () => {
    const prisma = {
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ projectId: "project-1", positionId: "position-employee" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-employee", key: "employee" }])
      },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ projectId: "project-2", positionKey: "employee" }])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JG-001", name: "项目甲" }, { id: "project-2", code: "JG-002", name: "项目乙" }])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.listActiveOptions("employee-user")).resolves.toEqual([{ id: "project-1", code: "JG-001", name: "项目甲" }, { id: "project-2", code: "JG-002", name: "项目乙" }]);
  });

  it("lists every project roster for company leaders", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn(({ where }) => {
          if (where.userId === "leader" && where.projectId === null) {
            return Promise.resolve([{ positionId: "position-chairman" }]);
          }
          return Promise.resolve([]);
        })
      },
      projectRosterMember: {
        groupBy: jest.fn().mockResolvedValue([]),
        findMany: jest.fn(({ where }) => {
          if (where.userId === "leader") return Promise.resolve([]);
          return Promise.resolve([
            { projectId: "project-1", userId: "user-1" },
            { projectId: "project-2", userId: "user-2" }
          ]);
        })
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-chairman", key: "chairman" }])
      },
      projectMember: {
        findMany: jest.fn(({ where }) => {
          if (where.userId === "leader") return Promise.resolve([]);
          return Promise.resolve([
            { projectId: "project-1", userId: "user-1", positionKey: "project_manager" },
            { projectId: "project-2", userId: "user-2", positionKey: "employee" }
          ]);
        })
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-1", code: "JG-001", name: "总部综合楼" },
          { id: "project-2", code: "JG-002", name: "二标段" }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-1", name: "孙工", phone: "13300000001" },
          { id: "user-2", name: "杨工", phone: "13300000002" }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.listRoster("leader")).resolves.toEqual([
      {
        projectId: "project-1",
        projectCode: "JG-001",
        projectName: "总部综合楼",
        userId: "user-1",
        name: "孙工",
        phone: "13300000001",
        positionKeys: ["project_manager"],
        positionNames: ["项目经理"],
        globalPositionNames: [],
        projectPositionNames: ["项目经理"]
      },
      {
        projectId: "project-2",
        projectCode: "JG-002",
        projectName: "二标段",
        userId: "user-2",
        name: "杨工",
        phone: "13300000002",
        positionKeys: ["employee"],
        positionNames: ["员工"],
        globalPositionNames: [],
        projectPositionNames: ["员工"]
      }
    ]);
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { isActive: true, id: { in: ["project-1", "project-2"] } },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    });
  });

  it("lists only own project roster for ordinary project members", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }) => {
          if (where.userId === "employee") {
            return Promise.resolve([{ projectId: "project-2", userId: "employee", positionKey: "employee" }]);
          }
          return Promise.resolve([
            { projectId: "project-2", userId: "employee", positionKey: "employee" },
            { projectId: "project-2", userId: "user-3", positionKey: "engineering_foreman" }
          ]);
        })
      },
      projectRosterMember: {
        groupBy: jest.fn().mockResolvedValue([{ projectId: "project-2" }]),
        findMany: jest.fn(({ where }) => {
          if (where.userId === "employee") {
            return Promise.resolve([{ projectId: "project-2", userId: "employee" }]);
          }
          return Promise.resolve([
            { projectId: "project-2", userId: "employee" },
            { projectId: "project-2", userId: "user-3" }
          ]);
        })
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-2", code: "JG-002", name: "二标段" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "employee", name: "杨工", phone: "13300000002" },
          { id: "user-3", name: "蒋工", phone: "13300000003" }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.listRoster("employee")).resolves.toEqual([
      {
        projectId: "project-2",
        projectCode: "JG-002",
        projectName: "二标段",
        userId: "user-3",
        name: "蒋工",
        phone: "133****0003",
        positionKeys: ["engineering_foreman"],
        positionNames: ["施工员"],
        globalPositionNames: [],
        projectPositionNames: ["施工员"]
      },
      {
        projectId: "project-2",
        projectCode: "JG-002",
        projectName: "二标段",
        userId: "employee",
        name: "杨工",
        phone: "13300000002",
        positionKeys: ["employee"],
        positionNames: ["员工"],
        globalPositionNames: [],
        projectPositionNames: ["员工"]
      }
    ]);
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { isActive: true, id: { in: ["project-2"] } },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    });
  });

  it("adapts the legacy overview to the unified projection without reading source amount tables", async () => {
    const cutoffAt = new Date("2026-09-10T15:59:59.999Z");
    const readAt = new Date("2026-09-11T00:00:00.000Z");
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        { kind: "settlement", ownerId: "owner", constructionEnterpriseId: "enterprise", amountYuan: "100.0000" },
        { kind: "receipt", ownerId: "owner", constructionEnterpriseId: "enterprise", amountYuan: "20.0000" }
      ]),
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: "project-1",
          code: "JG-001",
          name: "总部综合楼"
        })
      },
      projectUpstreamFundFact: {
        count: jest.fn()
          .mockResolvedValueOnce(2)
          .mockResolvedValueOnce(1),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: { count: jest.fn().mockResolvedValue(3) },
      paymentRequest: {
        count: jest.fn().mockResolvedValue(4),
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const aggregate = {
        scope: { label: "单项目经营口径", projectCount: 1 },
        asOf: {
          businessDate: "2026-09-11",
          readAt: "2026-09-11T00:00:00.000Z",
          retroactiveFactCount: 0
        },
        integrity: { statusLabel: "完整", moneyComplete: true, notices: [] },
        commitments: { contractCommitmentCents: "35000000" },
        operating: {
          confirmedIncomeCents: "30000000",
          confirmedCostCents: "8800000",
          receivableCents: "1000000",
          payableCents: "16000000"
        },
        actualFunds: {
          confirmedProjectInflowsCents: "10000000",
          confirmedProjectOutflowsCents: "5500000"
        },
        restrictions: { openUncoveredReconciliationCents: "5000" },
        profitAndLoss: { currentOperatingProfitCents: "21200000" },
        distribution: { cashCeilingCents: "4500000" },
        evidence: { gapFactCount: 0 },
        sources: [],
        contractDrilldown: []
    };
    const projection = {
      readProjectCompatibilitySnapshot: jest.fn().mockImplementation(
        async (_actorUserId, _input, readAdditional) => ({
          projection: aggregate,
          additional: await readAdditional(prisma, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
          canExportDetail: true
        })
      )
    };
    const service = new ProjectService(
      prisma as never,
      undefined,
      undefined,
      undefined,
      undefined,
      projection as never
    );

    const result = await service.getOperatingFundsOverview(
      "project-1",
      "finance-1"
    );

    expect(projection.readProjectCompatibilitySnapshot).toHaveBeenCalledWith(
      "finance-1",
      { projectId: "project-1" },
      expect.any(Function)
    );
    expect(result).toEqual(expect.objectContaining({
      cash: expect.objectContaining({
        actualReceiptsCents: "10000000",
        affiliateRemittanceCents: "0",
        actualPaidCents: "5500000",
        availableFundsCents: "4500000",
        approvalPendingOccupancyCents: "0",
        approvedPendingPaymentCents: "0",
        financeRecordedOutflowCents: "5500000"
      }),
      business: expect.objectContaining({
        effectiveContractAmountCents: "35000000",
        effectiveSettlementAmountCents: null,
        payableSettlementAmountCents: "16000000",
        operatingIncomeCents: "30000000",
        affiliateDownstreamPaymentCents: "0",
        operatingCostCents: "8800000",
        grossProfitCents: "21200000"
      }),
      ownerBalance: { settlementYuan: "100.0000", receivedYuan: "20.0000", outstandingYuan: "80.0000", advanceYuan: "0.0000" },
      constructionEnterprisePaid: {
        paidCents: "0",
        downstreamCents: "0",
        remittanceCents: "0",
        overpaidCents: "0",
        externalPaymentMetric: "project_external_payment"
      },
      upstreamFunds: expect.objectContaining({
        unreconciledReceiptDifferenceCents: "5000",
        writtenCount: 2,
        oralCount: 1
      }),
      counts: { contracts: 2, settlements: 3, payments: 4 },
      contractDrilldown: [],
      operatingProjection: aggregate,
      canExportOperatingProjection: true
    }));
    expect(prisma.$queryRaw.mock.calls[0]?.[1]).toBe("project-1");
    expect(result).not.toHaveProperty("schema");
    expect(result.upstreamFunds).not.toHaveProperty("rows");
    expect(prisma).not.toHaveProperty("projectReceipt");
    expect(prisma).not.toHaveProperty("financeRecord");
  });

  it("reads upstream fund details only through the dedicated service entry", async () => {
    const readAt = new Date("2026-09-12T01:02:03.000Z");
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ readAt }])
        .mockResolvedValueOnce([{
          snapshotRowCount: "0",
          snapshotStateFingerprint: "ab".repeat(32)
        }])
        .mockResolvedValueOnce([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1" })
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const release = jest.fn();
    const prisma = {
      $transaction: jest.fn((work) => work(tx))
    };
    const service = new ProjectService(
      prisma as never,
      undefined,
      undefined,
      undefined,
      undefined,
      { acquireCompatibilityReadSlot: jest.fn().mockReturnValue(release) } as never
    );

    await expect(service.listUpstreamFundFacts(
      "project-1",
      "finance-1"
    )).resolves.toEqual({
      items: [],
      page: {
        pageSize: 50,
        readAt: readAt.toISOString(),
        nextCursor: null
      }
    });
    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith("SET TRANSACTION READ ONLY");
    expect(tx.projectUpstreamFundFact.findMany).toHaveBeenCalledWith({
      where: { projectId: "project-1", createdAt: { lte: readAt } },
      orderBy: [
        { occurredAt: "desc" },
        { createdAt: "desc" },
        { id: "asc" }
      ],
      take: 51
    });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("rejects an oversized upstream fund page before materializing business rows", async () => {
    const readAt = new Date("2026-09-12T01:02:03.000Z");
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ readAt }])
        .mockResolvedValueOnce([{
          snapshotRowCount: "1",
          snapshotStateFingerprint: "cd".repeat(32)
        }])
        .mockResolvedValueOnce([{ id: "fact-1", logicalBytes: 8_388_609n }]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectUpstreamFundFact: { findMany: jest.fn() }
    };
    const release = jest.fn();
    const service = new ProjectService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      { acquireCompatibilityReadSlot: jest.fn().mockReturnValue(release) } as never
    );

    await expect(service.listUpstreamFundFacts(
      "project-1",
      "finance-1"
    )).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(tx.projectUpstreamFundFact.findMany).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("does not open an upstream fund transaction when the shared actor limiter rejects", async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectService(
      prisma as never,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        acquireCompatibilityReadSlot: jest.fn(() => {
          throw new Error("RATE_LIMITED");
        })
      } as never
    );

    await expect(service.listUpstreamFundFacts(
      "project-1",
      "finance-1"
    )).rejects.toThrow("RATE_LIMITED");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("charges the shared actor limiter before rejecting an oversized upstream fund cursor", async () => {
    const release = jest.fn();
    const acquireCompatibilityReadSlot = jest.fn().mockReturnValue(release);
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectService(
      prisma as never,
      undefined,
      undefined,
      undefined,
      undefined,
      { acquireCompatibilityReadSlot } as never
    );

    await expect(service.listUpstreamFundFacts(
      "project-1",
      "finance-1",
      { cursor: "x".repeat(2_049) }
    )).rejects.toBeInstanceOf(BadRequestException);
    expect(acquireCompatibilityReadSlot).toHaveBeenCalledWith("finance-1");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the compatibility projection delegate is unavailable", async () => {
    const service = new ProjectService({} as never);
    await expect(
      service.getOperatingFundsOverview("project-1", "finance-1")
    ).rejects.toThrow("经营投影服务未完成装配");
  });


  it("records project proxy payment with voucher, settlement linkage, and audit log", async () => {
    const paidAt = "2026-07-02T00:00:00.000Z";
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const findProxyPayments = jest.fn().mockResolvedValue([]);
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "settlement-1" }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "finance-1" })
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({ id: "contract-1", projectId: "project-1" })
      },
      settlement: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            status: "effective"
          })
          .mockResolvedValueOnce({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            status: "effective",
            paidAmountCents: 1000000n,
            payableAmountCents: 5000000n
          }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            status: "effective",
            amountCents: 10000000n,
            paidAmountCents: 1000000n,
            paymentTermsVersionId: "terms-version-1"
          }
        ])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "terms-version-1",
            basis: "current_settlement",
            ratioBps: 10000,
            fixedAmountCents: null,
            dueDays: 0
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-1",
            confirmedAt: new Date("2026-06-01T00:00:00.000Z")
          }
        ])
      },
      projectProxyPayment: {
        findMany: findProxyPayments,
        create: jest.fn().mockResolvedValue({
          id: "proxy-payment-1",
          projectId: "project-1",
          paidAt: new Date(paidAt),
          amountCents: BigInt(2000000),
          generalContractorName: "总包单位",
          paidTargetName: "材料供应商",
          paymentType: "material",
          paymentSubjectType: "affiliate",
          affiliateAssignmentId: "assignment-legacy-test",
          affiliateBusinessPartyVersionId: "party-version-legacy-test",
          affiliateNameSnapshot: "测试挂靠企业",
          description: "钢材款总包代付",
          voucherFileId: "file-1",
          recordedByUserId: "finance-1",
          contractId: "contract-1",
          settlementId: "settlement-1",
          voidedAt: null,
          createdAt
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn()
    };
    const service = new ProjectService(
      prisma as never,
      undefined,
      auth as never,
      undefined,
      operatingSources as never
    );

    const result = await service.recordProxyPayment("project-1", "finance-1", {
      paidAt,
      amountCents: "2000000",
      generalContractorName: "总包单位",
      paidTargetName: "材料供应商",
      paymentType: "material",
      description: "钢材款总包代付",
      voucherFileId: "file-1",
      confirmationPassword: "current-password",
      contractId: "HT-2026-001",
      settlementId: "JS-2026-001"
    } satisfies RecordProjectProxyPaymentDto);

    expect(result).toEqual({
      id: "proxy-payment-1",
      projectId: "project-1",
      paidAt,
      amountCents: "2000000",
      generalContractorName: "总包单位",
      paidTargetName: "材料供应商",
      paymentType: "material",
      paymentTypeLabel: "材料",
      paymentSubjectType: "affiliate",
      affiliateAssignmentId: "assignment-legacy-test",
      affiliateBusinessPartyVersionId: "party-version-legacy-test",
      affiliateNameSnapshot: "测试挂靠企业",
      description: "钢材款总包代付",
      voucherFileId: "file-1",
      recordedByUserId: "finance-1",
      contractId: "contract-1",
      settlementId: "settlement-1",
      createdAt: createdAt.toISOString()
    });
    expect(auth.confirmPassword).toHaveBeenCalledWith("finance-1", "current-password");
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).toHaveBeenCalledWith(
      expect.anything(),
      {
        projectId: "project-1",
        sourceType: "project_proxy_payment",
        sourceBusinessId: "proxy-payment-1"
      },
      "finance-1"
    );
    expect(tx.projectProxyPayment.create).toHaveBeenCalledWith({
      data: {
        projectId: "project-1",
        paidAt: new Date(paidAt),
        amountCents: BigInt(2000000),
        generalContractorName: "总包单位",
        paidTargetName: "材料供应商",
        paymentType: "material",
        paymentSubjectType: "affiliate",
        affiliateAssignmentId: "assignment-legacy-test",
        affiliateBusinessPartyVersionId: "party-version-legacy-test",
        affiliateNameSnapshot: "测试挂靠企业",
        description: "钢材款总包代付",
        voucherFileId: "file-1",
        recordedByUserId: "finance-1",
        contractId: "contract-1",
        settlementId: "settlement-1"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "finance-1",
        action: "project.proxy_payment.record",
        businessType: "project_proxy_payment",
        businessId: "proxy-payment-1"
      })
    });
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.settlement.findMany.mock.invocationCallOrder[0]
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      findProxyPayments.mock.invocationCallOrder[0]
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.settlement.findFirst.mock.invocationCallOrder[1]
    );
  });

  it("rejects invalid project proxy payment date with a Chinese business reason", async () => {
    const service = new ProjectService({} as never);

    await expect(
      service.recordProxyPayment("project-1", "finance-1", {
        paidAt: "bad-date",
        amountCents: "100",
        generalContractorName: "总包单位",
        paidTargetName: "材料供应商",
        paymentType: "material",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      } as unknown as RecordProjectProxyPaymentDto)
    ).rejects.toThrow("总包代付日期不正确，请重新选择");
  });

  it("rejects invalid project proxy payment type with a Chinese business reason", async () => {
    const service = new ProjectService({} as never);

    await expect(
      service.recordProxyPayment("project-1", "finance-1", {
        paidAt: "2026-07-02T00:00:00.000Z",
        amountCents: "100",
        generalContractorName: "总包单位",
        paidTargetName: "材料供应商",
        paymentType: "bad-type",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      } as unknown as RecordProjectProxyPaymentDto)
    ).rejects.toThrow("总包代付类型不正确，请重新选择");
  });

  it("rejects project proxy payment when confirmed historical balances consume contract capacity", async () => {
    const paidAt = "2026-07-02T00:00:00.000Z";
    const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "finance-1" })
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({ id: "contract-1", projectId: "project-1" }),
        findUnique: jest.fn().mockResolvedValue({ source: "historical_takeover" })
      },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: BigInt(100_000),
          historicalApprovalPendingPaymentCents: BigInt(0),
          historicalApprovedPendingPaymentCents: BigInt(0),
          historicalPaidCents: BigInt(80_000),
          historicalProxyPaidCents: BigInt(0),
          historicalAdvancePaidCents: BigInt(0),
          historicalAdvanceDeductedCents: BigInt(0),
          otherConfirmedOccupancyCents: BigInt(0)
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "terms-version-1",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 8000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            dueDays: 0,
            advanceDeductionMode: "none",
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn()
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      service.recordProxyPayment("project-1", "finance-1", {
        paidAt,
        amountCents: "1",
        generalContractorName: "总包单位",
        paidTargetName: "材料供应商",
        paymentType: "material",
        voucherFileId: "file-1",
        confirmationPassword: "current-password",
        contractId: "HT-HIS-001"
      } satisfies RecordProjectProxyPaymentDto)
    ).rejects.toThrow("本次总包代付超过合同当前可代付金额，当前最多可代付 0.00 元");

    expect(tx.projectProxyPayment.create).not.toHaveBeenCalled();
  });

  it("records project upstream settlement with voucher and audit log", async () => {
    const settledAt = "2026-07-02T00:00:00.000Z";
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          uploadedByUserId: "budget-1",
          storageStatus: "active",
          contentSha256: "a".repeat(64)
        })
      },
      projectUpstreamSettlement: {
        create: jest.fn().mockResolvedValue({
          id: "upstream-1",
          projectId: "project-1",
          settledAt: new Date(settledAt),
          reportedAmountCents: BigInt(35000000),
          approvedAmountCents: BigInt(30000000),
          approvingPartyName: "总包单位",
          periodLabel: "2026-06",
          isFinal: false,
          description: "六月对上审定",
          voucherFileId: "file-1",
          documentVersion: 1,
          fileContentSha256Snapshot: "a".repeat(64),
          affiliateAssignmentId: "assignment-legacy-test",
          affiliateBusinessPartyVersionId: "party-version-legacy-test",
          affiliateNameSnapshot: "测试挂靠企业",
          recordedByUserId: "budget-1",
          status: "pending_confirm",
          confirmedByUserId: null,
          confirmedAt: null,
          confirmationSignatureVersionId: null,
          confirmationSignatureFileId: null,
          confirmationSignatureSha256: null,
          voidedAt: null,
          createdAt
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    const result = await service.recordUpstreamSettlement("project-1", "budget-1", {
      settledAt,
      reportedAmountCents: "35000000",
      approvedAmountCents: "30000000",
      approvingPartyName: "总包单位",
      periodLabel: "2026-06",
      isFinal: false,
      description: "六月对上审定",
      voucherFileId: "file-1"
    } satisfies RecordProjectUpstreamSettlementDto);

    expect(result).toEqual({
      id: "upstream-1",
      projectId: "project-1",
      settledAt,
      reportedAmountCents: "35000000",
      approvedAmountCents: "30000000",
      approvingPartyName: "总包单位",
      periodLabel: "2026-06",
      isFinal: false,
      description: "六月对上审定",
      voucherFileId: "file-1",
      affiliateAssignmentId: "assignment-legacy-test",
      affiliateBusinessPartyVersionId: "party-version-legacy-test",
      affiliateNameSnapshot: "测试挂靠企业",
      recordedByUserId: "budget-1",
      status: "pending_confirm",
      documentVersion: 1,
      fileContentSha256Snapshot: "a".repeat(64),
      confirmedByUserId: null,
      confirmedAt: null,
      confirmationSignatureVersionId: null,
      confirmationSignatureFileId: null,
      confirmationSignatureSha256: null,
      createdAt: createdAt.toISOString()
    });
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(tx.projectUpstreamSettlement.create).toHaveBeenCalledWith({
      data: {
        projectId: "project-1",
        settledAt: new Date(settledAt),
        reportedAmountCents: BigInt(35000000),
        approvedAmountCents: BigInt(30000000),
        approvingPartyName: "总包单位",
        periodLabel: "2026-06",
        isFinal: false,
        description: "六月对上审定",
        voucherFileId: "file-1",
        documentVersion: 1,
        fileContentSha256Snapshot: "a".repeat(64),
        affiliateAssignmentId: "assignment-legacy-test",
        affiliateBusinessPartyVersionId: "party-version-legacy-test",
        affiliateNameSnapshot: "测试挂靠企业",
        recordedByUserId: "budget-1",
        status: "pending_confirm"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "budget-1",
        action: "project.upstream_settlement.record",
        businessType: "project_upstream_settlement",
        businessId: "upstream-1"
      })
    });
  });

  it("records a project owner contract as pending confirmation with uploaded file and audit log", async () => {
    const signedAt = "2026-07-02T00:00:00.000Z";
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          uploadedByUserId: "contract-staff-1",
          storageStatus: "active",
          contentSha256: "b".repeat(64)
        })
      },
      projectOwnerContract: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "owner-contract-1",
          projectId: "project-1",
          ownerName: "建设单位",
          contractName: "一期施工总承包合同",
          contractCode: "YZ-2026-001",
          signedAt: new Date(signedAt),
          amountCents: BigInt(200000000),
          taxRateBps: 900,
          pricingMethod: "fixed_total",
          paymentTermsSummary: "按进度支付",
          retentionSummary: "3%质保金",
          fileId: "file-1",
          documentVersion: 1,
          fileContentSha256Snapshot: "b".repeat(64),
          recordedByUserId: "contract-staff-1",
          confirmedByUserId: null,
          confirmedAt: null,
          status: "pending_confirm",
          voidedAt: null,
          createdAt,
          updatedAt: createdAt
        })
      },
      approvalInstance: { create: jest.fn() },
      sealTask: { create: jest.fn() },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const service = new ProjectService(prisma as never);

    const result = await (service as never as {
      recordOwnerContract: (
        projectId: string,
        actorUserId: string,
        input: {
          ownerName: string;
          contractName: string;
          contractCode: string;
          signedAt: string;
          amountCents: string;
          taxRateBps?: number;
          pricingMethod: string;
          paymentTermsSummary?: string;
          retentionSummary?: string;
          fileId: string;
        }
      ) => Promise<unknown>;
    }).recordOwnerContract("project-1", "contract-staff-1", {
      ownerName: "建设单位",
      contractName: "一期施工总承包合同",
      contractCode: "YZ-2026-001",
      signedAt,
      amountCents: "200000000",
      taxRateBps: 900,
      pricingMethod: "fixed_total",
      paymentTermsSummary: "按进度支付",
      retentionSummary: "3%质保金",
      fileId: "file-1"
    });

    expect(result).toMatchObject({
      id: "owner-contract-1",
      projectId: "project-1",
      signedAt,
      amountCents: "200000000",
      status: "pending_confirm",
      fileId: "file-1",
      documentVersion: 1,
      fileContentSha256Snapshot: "b".repeat(64),
      recordedByUserId: "contract-staff-1",
      confirmedByUserId: null,
      confirmedAt: null
    });
    expect(tx.projectOwnerContract.findFirst).toHaveBeenCalledWith({
      where: {
        projectId: "project-1",
        contractCode: "YZ-2026-001",
        voidedAt: null,
        status: { in: ["pending_confirm", "effective"] }
      },
      select: { id: true }
    });
    expect(tx.projectOwnerContract.findFirst).toHaveBeenCalledWith({
      where: {
        fileId: "file-1",
        voidedAt: null,
        status: { in: ["pending_confirm", "effective"] }
      },
      select: { id: true }
    });
    expect(tx.projectOwnerContract.create).toHaveBeenCalledWith({
      data: {
        projectId: "project-1",
        ownerName: "建设单位",
        contractName: "一期施工总承包合同",
        contractCode: "YZ-2026-001",
        signedAt: new Date(signedAt),
        amountCents: BigInt(200000000),
        taxRateBps: 900,
        pricingMethod: "fixed_total",
        paymentTermsSummary: "按进度支付",
        retentionSummary: "3%质保金",
        affiliateAssignmentId: "assignment-legacy-test",
        affiliateBusinessPartyVersionId: "party-version-legacy-test",
        affiliateNameSnapshot: "测试挂靠企业",
        affiliateCreditCodeSnapshot: "91310000TEST",
        fileId: "file-1",
        documentVersion: 1,
        fileContentSha256Snapshot: "b".repeat(64),
        recordedByUserId: "contract-staff-1",
        status: "pending_confirm"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "contract-staff-1",
        action: "project.owner_contract.record",
        businessType: "project_owner_contract",
        businessId: "owner-contract-1"
      })
    });
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(tx.sealTask.create).not.toHaveBeenCalled();
  });

  it("rejects duplicate active project owner contract code before quota can be inflated", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn()
      },
      projectOwnerContract: {
        findFirst: jest.fn().mockResolvedValue({ id: "owner-contract-existing" }),
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const service = new ProjectService(prisma as never);

    await expect(
      (service as never as {
        recordOwnerContract: (
          projectId: string,
          actorUserId: string,
          input: {
            ownerName: string;
            contractName: string;
            contractCode: string;
            signedAt: string;
            amountCents: string;
            taxRateBps: number;
            pricingMethod: string;
            paymentTermsSummary: string;
            retentionSummary: string;
            fileId: string;
          }
        ) => Promise<unknown>;
      }).recordOwnerContract("project-1", "contract-staff-1", {
        ownerName: "建设单位",
        contractName: "一期施工总承包合同",
        contractCode: "YZ-2026-001",
        signedAt: "2026-07-02T00:00:00.000Z",
        amountCents: "200000000",
        taxRateBps: 900,
        pricingMethod: "fixed_total",
        paymentTermsSummary: "按进度支付",
        retentionSummary: "3%质保金",
        fileId: "file-1"
      })
    ).rejects.toThrow("业主主合同编号已存在");
    expect(tx.fileObject.findUnique).not.toHaveBeenCalled();
    expect(tx.projectOwnerContract.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("rejects duplicate active project owner contract file before file access becomes ambiguous", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn()
      },
      projectOwnerContract: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: "owner-contract-existing" }),
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const service = new ProjectService(prisma as never);

    await expect(
      (service as never as {
        recordOwnerContract: (
          projectId: string,
          actorUserId: string,
          input: {
            ownerName: string;
            contractName: string;
            contractCode: string;
            signedAt: string;
            amountCents: string;
            taxRateBps: number;
            pricingMethod: string;
            paymentTermsSummary: string;
            retentionSummary: string;
            fileId: string;
          }
        ) => Promise<unknown>;
      }).recordOwnerContract("project-1", "contract-staff-1", {
        ownerName: "建设单位",
        contractName: "一期施工总承包合同",
        contractCode: "YZ-2026-002",
        signedAt: "2026-07-02T00:00:00.000Z",
        amountCents: "200000000",
        taxRateBps: 900,
        pricingMethod: "fixed_total",
        paymentTermsSummary: "按进度支付",
        retentionSummary: "3%质保金",
        fileId: "file-1"
      })
    ).rejects.toThrow("该业主主合同文件已登记");
    expect(tx.projectOwnerContract.findFirst).toHaveBeenNthCalledWith(1, {
      where: {
        projectId: "project-1",
        contractCode: "YZ-2026-002",
        voidedAt: null,
        status: { in: ["pending_confirm", "effective"] }
      },
      select: { id: true }
    });
    expect(tx.projectOwnerContract.findFirst).toHaveBeenNthCalledWith(2, {
      where: {
        fileId: "file-1",
        voidedAt: null,
        status: { in: ["pending_confirm", "effective"] }
      },
      select: { id: true }
    });
    expect(tx.fileObject.findUnique).not.toHaveBeenCalled();
    expect(tx.projectOwnerContract.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("rejects project owner contract recording without required commercial terms", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const service = new ProjectService(prisma as never);

    await expect(
      (service as never as {
        recordOwnerContract: (
          projectId: string,
          actorUserId: string,
          input: {
            ownerName: string;
            contractName: string;
            contractCode: string;
            signedAt: string;
            amountCents: string;
            pricingMethod: string;
            paymentTermsSummary: string;
            retentionSummary: string;
            fileId: string;
          }
        ) => Promise<unknown>;
      }).recordOwnerContract("project-1", "contract-staff-1", {
        ownerName: "建设单位",
        contractName: "一期施工总承包合同",
        contractCode: "YZ-2026-001",
        signedAt: "2026-07-02T00:00:00.000Z",
        amountCents: "200000000",
        pricingMethod: "fixed_total",
        paymentTermsSummary: "按进度支付",
        retentionSummary: "3%质保金",
        fileId: "file-1"
      })
    ).rejects.toThrow("业主主合同税率必须是 0 到 10000 之间的整数");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("confirms a pending project owner contract with password and audit log", async () => {
    const signedAt = "2026-07-02T00:00:00.000Z";
    const confirmedAt = new Date("2026-07-02T02:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
      projectOwnerContract: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({
          id: "owner-contract-1",
          projectId: "project-1",
          ownerName: "建设单位",
          contractName: "一期施工总承包合同",
          contractCode: "YZ-2026-001",
          signedAt: new Date(signedAt),
          amountCents: BigInt(200000000),
          taxRateBps: 900,
          pricingMethod: "fixed_total",
          paymentTermsSummary: "按进度支付",
          retentionSummary: "3%质保金",
          fileId: "file-1",
          documentVersion: 1,
          fileContentSha256Snapshot: "b".repeat(64),
          recordedByUserId: "contract-staff-1",
          confirmedByUserId: "contract-director-1",
          confirmedAt,
          status: "effective",
          voidedAt: null,
          createdAt: new Date("2026-07-02T01:00:00.000Z"),
          updatedAt: confirmedAt
        })
      },
      approvalInstance: { create: jest.fn() },
      sealTask: { create: jest.fn() },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    const result = await (service as never as {
      confirmOwnerContract: (
        projectId: string,
        ownerContractId: string,
        actorUserId: string,
        input: { confirmationPassword: string }
      ) => Promise<unknown>;
    }).confirmOwnerContract("project-1", "owner-contract-1", "contract-director-1", {
      confirmationPassword: "current-password"
    });

    expect(result).toMatchObject({
      id: "owner-contract-1",
      status: "effective",
      confirmedByUserId: "contract-director-1",
      confirmedAt: confirmedAt.toISOString()
    });
    expect(auth.confirmPassword).toHaveBeenCalledWith("contract-director-1", "current-password");
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.projectOwnerContract.updateMany).toHaveBeenCalledWith({
      where: {
        id: "owner-contract-1",
        projectId: "project-1",
        status: "pending_confirm",
        voidedAt: null
      },
      data: {
        status: "effective",
        confirmedByUserId: "contract-director-1",
        confirmedAt: expect.any(Date)
      }
    });
    expect(tx.projectOwnerContract.findUnique).toHaveBeenCalledWith({
      where: { id: "owner-contract-1" }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "contract-director-1",
        action: "project.owner_contract.confirm",
        businessType: "project_owner_contract",
        businessId: "owner-contract-1",
        metadata: expect.objectContaining({
          documentVersion: 1,
          fileContentSha256Snapshot: "b".repeat(64),
          confirmedByUserId: "contract-director-1"
        })
      })
    });
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(tx.sealTask.create).not.toHaveBeenCalled();
  });

  it("requests a settlement exception quota with attachment and frozen approval route", async () => {
    const validUntil = "2099-07-02T00:00:00.000Z";
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({ id: "contract-1" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "project-manager-1" })
      },
      projectSettlementExceptionQuota: {
        create: jest.fn().mockResolvedValue({
          id: "quota-1",
          projectId: "project-1",
          contractId: "contract-1",
          amountCents: BigInt(3000000),
          reason: "对上审定暂未覆盖本期必要结算",
          validUntil: new Date(validUntil),
          attachmentFileId: "file-1",
          requestedByUserId: "project-manager-1",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        })
      },
      approvalInstance: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const service = new ProjectService(prisma as never);

    const result = await service.requestSettlementExceptionQuota(
      "project-1",
      "project-manager-1",
      {
        contractId: "contract-1",
        amountCents: "3000000",
        reason: " 对上审定暂未覆盖本期必要结算 ",
        validUntil,
        attachmentFileId: "file-1"
      }
    );

    expect(result).toMatchObject({
      id: "quota-1",
      projectId: "project-1",
      contractId: "contract-1",
      amountCents: "3000000",
      status: "approval_pending",
      approvedByUserId: null
    });
    expect(tx.projectSettlementExceptionQuota.create).toHaveBeenCalledWith({
      data: {
        projectId: "project-1",
        contractId: "contract-1",
        amountCents: BigInt(3000000),
        reason: "对上审定暂未覆盖本期必要结算",
        validUntil: new Date(validUntil),
        attachmentFileId: "file-1",
        requestedByUserId: "project-manager-1",
        status: "approval_pending"
      }
    });
    expect(tx.approvalInstance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        flowType: "settlement_exception_quota.approve",
        businessType: "project_settlement_exception_quota",
        businessId: "quota-1",
        status: "in_progress",
        currentNodeIndex: 0,
        applicantUserId: "project-manager-1",
        frozenNodes: [
          { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
          { name: "合同/预算负责人", mode: "any", roleKeys: ["contract_director", "budget_director"] },
          { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
        ]
      })
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "project-manager-1",
        action: "project.settlement_exception_quota.request",
        businessType: "project_settlement_exception_quota",
        businessId: "quota-1"
      })
    });
  });

  it("advances settlement exception quota approval from the project manager node", async () => {
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn().mockImplementation(async (query?: { strings?: string[] }) =>
        (query?.strings ?? []).join("?").includes('FROM "Project"') ? [{ id: "project-1" }] : []
      ),
      projectSettlementExceptionQuota: {
        findFirst: jest.fn().mockResolvedValue({
          id: "quota-1",
          projectId: "project-1",
          contractId: "contract-1",
          amountCents: BigInt(3000000),
          reason: "对上审定暂未覆盖本期必要结算",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          requestedByUserId: "project-manager-1",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        }),
        update: jest.fn().mockResolvedValue({
          id: "quota-1",
          projectId: "project-1",
          contractId: "contract-1",
          amountCents: BigInt(3000000),
          reason: "对上审定暂未覆盖本期必要结算",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          requestedByUserId: "project-manager-1",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
            { name: "合同/预算负责人", mode: "any", roleKeys: ["contract_director", "budget_director"] },
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "project_manager" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    const result = await service.reviewSettlementExceptionQuota(
      "project-1",
      "quota-1",
      "project-manager-1",
      { decision: "approve", confirmationPassword: "current-password" }
    );

    expect(result.status).toBe("approval_pending");
    expect(auth.confirmPassword).toHaveBeenCalledWith("project-manager-1", "current-password");
    expect(tx.projectSettlementExceptionQuota.update).toHaveBeenCalledWith({
      where: { id: "quota-1" },
      data: { status: "approval_pending" }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-1" },
      data: {
        currentNodeIndex: 1,
        frozenNodes: [
          {
            name: "项目经理",
            mode: "any",
            roleKeys: ["project_manager"],
            approvedRoleKeys: ["project_manager"]
          },
          {
            name: "合同/预算负责人",
            mode: "any",
            roleKeys: ["contract_director", "budget_director"]
          },
          { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
        ],
        status: "in_progress"
      }
    });
  });

  it("advances settlement exception quota approval from the contract or budget node", async () => {
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn().mockImplementation(async (query?: { strings?: string[] }) =>
        (query?.strings ?? []).join("?").includes('FROM "Project"') ? [{ id: "project-1" }] : []
      ),
      projectSettlementExceptionQuota: {
        findFirst: jest.fn().mockResolvedValue({
          id: "quota-1",
          projectId: "project-1",
          contractId: "contract-1",
          amountCents: BigInt(3000000),
          reason: "对上审定暂未覆盖本期必要结算",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          requestedByUserId: "project-manager-1",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        }),
        update: jest.fn().mockResolvedValue({
          id: "quota-1",
          projectId: "project-1",
          contractId: "contract-1",
          amountCents: BigInt(3000000),
          reason: "对上审定暂未覆盖本期必要结算",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          requestedByUserId: "project-manager-1",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1",
          currentNodeIndex: 1,
          frozenNodes: [
            {
              name: "项目经理",
              mode: "any",
              roleKeys: ["project_manager"],
              approvedRoleKeys: ["project_manager"]
            },
            { name: "合同/预算负责人", mode: "any", roleKeys: ["contract_director", "budget_director"] },
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "budget_director" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    const result = await service.reviewSettlementExceptionQuota(
      "project-1",
      "quota-1",
      "budget-director-1",
      { decision: "approve", confirmationPassword: "current-password" }
    );

    expect(result.status).toBe("approval_pending");
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-1" },
      data: {
        currentNodeIndex: 2,
        frozenNodes: [
          {
            name: "项目经理",
            mode: "any",
            roleKeys: ["project_manager"],
            approvedRoleKeys: ["project_manager"]
          },
          {
            name: "合同/预算负责人",
            mode: "any",
            roleKeys: ["contract_director", "budget_director"],
            approvedRoleKeys: ["budget_director"]
          },
          { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
        ],
        status: "in_progress"
      }
    });
  });

  it("approves a settlement exception quota after final OR-sign", async () => {
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const approvedAt = new Date("2026-07-02T02:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn().mockImplementation(async (query?: { strings?: string[] }) =>
        (query?.strings ?? []).join("?").includes('FROM "Project"') ? [{ id: "project-1" }] : []
      ),
      projectSettlementExceptionQuota: {
        findFirst: jest.fn().mockResolvedValue({
          id: "quota-1",
          projectId: "project-1",
          contractId: "contract-1",
          amountCents: BigInt(3000000),
          reason: "对上审定暂未覆盖本期必要结算",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          requestedByUserId: "project-manager-1",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        }),
        update: jest.fn().mockResolvedValue({
          id: "quota-1",
          projectId: "project-1",
          contractId: "contract-1",
          amountCents: BigInt(3000000),
          reason: "对上审定暂未覆盖本期必要结算",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          requestedByUserId: "project-manager-1",
          approvedByUserId: "general-manager-1",
          approvedAt,
          status: "approved",
          createdAt,
          updatedAt: approvedAt
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1",
          currentNodeIndex: 2,
          frozenNodes: [
            {
              name: "项目经理",
              mode: "any",
              roleKeys: ["project_manager"],
              approvedRoleKeys: ["project_manager"]
            },
            {
              name: "合同/预算负责人",
              mode: "any",
              roleKeys: ["contract_director", "budget_director"],
              approvedRoleKeys: ["budget_director"]
            },
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "general_manager" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    const result = await service.reviewSettlementExceptionQuota(
      "project-1",
      "quota-1",
      "general-manager-1",
      { decision: "approve", confirmationPassword: "current-password", comment: "同意" }
    );

    expect(result.status).toBe("approved");
    expect(tx.projectSettlementExceptionQuota.update).toHaveBeenCalledWith({
      where: { id: "quota-1" },
      data: {
        status: "approved",
        approvedByUserId: "general-manager-1",
        approvedAt: expect.any(Date)
      }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-1" },
      data: expect.objectContaining({
        currentNodeIndex: 3,
        status: "approved"
      })
    });
  });

  it("allows finance staff to request a project financing quota without an expiry date", async () => {
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const idempotencyKey = "11111111-1111-4111-8111-111111111111";
    const attachmentFileSha256Snapshot = "a".repeat(64);
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: "project-1" }])
        .mockResolvedValueOnce([{ lockResult: "" }])
        .mockResolvedValueOnce([{
          id: "file-1",
          uploadedByUserId: "finance-staff-1",
          storageStatus: "active",
          contentSha256: attachmentFileSha256Snapshot
        }])
        .mockResolvedValueOnce([{ state: "absent" }])
        .mockResolvedValueOnce([]),
      user: { findFirst: jest.fn().mockResolvedValue({ id: "finance-staff-1" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_accountant" }])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectFinancingQuota: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "financing-quota-1",
          projectId: "project-1",
          amountCents: BigInt(5000000),
          reason: "阶段性垫资保障项目付款",
          validUntil: null,
          attachmentFileId: "file-1",
          attachmentFileSha256Snapshot,
          requestedByUserId: "finance-staff-1",
          requestedByRoleKey: "finance_accountant",
          requestIdempotencyKey: idempotencyKey,
          requestFingerprint: "b".repeat(64),
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        })
      },
      approvalInstance: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const service = new ProjectService(prisma as never);

    const result = await service.requestProjectFinancingQuota("project-1", "finance-staff-1", {
      idempotencyKey,
      amountCents: "5000000",
      reason: " 阶段性垫资保障项目付款 ",
      attachmentFileId: "file-1"
    });

    expect(result).toEqual({
      kind: "created",
      idempotencyKey,
      projectId: "project-1",
      quotaId: "financing-quota-1"
    });
    expect(tx.projectFinancingQuota.create).toHaveBeenCalledWith({
      data: {
        projectId: "project-1",
        amountCents: BigInt(5000000),
        reason: "阶段性垫资保障项目付款",
        validUntil: null,
        attachmentFileId: "file-1",
        attachmentFileSha256Snapshot,
        requestedByUserId: "finance-staff-1",
        requestedByRoleKey: "finance_accountant",
        requestIdempotencyKey: idempotencyKey,
        requestFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/u),
        status: "approval_pending"
      }
    });
    expect(tx.approvalInstance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        flowType: "project_financing_quota.approve",
        businessType: "project_financing_quota",
        businessId: "financing-quota-1",
        status: "in_progress",
        currentNodeIndex: 0,
        applicantUserId: "finance-staff-1",
        frozenNodes: [
          {
            name: "财务主管",
            mode: "any",
            roleKeys: ["finance_director"],
            protocolVersion: 1,
            executionMode: "serial",
            approvedRoleKeys: []
          },
          {
            name: "董事长/总经理",
            mode: "any",
            roleKeys: ["chairman", "general_manager"],
            protocolVersion: 1,
            executionMode: "serial",
            approvedRoleKeys: []
          }
        ]
      })
    });
  });

  it("allows an initiating finance director to independently approve the supervisor node", async () => {
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const tx = addApprovalSignatureQueries({
      projectFinancingQuota: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue({
          id: "financing-quota-1",
          projectId: "project-1",
          amountCents: BigInt(5000000),
          reason: "阶段性垫资保障项目付款",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          attachmentFileSha256Snapshot: "b".repeat(64),
          requestedByUserId: "finance-director-1",
          requestedByRoleKey: "finance_director",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        }),
        update: jest.fn().mockResolvedValue({
          id: "financing-quota-1",
          projectId: "project-1",
          amountCents: BigInt(5000000),
          reason: "阶段性垫资保障项目付款",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          requestedByUserId: "finance-director-1",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        })
      },
      approvalInstance: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1",
          businessId: "financing-quota-1",
          applicantUserId: "finance-director-1",
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ],
          createdAt,
          updatedAt: createdAt
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_director" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    });
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);
    const quota = await tx.projectFinancingQuota.findFirst({});
    const approval = await tx.approvalInstance.findFirst({});
    const actionId = "22222222-2222-4222-8222-222222222221";

    const result = await service.reviewProjectFinancingQuota(
      "project-1",
      "financing-quota-1",
      "finance-director-1",
      {
        actionId,
        expectedLifecycleToken: financingQuotaLifecycleTokenForTest(quota, approval),
        decision: "approve",
        confirmationPassword: "current-password",
        selfReviewReason: "项目资金安排由本人发起并独立复核"
      }
    );

    expect(result).toEqual({
      kind: "applied",
      actionId,
      projectId: "project-1",
      quotaId: "financing-quota-1"
    });
    expect(tx.approvalInstance.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "approval-1" }),
      data: expect.objectContaining({
        currentNodeIndex: 1,
        status: "in_progress"
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        approvedRoleKey: "finance_director",
        signatureFileIdSnapshot: "signature-file-1",
        signatureSha256Snapshot: "a".repeat(64),
        signatureVersionIdSnapshot: "signature-version-1",
        metadata: expect.objectContaining({
          selfReview: true,
          selfReviewReason: "项目资金安排由本人发起并独立复核"
        })
      })
    });
  });

  it("freezes the reviewer signature when a financing quota is rejected", async () => {
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const tx = addApprovalSignatureQueries({
      projectFinancingQuota: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue({
          id: "financing-quota-1",
          projectId: "project-1",
          amountCents: 5_000_000n,
          reason: "阶段性垫资保障项目付款",
          validUntil: null,
          attachmentFileId: "file-1",
          attachmentFileSha256Snapshot: "b".repeat(64),
          requestedByUserId: "finance-staff-1",
          requestedByRoleKey: "finance_staff",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        }),
        update: jest.fn().mockResolvedValue({
          id: "financing-quota-1",
          projectId: "project-1",
          amountCents: 5_000_000n,
          reason: "阶段性垫资保障项目付款",
          validUntil: null,
          attachmentFileId: "file-1",
          requestedByUserId: "finance-staff-1",
          approvedByUserId: null,
          approvedAt: null,
          status: "rejected",
          createdAt,
          updatedAt: createdAt
        })
      },
      approvalInstance: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1",
          businessId: "financing-quota-1",
          applicantUserId: "finance-staff-1",
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ],
          createdAt,
          updatedAt: createdAt
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_director" }])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    });
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);
    const quota = await tx.projectFinancingQuota.findFirst({});
    const approval = await tx.approvalInstance.findFirst({});

    await service.reviewProjectFinancingQuota(
      "project-1",
      "financing-quota-1",
      "finance-director-1",
      {
        actionId: "22222222-2222-4222-8222-222222222222",
        expectedLifecycleToken: financingQuotaLifecycleTokenForTest(quota, approval),
        decision: "reject",
        confirmationPassword: "current-password",
        comment: "资金安排依据不足"
      }
    );

    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "reject",
        approvedRoleKey: "finance_director",
        signatureFileIdSnapshot: "signature-file-1",
        signatureSha256Snapshot: "a".repeat(64),
        signatureVersionIdSnapshot: "signature-version-1"
      })
    });
  });

  it("approves a project financing quota after final OR-sign", async () => {
    const createdAt = new Date("2026-07-02T01:00:00.000Z");
    const approvedAt = new Date("2026-07-02T02:00:00.000Z");
    const tx = addApprovalSignatureQueries({
      projectFinancingQuota: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue({
          id: "financing-quota-1",
          projectId: "project-1",
          amountCents: BigInt(5000000),
          reason: "阶段性垫资保障项目付款",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          attachmentFileSha256Snapshot: "b".repeat(64),
          requestedByUserId: "finance-staff-1",
          requestedByRoleKey: "finance_staff",
          approvedByUserId: null,
          approvedAt: null,
          status: "approval_pending",
          createdAt,
          updatedAt: createdAt
        }),
        update: jest.fn().mockResolvedValue({
          id: "financing-quota-1",
          projectId: "project-1",
          amountCents: BigInt(5000000),
          reason: "阶段性垫资保障项目付款",
          validUntil: new Date("2099-07-02T00:00:00.000Z"),
          attachmentFileId: "file-1",
          requestedByUserId: "project-manager-1",
          approvedByUserId: "chairman-1",
          approvedAt,
          status: "approved",
          createdAt,
          updatedAt: approvedAt
        })
      },
      approvalInstance: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1",
          businessId: "financing-quota-1",
          applicantUserId: "finance-staff-1",
          status: "in_progress",
          currentNodeIndex: 1,
          frozenNodes: [
            {
              name: "财务主管",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: ["finance_director"]
            },
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ],
          createdAt,
          updatedAt: createdAt
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "chairman" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    });
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);
    const quota = await tx.projectFinancingQuota.findFirst({});
    const approval = await tx.approvalInstance.findFirst({});
    const actionId = "22222222-2222-4222-8222-222222222223";

    const result = await service.reviewProjectFinancingQuota(
      "project-1",
      "financing-quota-1",
      "chairman-1",
      {
        actionId,
        expectedLifecycleToken: financingQuotaLifecycleTokenForTest(quota, approval),
        decision: "approve",
        confirmationPassword: "current-password",
        comment: "同意"
      }
    );

    expect(result).toEqual({
      kind: "applied",
      actionId,
      projectId: "project-1",
      quotaId: "financing-quota-1"
    });
    expect(tx.projectFinancingQuota.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "financing-quota-1" }),
      data: expect.objectContaining({
        status: "approved",
        approvedByUserId: "chairman-1",
        approvedAt: expect.any(Date)
      })
    });
    expect(tx.approvalInstance.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "approval-1" }),
      data: expect.objectContaining({
        currentNodeIndex: 2,
        status: "approved"
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        approvedRoleKey: "chairman",
        signatureFileIdSnapshot: "signature-file-1",
        signatureSha256Snapshot: "a".repeat(64),
        signatureVersionIdSnapshot: "signature-version-1"
      })
    });
  });

  it("rejects upstream settlement voucher uploaded by another user", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "other-user" })
      },
      projectUpstreamSettlement: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      service.recordUpstreamSettlement("project-1", "budget-1", {
        settledAt: "2026-07-02T00:00:00.000Z",
        reportedAmountCents: "35000000",
        approvedAmountCents: "30000000",
        approvingPartyName: "总包单位",
        periodLabel: "2026-06",
        voucherFileId: "file-1"
      } satisfies RecordProjectUpstreamSettlementDto)
    ).rejects.toThrow("只能使用本人上传的对上结算凭证");
    expect(tx.projectUpstreamSettlement.create).not.toHaveBeenCalled();
  });

  it("rejects owner contract file uploaded by another user", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "other-user" })
      },
      projectOwnerContract: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const service = new ProjectService(prisma as never);

    await expect(
      (service as never as {
        recordOwnerContract: (
          projectId: string,
          actorUserId: string,
          input: {
            ownerName: string;
            contractName: string;
            contractCode: string;
            signedAt: string;
            amountCents: string;
            taxRateBps: number;
            pricingMethod: string;
            paymentTermsSummary: string;
            retentionSummary: string;
            fileId: string;
          }
        ) => Promise<unknown>;
      }).recordOwnerContract("project-1", "contract-staff-1", {
        ownerName: "建设单位",
        contractName: "一期施工总承包合同",
        contractCode: "YZ-2026-001",
        signedAt: "2026-07-02T00:00:00.000Z",
        amountCents: "200000000",
        taxRateBps: 900,
        pricingMethod: "fixed_total",
        paymentTermsSummary: "按进度支付",
        retentionSummary: "3%质保金",
        fileId: "file-1"
      })
    ).rejects.toThrow("只能使用本人上传的业主主合同文件");
    expect(tx.projectOwnerContract.create).not.toHaveBeenCalled();
  });

  it("rejects project owner contract confirmation when it is not pending", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
      projectOwnerContract: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findUnique: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      (service as never as {
        confirmOwnerContract: (
          projectId: string,
          ownerContractId: string,
          actorUserId: string,
          input: { confirmationPassword: string }
        ) => Promise<unknown>;
      }).confirmOwnerContract("project-1", "owner-contract-1", "contract-director-1", {
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("当前业主主合同状态不可确认");
    expect(tx.projectOwnerContract.findUnique).not.toHaveBeenCalled();
  });

  it("does not audit project owner contract confirmation when the CAS update loses a race", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
      projectOwnerContract: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findUnique: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      (service as never as {
        confirmOwnerContract: (
          projectId: string,
          ownerContractId: string,
          actorUserId: string,
          input: { confirmationPassword: string }
        ) => Promise<unknown>;
      }).confirmOwnerContract("project-1", "owner-contract-1", "contract-director-1", {
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("当前业主主合同状态不可确认");
    expect(tx.projectOwnerContract.findUnique).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("rejects project proxy payment when linked settlement belongs to another project", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "finance-1" })
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({ id: "contract-1", projectId: "project-1" })
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectProxyPayment: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      service.recordProxyPayment("project-1", "finance-1", {
        paidAt: "2026-07-02T00:00:00.000Z",
        amountCents: "2000000",
        generalContractorName: "总包单位",
        paidTargetName: "材料供应商",
        paymentType: "material",
        voucherFileId: "file-1",
        confirmationPassword: "current-password",
        contractId: "contract-1",
        settlementId: "settlement-other"
      } satisfies RecordProjectProxyPaymentDto)
    ).rejects.toThrow("关联合同结算不属于当前项目，请重新选择");
    expect(tx.projectProxyPayment.create).not.toHaveBeenCalled();
  });

  it("rejects project proxy payment that exceeds linked settlement remaining payable amount", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "settlement-1" }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "finance-1" })
      },
      settlement: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            status: "effective"
          })
          .mockResolvedValueOnce({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            status: "effective",
            paidAmountCents: 4000000n,
            payableAmountCents: 5000000n
          }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            status: "effective",
            amountCents: 10000000n,
            paidAmountCents: 4000000n,
            paymentTermsVersionId: "terms-version-1"
          }
        ])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "terms-version-1",
            basis: "current_settlement",
            ratioBps: 10000,
            fixedAmountCents: null,
            dueDays: 0
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-1",
            confirmedAt: new Date("2026-06-01T00:00:00.000Z")
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: BigInt(500000) }]),
        create: jest.fn()
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      service.recordProxyPayment("project-1", "finance-1", {
        paidAt: "2026-07-02T00:00:00.000Z",
        amountCents: "2000000",
        generalContractorName: "总包单位",
        paidTargetName: "材料供应商",
        paymentType: "material",
        voucherFileId: "file-1",
        confirmationPassword: "current-password",
        settlementId: "settlement-1"
      } satisfies RecordProjectProxyPaymentDto)
    ).rejects.toThrow("本次总包代付超过结算剩余可付金额，当前最多可代付 5,000.00 元");
    expect(tx.projectProxyPayment.create).not.toHaveBeenCalled();
  });

  it("rejects project proxy payment that would overrun approved pending payment occupancy", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "settlement-1" }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "finance-1" })
      },
      settlement: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            status: "effective"
          })
          .mockResolvedValueOnce({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            status: "effective",
            paidAmountCents: 1000000n,
            payableAmountCents: 5000000n
          }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            status: "effective",
            amountCents: 10000000n,
            paidAmountCents: 1000000n,
            paymentTermsVersionId: "terms-version-1"
          }
        ])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "terms-version-1",
            basis: "current_settlement",
            ratioBps: 10000,
            fixedAmountCents: null,
            dueDays: 0
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-1",
            confirmedAt: new Date("2026-06-01T00:00:00.000Z")
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: BigInt(500000) }]),
        create: jest.fn()
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            status: "approved_pending_payment",
            requestedAmountCents: 3000000n,
            approvedAmountCents: 3000000n,
            paidAmountCents: 0n
          }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      service.recordProxyPayment("project-1", "finance-1", {
        paidAt: "2026-07-02T00:00:00.000Z",
        amountCents: "600000",
        generalContractorName: "总包单位",
        paidTargetName: "材料供应商",
        paymentType: "material",
        voucherFileId: "file-1",
        confirmationPassword: "current-password",
        settlementId: "settlement-1"
      } satisfies RecordProjectProxyPaymentDto)
    ).rejects.toThrow("本次总包代付超过结算剩余可付金额，当前最多可代付 5,000.00 元");
    expect(tx.projectProxyPayment.create).not.toHaveBeenCalled();
  });

  it("rejects project proxy payment above contract due payment capacity", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-20T00:00:00.000Z"));

    try {
      const findProxyPayments = jest.fn((args: { where?: { settlementId?: string; OR?: unknown } }) => {
        if (args.where?.OR) {
          return Promise.resolve([
            {
              amountCents: BigInt(3000000)
            }
          ]);
        }

        return Promise.resolve([]);
      });
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "settlement-1" }]),
        project: {
          findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
        },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "finance-1" })
      },
      settlement: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({
              id: "settlement-1",
              projectId: "project-1",
              contractId: "contract-1",
              status: "effective"
            })
            .mockResolvedValueOnce({
              id: "settlement-1",
              projectId: "project-1",
              contractId: "contract-1",
              status: "effective",
              paidAmountCents: 0n,
              payableAmountCents: 2000000n
            }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "settlement-1",
              status: "effective",
              amountCents: 5000000n,
              paidAmountCents: 0n,
              paymentTermsVersionId: "terms-version-1"
            }
          ])
        },
        paymentTermsStage: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentTermsVersionId: "terms-version-1",
              basis: "current_settlement",
              ratioBps: 8000,
              fixedAmountCents: null,
              dueDays: 0
            }
          ])
        },
        settlementArchiveFile: {
          findMany: jest.fn().mockResolvedValue([
            {
              settlementId: "settlement-1",
              confirmedAt: new Date("2026-06-01T00:00:00.000Z")
            }
          ])
        },
        projectProxyPayment: {
          findMany: findProxyPayments,
          create: jest.fn().mockResolvedValue({
            id: "proxy-payment-1",
            projectId: "project-1",
            paidAt: new Date("2026-07-02T00:00:00.000Z"),
            amountCents: BigInt(1200000),
            generalContractorName: "总包单位",
            paidTargetName: "材料供应商",
            paymentType: "material",
            voucherFileId: "file-1",
            recordedByUserId: "finance-1",
            contractId: "contract-1",
            settlementId: "settlement-1",
            voidedAt: null,
            createdAt: new Date("2026-07-02T01:00:00.000Z")
          })
        },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([])
        },
        auditLog: {
          create: jest.fn()
        }
      };
      const prisma = {
        $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
      };
      const auth = {
        confirmPassword: jest.fn().mockResolvedValue(undefined)
      };
      const service = new ProjectService(prisma as never, undefined, auth as never);

      await expect(
        service.recordProxyPayment("project-1", "finance-1", {
          paidAt: "2026-07-02T00:00:00.000Z",
          amountCents: "1200000",
          generalContractorName: "总包单位",
          paidTargetName: "材料供应商",
          paymentType: "material",
          voucherFileId: "file-1",
          confirmationPassword: "current-password",
          settlementId: "settlement-1"
        } satisfies RecordProjectProxyPaymentDto)
      ).rejects.toThrow("本次总包代付超过合同当前可代付金额，当前最多可代付 10,000.00 元");
      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.settlement.findMany.mock.invocationCallOrder[0]
      );
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        findProxyPayments.mock.invocationCallOrder[0]
      );
      expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            contractId: "contract-1",
            sourceType: { in: ["settlement", "contract_due"] }
          })
        })
      );
      expect(tx.projectProxyPayment.create).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("deducts paid contract advances from project proxy payment contract capacity", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-20T00:00:00.000Z"));

    try {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "settlement-1" }]),
        project: {
          findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
        },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "finance-1" })
        },
        settlement: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({
              id: "settlement-1",
              projectId: "project-1",
              contractId: "contract-1",
              status: "effective"
            })
            .mockResolvedValueOnce({
              id: "settlement-1",
              projectId: "project-1",
              contractId: "contract-1",
              status: "effective",
              paidAmountCents: 0n,
              payableAmountCents: 100000n
            }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "settlement-1",
              status: "effective",
              amountCents: 100000n,
              paidAmountCents: 0n,
              contractVersionId: "contract-version-1",
              isFinal: false,
              paymentTermsVersionId: "terms-version-1"
            }
          ])
        },
        paymentTermsStage: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentTermsVersionId: "terms-version-1",
              stageType: "progress",
              basis: "current_settlement",
              ratioBps: 8000,
              fixedAmountCents: null,
              triggerAnchor: "settlement_effective",
              dueDays: 0,
              advanceDeductionMode: null,
              advanceDeductionRatioBps: null,
              advanceDeductionStartRatioBps: null
            },
            {
              paymentTermsVersionId: "terms-version-1",
              stageType: "advance",
              basis: "contract_amount",
              ratioBps: 1000,
              fixedAmountCents: null,
              triggerAnchor: "contract_effective",
              dueDays: 0,
              advanceDeductionMode: "per_settlement_ratio",
              advanceDeductionRatioBps: 2000,
              advanceDeductionStartRatioBps: null
            }
          ])
        },
        settlementArchiveFile: {
          findMany: jest.fn().mockResolvedValue([
            {
              settlementId: "settlement-1",
              confirmedAt: new Date("2026-06-01T00:00:00.000Z")
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "contract-version-1",
              amountCents: 1000000n
            }
          ])
        },
        projectProxyPayment: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn()
        },
        paymentRequest: {
          findMany: jest.fn((args: { where?: { sourceType?: string } }) => {
            if (args.where?.sourceType === "contract_advance") {
              return Promise.resolve([
                {
                  paymentTermsVersionId: "terms-version-1",
                  status: "paid",
                  requestedAmountCents: 20000n,
                  approvedAmountCents: 20000n,
                  paidAmountCents: 20000n
                }
              ]);
            }

            return Promise.resolve([]);
          })
        },
        auditLog: {
          create: jest.fn()
        }
      };
      const prisma = {
        $transaction: jest.fn(async (callback) => callback(addAffiliateSubjectTables(tx)))
      };
      const auth = {
        confirmPassword: jest.fn().mockResolvedValue(undefined)
      };
      const service = new ProjectService(prisma as never, undefined, auth as never);

      await expect(
        service.recordProxyPayment("project-1", "finance-1", {
          paidAt: "2026-07-02T00:00:00.000Z",
          amountCents: "61000",
          generalContractorName: "总包单位",
          paidTargetName: "材料供应商",
          paymentType: "material",
          voucherFileId: "file-1",
          confirmationPassword: "current-password",
          settlementId: "settlement-1"
        } satisfies RecordProjectProxyPaymentDto)
      ).rejects.toThrow("本次总包代付超过合同当前可代付金额，当前最多可代付 600.00 元");
      expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            contractId: "contract-1",
            sourceType: "contract_advance",
            paymentTermsVersionId: { in: ["terms-version-1"] },
            paidAmountCents: { gt: 0 }
          })
        })
      );
      expect(tx.projectProxyPayment.create).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  describe("#668 getOperatingFundsOverview V2 metrics and full active contracts drilldown", () => {
    const cutoffAt = new Date("2026-12-10T15:59:59.999Z");
    const readAt = new Date("2026-12-10T05:00:00.000Z");

    function baseAggregate(overrides: Record<string, unknown> = {}) {
      return {
        schema: "operating_projection/V2",
        numericProtocolVersion: 2,
        scope: { label: "单项目口径", projectCount: 1 },
        asOf: {
          businessDate: "2026-12-10",
          readAt: readAt.toISOString(),
          retroactiveFactCount: 0
        },
        integrity: { statusLabel: "已确认收支及资金金额完整", moneyComplete: true, notices: [] },
        commitments: {
          contractCommitmentCents: null,
          contractCommitmentYuan: null,
          knownContractCommitmentYuan: "625000.5000",
          unknownContractCommitmentCount: 1
        },
        relationshipTotals: [
          {
            relationship: "inside",
            label: "表内（我方签约）",
            contractCommitmentCents: null,
            contractCommitmentYuan: "100000.0000",
            knownContractCommitmentYuan: "100000.0000",
            unknownContractCommitmentCount: 0
          },
          {
            relationship: "outside",
            label: "表外（施工企业签约）",
            contractCommitmentCents: null,
            contractCommitmentYuan: "25000.5000",
            knownContractCommitmentYuan: "25000.5000",
            unknownContractCommitmentCount: 0
          },
          {
            relationship: "upward",
            label: "对上（施工企业—我方）",
            contractCommitmentCents: null,
            contractCommitmentYuan: null,
            knownContractCommitmentYuan: "500000.0000",
            unknownContractCommitmentCount: 1
          }
        ],
        operating: {
          confirmedIncomeCents: "0",
          confirmedIncomeYuan: "0.0000",
          confirmedCostCents: "16000",
          confirmedCostYuan: "160.0000",
          receivableCents: "0",
          payableCents: "0"
        },
        actualFunds: {
          confirmedProjectInflowsCents: "0",
          confirmedProjectOutflowsCents: "0",
          constructionEnterprisePaidCents: "0",
          projectExternalPaidCents: "0"
        },
        restrictions: { openUncoveredReconciliationCents: "0" },
        profitAndLoss: {
          currentOperatingProfitCents: "-16000",
          currentOperatingProfitYuan: "-160.0000"
        },
        distribution: { cashCeilingCents: "0" },
        evidence: { gapFactCount: 0 },
        sources: [],
        contractDrilldown: [],
        ...overrides
      };
    }

    function baseTx(overrides: Record<string, unknown> = {}) {
      return {
        $queryRaw: jest.fn().mockResolvedValue([]),
        project: {
          findFirst: jest.fn().mockResolvedValue({
            id: "project-1",
            code: "JG-668",
            name: "测试经营总览项目"
          })
        },
        projectUpstreamFundFact: {
          count: jest.fn().mockResolvedValue(0),
          findMany: jest.fn().mockResolvedValue([])
        },
        projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
        contract: {
          count: jest.fn().mockResolvedValue(0),
          findMany: jest.fn().mockResolvedValue([])
        },
        settlement: { count: jest.fn().mockResolvedValue(0) },
        paymentRequest: {
          count: jest.fn().mockResolvedValue(0),
          findMany: jest.fn().mockResolvedValue([])
        },
        ...overrides
      };
    }

    it("computes V2 downstream commitment totals from inside + outside strictly excluding upward", async () => {
      const tx = baseTx();
      const aggregate = baseAggregate();
      const projection = {
        readProjectCompatibilitySnapshot: jest.fn().mockImplementation(
          async (_actorUserId, _input, readAdditional) => ({
            projection: aggregate,
            additional: await readAdditional(tx, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
            canExportDetail: true
          })
        )
      };
      const service = new ProjectService(tx as never, undefined, undefined, undefined, undefined, projection as never);

      const result = await service.getOperatingFundsOverview("project-1", "finance-1");

      expect(result.business).toEqual(expect.objectContaining({
        effectiveContractAmountCents: "12500050",
        effectiveContractAmountYuan: "125000.5000",
        knownEffectiveContractAmountYuan: "125000.5000",
        unknownContractCount: 0,
        upwardContractAmountYuan: null,
        upwardKnownContractAmountYuan: "500000.0000",
        upwardUnknownContractCount: 1,
        effectiveSettlementAmountCents: null
      }));
    });

    it("returns null effectiveContractAmountYuan/Cents when uncapped downstream contracts exist and handles sub-cent 4-decimal precision", async () => {
      const tx = baseTx();
      const uncappedAggregate = baseAggregate({
        relationshipTotals: [
          {
            relationship: "inside",
            label: "表内（我方签约）",
            contractCommitmentCents: null,
            contractCommitmentYuan: null,
            knownContractCommitmentYuan: "100000.1234",
            unknownContractCommitmentCount: 1
          },
          {
            relationship: "outside",
            label: "表外（施工企业签约）",
            contractCommitmentCents: null,
            contractCommitmentYuan: null,
            knownContractCommitmentYuan: "25000.0000",
            unknownContractCommitmentCount: 1
          }
        ]
      });
      const projection = {
        readProjectCompatibilitySnapshot: jest.fn()
          .mockImplementationOnce(async (_actorUserId, _input, readAdditional) => ({
            projection: uncappedAggregate,
            additional: await readAdditional(tx, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
            canExportDetail: true
          }))
          .mockImplementationOnce(async (_actorUserId, _input, readAdditional) => ({
            projection: baseAggregate({
              relationshipTotals: [
                {
                  relationship: "inside",
                  label: "表内（我方签约）",
                  contractCommitmentCents: null,
                  contractCommitmentYuan: "100.1234",
                  knownContractCommitmentYuan: "100.1234",
                  unknownContractCommitmentCount: 0
                }
              ]
            }),
            additional: await readAdditional(tx, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
            canExportDetail: true
          }))
      };
      const service = new ProjectService(tx as never, undefined, undefined, undefined, undefined, projection as never);

      const uncappedResult = await service.getOperatingFundsOverview("project-1", "finance-1");
      expect(uncappedResult.business).toEqual(expect.objectContaining({
        effectiveContractAmountCents: null,
        effectiveContractAmountYuan: null,
        knownEffectiveContractAmountYuan: "125000.1234",
        unknownContractCount: 2,
        upwardContractAmountYuan: "0.0000",
        upwardKnownContractAmountYuan: "0.0000",
        upwardUnknownContractCount: 0
      }));

      const subCentResult = await service.getOperatingFundsOverview("project-1", "finance-1");
      expect(subCentResult.business).toEqual(expect.objectContaining({
        effectiveContractAmountCents: null,
        effectiveContractAmountYuan: "100.1234",
        knownEffectiveContractAmountYuan: "100.1234",
        unknownContractCount: 0
      }));
    });

    it("enriches full active contracts drilldown, excludes bridged change supplement carriers, separates upward, and sums downstream effectiveSettlementAmountCents", async () => {
      const executeRawUnsafe = jest.fn().mockResolvedValue(0);
      const queryRaw = jest.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = Array.isArray(strings) ? strings.join("") : String(strings);
        if (sql.includes("jg_list_contract_signed_changes_v1")) {
          return [
            {
              contractId: "c-zero",
              baseVersionId: "v-zero",
              status: "approved",
              amountDeltaYuan: "5000.0000",
              reviewedAt: new Date("2026-12-01T00:00:00.000Z")
            }
          ];
        }
        return [];
      });
      const signedChangeFindMany = jest.fn().mockResolvedValue([]);
      const contractTakeoverFindMany = jest.fn().mockResolvedValue([
        {
          id: "to-adv",
          contractId: "c-adv",
          contractVersionId: "v-adv",
          historicalSettledCents: 10000n,
          historicalPaidCents: 10000n,
          historicalAdvancePaidCents: 5000n,
          historicalAdvanceDeductedCents: 0n
        },
        {
          id: "to-generic",
          contractId: "c-generic",
          contractVersionId: "v-generic",
          historicalSettledCents: 0n,
          historicalPaidCents: 6000n,
          historicalAdvancePaidCents: 0n,
          historicalAdvanceDeductedCents: 0n
        },
        {
          id: "to-upward",
          contractId: "c-upward",
          contractVersionId: "v-upward",
          historicalSettledCents: 80000n,
          historicalPaidCents: 30000n,
          historicalAdvancePaidCents: 0n,
          historicalAdvanceDeductedCents: 0n
        }
      ]);
      const tx = baseTx({
        $executeRawUnsafe: executeRawUnsafe,
        $queryRaw: queryRaw,
        contract: {
          count: jest.fn().mockResolvedValue(5),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-zero",
              code: "HT-001",
              name: "零结算表内主材合同",
              counterparty: "甲材料公司",
              source: "system",
              contractTypeKey: "material_purchase"
            },
            {
              id: "c-carrier",
              code: "BG-001",
              name: "已归并补充协议载体",
              counterparty: "甲材料公司",
              source: "system",
              contractTypeKey: "change_supplement"
            },
            {
              id: "c-adv",
              code: "HT-002",
              name: "劳务历史接管含预付",
              counterparty: "乙劳务公司",
              source: "historical_takeover",
              contractTypeKey: "labor_subcontract"
            },
            {
              id: "c-generic",
              code: "HT-003",
              name: "通用咨询历史合同",
              counterparty: "丙咨询公司",
              source: "historical_takeover",
              contractTypeKey: "generic"
            },
            {
              id: "c-upward",
              code: "DS-001",
              name: "对上历史接管合同",
              counterparty: "我方参与公司",
              source: "historical_takeover",
              contractTypeKey: "professional_subcontract"
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-zero",
              contractId: "c-zero",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              amountLimitType: "capped",
              numericProtocolVersion: 2,
              amountCents: 0n,
              amountYuan: { toFixed: () => "100000.0000", toString: () => "100000" },
              draftData: {}
            },
            {
              id: "v-carrier",
              contractId: "c-carrier",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              amountLimitType: "capped",
              numericProtocolVersion: 2,
              amountCents: 0n,
              amountYuan: "5000.0000",
              draftData: {
                simpleOriginalContractConvergence: {
                  originalContractId: "c-zero",
                  signedChangeId: "sc-1"
                }
              }
            },
            {
              id: "v-adv",
              contractId: "c-adv",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "affiliate",
              amountLimitType: "capped",
              numericProtocolVersion: 1,
              amountCents: 50000n,
              amountYuan: null,
              draftData: {}
            },
            {
              id: "v-generic",
              contractId: "c-generic",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              amountLimitType: "unlimited",
              numericProtocolVersion: 2,
              amountCents: 0n,
              amountYuan: null,
              draftData: {}
            },
            {
              id: "v-upward",
              contractId: "c-upward",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "upward",
              amountLimitType: "capped",
              numericProtocolVersion: 2,
              amountCents: 0n,
              amountYuan: "500000.0000",
              draftData: {}
            }
          ])
        },
        contractSignedChange: {
          findMany: signedChangeFindMany
        },
        contractTakeover: {
          findMany: contractTakeoverFindMany
        },
        contractTakeoverBalanceAccount: {
          findMany: jest.fn().mockResolvedValue([
            { takeoverId: "to-adv", balanceCents: 4000n }
          ])
        },
        settlement: {
          count: jest.fn().mockResolvedValue(2),
          findMany: jest.fn().mockResolvedValue([
            { contractId: "c-upward", amountCents: 10000n }
          ])
        },
        projectAffiliateCompanyContract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cc-upward",
              contractReference: "DS-002",
              contractName: "对上补录合同",
              companyEntityNameSnapshot: "我方二公司",
              amountNature: "fixed",
              amountCents: 200000n,
              sourceMode: "post_sign_record",
              approvalApplicationId: null
            }
          ])
        },
        upwardContractAmountRevision: {
          findMany: jest.fn().mockResolvedValue([
            {
              contractId: "cc-upward",
              amountNature: "fixed",
              amountCents: 250000n
            }
          ])
        },
        projectAffiliateSettlementFact: {
          findMany: jest.fn().mockImplementation(async (args?: { where?: { affiliateCompanyContractId?: unknown } }) => {
            if (args?.where?.affiliateCompanyContractId) {
              return [
                { affiliateCompanyContractId: "cc-upward", amountCents: 20000n, effectDirection: "increase" }
              ];
            }
            return [];
          })
        },
        projectUpstreamFundFact: {
          count: jest.fn().mockResolvedValue(0),
          findMany: jest.fn().mockImplementation(async (args?: { where?: { affiliateCompanyContractId?: unknown } }) => {
            if (args?.where?.affiliateCompanyContractId) {
              return [
                { affiliateCompanyContractId: "cc-upward", amountCents: 5000n, effectDirection: "increase" }
              ];
            }
            return [];
          })
        }
      });

      const aggregate = baseAggregate({
        contractDrilldown: [
          { contractKey: "c-adv", settledCents: "10000", paidCents: "10000", unpaidCents: "0" }
        ]
      });
      const projection = {
        readProjectCompatibilitySnapshot: jest.fn().mockImplementation(
          async (_actorUserId, _input, readAdditional) => ({
            projection: aggregate,
            additional: await readAdditional(tx, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
            canExportDetail: true
          })
        )
      };
      const service = new ProjectService(tx as never, undefined, undefined, undefined, undefined, projection as never);

      const result = await service.getOperatingFundsOverview("project-1", "finance-1");

      // Bridged change supplement carrier excluded; downstream sorted before upward
      expect(result.contractDrilldown.map((r) => r.contractKey)).toEqual([
        "c-zero",
        "c-adv",
        "c-generic",
        "c-upward",
        "cc-upward"
      ]);
      expect(result.contractDrilldown.find((r) => r.contractKey === "c-carrier")).toBeUndefined();
      expect(result.contractDrilldown.find((r) => r.contractKey === "c-zero")).toMatchObject({
        contractKindLabel: "表内合同",
        contractRelationship: "inside",
        isInternalUpward: false,
        amountNature: "fixed",
        contractAmountYuan: "105000.0000",
        settledCents: "0",
        paidCents: "0",
        unpaidCents: "0"
      });
      expect(result.contractDrilldown.find((r) => r.contractKey === "c-adv")).toMatchObject({
        contractKindLabel: "表外合同",
        contractRelationship: "outside",
        settledCents: "10000",
        paidCents: "15000",
        unpaidCents: "0",
        historicalAdvanceBalanceCents: "4000",
        historicalDirectCostCents: "0"
      });
      expect(result.contractDrilldown.find((r) => r.contractKey === "c-generic")).toMatchObject({
        contractKindLabel: "表内合同",
        amountNature: "uncapped",
        contractAmountYuan: null,
        settledCents: "0",
        paidCents: "6000",
        unpaidCents: "0",
        historicalAdvanceBalanceCents: "0",
        historicalDirectCostCents: "6000"
      });
      expect(result.contractDrilldown.find((r) => r.contractKey === "c-upward")).toMatchObject({
        contractKindLabel: "对上合同",
        contractRelationship: "upward",
        isInternalUpward: true,
        settledCents: "90000",
        paidCents: "30000",
        unpaidCents: "60000"
      });
      expect(result.contractDrilldown.find((r) => r.contractKey === "cc-upward")).toMatchObject({
        contractKindLabel: "对上合同",
        contractRelationship: "upward",
        isInternalUpward: true,
        contractAmountYuan: "2500.0000",
        settledCents: "20000",
        paidCents: "5000",
        unpaidCents: "15000"
      });
      // effectiveSettlementAmountCents sums ONLY downstream projection rows (c-adv = 10000), excluding upward
      expect(result.business.effectiveSettlementAmountCents).toBe("10000");
      // RPC-first: never touches direct ContractSignedChange table when RPC succeeds, avoiding 42501 under jiangkong_runtime
      expect(signedChangeFindMany).not.toHaveBeenCalled();
      expect(executeRawUnsafe).toHaveBeenNthCalledWith(1, "SAVEPOINT jg_read_signed_changes_v1");
      expect(executeRawUnsafe).toHaveBeenNthCalledWith(2, "RELEASE SAVEPOINT jg_read_signed_changes_v1");
      // Only activated confirmed takeovers enter drilldown balances
      expect(contractTakeoverFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            takeoverStatus: "confirmed",
            activatedAt: { not: null }
          })
        })
      );
    });

    it("falls back to direct ContractSignedChange table only on 42883 inside SAVEPOINT and rethrows 42501", async () => {
      const executeRawUnsafe = jest.fn().mockResolvedValue(0);
      const signedChangeFindMany = jest.fn().mockResolvedValue([
        {
          contractId: "c-1",
          baseVersionId: "v-1",
          status: "approved",
          amountDeltaYuan: "1500.2500",
          reviewedAt: new Date("2026-12-01T00:00:00.000Z")
        }
      ]);
      const queryRaw42883 = jest.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = Array.isArray(strings) ? strings.join("") : String(strings);
        if (sql.includes("jg_list_contract_signed_changes_v1")) {
          const err = new Error("function public.jg_list_contract_signed_changes_v1 does not exist");
          Object.assign(err, { code: "P2010", meta: { code: "42883" } });
          throw err;
        }
        return [];
      });
      const makeTx = ($queryRaw: jest.Mock | undefined) =>
        baseTx({
          ...($queryRaw ? { $queryRaw } : { $queryRaw: undefined }),
          $executeRawUnsafe: executeRawUnsafe,
          contract: {
            count: jest.fn().mockResolvedValue(1),
            findMany: jest.fn().mockResolvedValue([
              {
                id: "c-1",
                code: "HT-1",
                name: "补充协议回退测试合同",
                counterparty: "供应方",
                source: "system",
                contractTypeKey: "material_purchase"
              }
            ])
          },
          contractVersion: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "v-1",
                contractId: "c-1",
                versionNo: 1,
                status: "effective",
                signingSubjectType: "our_company",
                amountLimitType: "capped",
                numericProtocolVersion: 2,
                amountCents: 0n,
                amountYuan: "10000.0000",
                draftData: {}
              }
            ])
          },
          contractSignedChange: { findMany: signedChangeFindMany }
        });

      const tx42883 = makeTx(queryRaw42883);
      const projection42883 = {
        readProjectCompatibilitySnapshot: jest.fn().mockImplementation(
          async (_actorUserId, _input, readAdditional) => ({
            projection: baseAggregate(),
            additional: await readAdditional(tx42883, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
            canExportDetail: true
          })
        )
      };
      const service42883 = new ProjectService(tx42883 as never, undefined, undefined, undefined, undefined, projection42883 as never);
      const fallbackResult = await service42883.getOperatingFundsOverview("project-1", "finance-1");

      expect(fallbackResult.contractDrilldown[0]).toMatchObject({
        contractKey: "c-1",
        contractAmountYuan: "11500.2500"
      });
      expect(executeRawUnsafe).toHaveBeenNthCalledWith(1, "SAVEPOINT jg_read_signed_changes_v1");
      expect(executeRawUnsafe).toHaveBeenNthCalledWith(2, "ROLLBACK TO SAVEPOINT jg_read_signed_changes_v1");
      expect(executeRawUnsafe).toHaveBeenNthCalledWith(3, "RELEASE SAVEPOINT jg_read_signed_changes_v1");
      expect(signedChangeFindMany).toHaveBeenCalledTimes(1);

      // 42501 permission error must NOT fall back and must propagate after rolling back savepoint
      executeRawUnsafe.mockClear();
      signedChangeFindMany.mockClear();
      const queryRaw42501 = jest.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = Array.isArray(strings) ? strings.join("") : String(strings);
        if (sql.includes("jg_list_contract_signed_changes_v1")) {
          const err = new Error("permission denied (42501)");
          Object.assign(err, { code: "P2010", meta: { code: "42501" } });
          throw err;
        }
        return [];
      });
      const tx42501 = makeTx(queryRaw42501);
      const projection42501 = {
        readProjectCompatibilitySnapshot: jest.fn().mockImplementation(
          async (_actorUserId, _input, readAdditional) => ({
            projection: baseAggregate(),
            additional: await readAdditional(tx42501, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
            canExportDetail: true
          })
        )
      };
      const service42501 = new ProjectService(tx42501 as never, undefined, undefined, undefined, undefined, projection42501 as never);
      await expect(service42501.getOperatingFundsOverview("project-1", "finance-1")).rejects.toThrow("42501");
      expect(executeRawUnsafe).toHaveBeenNthCalledWith(1, "SAVEPOINT jg_read_signed_changes_v1");
      expect(executeRawUnsafe).toHaveBeenNthCalledWith(2, "ROLLBACK TO SAVEPOINT jg_read_signed_changes_v1");
      expect(executeRawUnsafe).toHaveBeenNthCalledWith(3, "RELEASE SAVEPOINT jg_read_signed_changes_v1");
      expect(signedChangeFindMany).not.toHaveBeenCalled();

      // Minimal mock without $queryRaw falls back cleanly to direct findMany
      executeRawUnsafe.mockClear();
      signedChangeFindMany.mockClear();
      const txNoRaw = makeTx(undefined);
      const projectionNoRaw = {
        readProjectCompatibilitySnapshot: jest.fn().mockImplementation(
          async (_actorUserId, _input, readAdditional) => ({
            projection: baseAggregate(),
            additional: await readAdditional(txNoRaw, ["project-1"], { moneyComplete: false, cutoffAt, readAt }),
            canExportDetail: true
          })
        )
      };
      const serviceNoRaw = new ProjectService(txNoRaw as never, undefined, undefined, undefined, undefined, projectionNoRaw as never);
      const noRawResult = await serviceNoRaw.getOperatingFundsOverview("project-1", "finance-1");
      expect(noRawResult.contractDrilldown[0]).toMatchObject({
        contractKey: "c-1",
        contractAmountYuan: "11500.2500"
      });
      expect(signedChangeFindMany).toHaveBeenCalledTimes(1);
    });

    it("returns null effectiveSettlementAmountCents when any downstream settlement is uncertain and survives minimal Prisma mocks without optional delegates", async () => {
      const tx = baseTx({
        contract: {
          count: jest.fn().mockResolvedValue(1),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-1",
              code: "HT-1",
              name: "极简模拟合同",
              counterparty: "供应方",
              source: "system",
              contractTypeKey: "material_purchase"
            }
          ])
        }
      });
      const aggregate = baseAggregate({
        contractDrilldown: [
          { contractKey: "c-1", settledCents: null, paidCents: "1000", unpaidCents: null }
        ]
      });
      const projection = {
        readProjectCompatibilitySnapshot: jest.fn().mockImplementation(
          async (_actorUserId, _input, readAdditional) => ({
            projection: aggregate,
            additional: await readAdditional(tx, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
            canExportDetail: true
          })
        )
      };
      const service = new ProjectService(tx as never, undefined, undefined, undefined, undefined, projection as never);

      const result = await service.getOperatingFundsOverview("project-1", "finance-1");

      expect(result.business.effectiveSettlementAmountCents).toBeNull();
      expect(result.contractDrilldown).toHaveLength(1);
      expect(result.contractDrilldown[0]).toMatchObject({
        contractKey: "c-1",
        settledCents: null,
        paidCents: "1000",
        unpaidCents: null
      });
    });

    it("classifies production-valid legacy historical upward takeovers (isHistoricalUpwardDraft with non-upward signingSubjectType) as upward", async () => {
      const settlementFindMany = jest.fn().mockResolvedValue([
        { contractId: "c-legacy-upward", amountCents: 15000n }
      ]);
      const tx = baseTx({
        contract: {
          count: jest.fn().mockResolvedValue(2),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-legacy-upward",
              code: "AA-UP-1",
              name: "生产合规旧对上接管合同",
              counterparty: "施工企业甲",
              source: "historical_takeover",
              contractTypeKey: "professional_subcontract"
            },
            {
              id: "c-down-1",
              code: "ZZ-DN-1",
              name: "下游表内合同",
              counterparty: "下游乙",
              source: "system",
              contractTypeKey: "labor_subcontract"
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-legacy-upward",
              contractId: "c-legacy-upward",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              amountLimitType: "capped",
              numericProtocolVersion: 1,
              amountCents: 400000n,
              amountYuan: null,
              draftData: {
                historicalTakeover: true,
                relationship: "upward",
                historicalUpwardAuthority: {
                  companyEntityId: "company-1",
                  companyEntityVersionId: "company-v1",
                  companyName: "我方参与公司",
                  affiliate: {
                    assignmentId: "aff-1",
                    businessPartyVersionId: "bp-v1",
                    name: "施工企业甲"
                  }
                }
              }
            },
            {
              id: "v-down-1",
              contractId: "c-down-1",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              amountLimitType: "capped",
              numericProtocolVersion: 1,
              amountCents: 100000n,
              amountYuan: null,
              draftData: {}
            }
          ])
        },
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "to-legacy-upward",
              contractId: "c-legacy-upward",
              contractVersionId: "v-legacy-upward",
              historicalSettledCents: 60000n,
              historicalPaidCents: 20000n,
              historicalAdvancePaidCents: 0n,
              historicalAdvanceDeductedCents: 0n
            }
          ])
        },
        settlement: {
          count: jest.fn().mockResolvedValue(2),
          findMany: settlementFindMany
        }
      });
      const aggregate = baseAggregate({
        contractDrilldown: [
          { contractKey: "c-down-1", settledCents: "30000", paidCents: "10000", unpaidCents: "20000" }
        ]
      });
      const projection = {
        readProjectCompatibilitySnapshot: jest.fn().mockImplementation(
          async (_actorUserId, _input, readAdditional) => ({
            projection: aggregate,
            additional: await readAdditional(tx, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
            canExportDetail: true
          })
        )
      };
      const service = new ProjectService(tx as never, undefined, undefined, undefined, undefined, projection as never);

      const result = await service.getOperatingFundsOverview("project-1", "finance-1");

      expect(result.contractDrilldown.map((row) => row.contractKey)).toEqual([
        "c-down-1",
        "c-legacy-upward"
      ]);
      expect(result.contractDrilldown[1]).toMatchObject({
        contractKey: "c-legacy-upward",
        contractKindLabel: "对上合同",
        contractRelationship: "upward",
        isInternalUpward: true,
        settledCents: "75000",
        paidCents: "20000",
        unpaidCents: "55000"
      });
      expect(settlementFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            contractId: { in: ["c-legacy-upward"] }
          })
        })
      );
      expect(result.business.effectiveSettlementAmountCents).toBe("30000");
    });

    it("aggregates confirmed affiliate_remittance_to_company net receipts into Contract-based upward drilldown paidCents", async () => {
      const tx = baseTx({
        contract: {
          count: jest.fn().mockResolvedValue(1),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-legacy-upward",
              code: "AA-UP-1",
              name: "历史接管对上合同",
              counterparty: "施工企业甲",
              source: "historical_takeover",
              contractTypeKey: "material_purchase"
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-legacy-upward",
              contractId: "c-legacy-upward",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              amountLimitType: "capped",
              numericProtocolVersion: 1,
              amountCents: 400000n,
              amountYuan: null,
              draftData: {
                historicalTakeover: true,
                relationship: "upward",
                historicalUpwardAuthority: {
                  companyEntityId: "company-1",
                  companyEntityVersionId: "company-v1",
                  companyName: "我方参与公司",
                  affiliate: {
                    assignmentId: "aff-1",
                    businessPartyVersionId: "bp-v1",
                    name: "施工企业甲"
                  }
                }
              }
            }
          ])
        },
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "to-legacy-upward",
              contractId: "c-legacy-upward",
              contractVersionId: "v-legacy-upward",
              historicalSettledCents: 60000n,
              historicalPaidCents: 20000n,
              historicalAdvancePaidCents: 0n,
              historicalAdvanceDeductedCents: 0n
            }
          ])
        },
        settlement: {
          count: jest.fn().mockResolvedValue(1),
          findMany: jest.fn().mockResolvedValue([])
        },
        projectUpstreamFundFact: {
          count: jest.fn().mockResolvedValue(0),
          findMany: jest.fn().mockImplementation(async (args?: { where?: { affiliateCompanyContractId?: unknown } }) => {
            if (args?.where?.affiliateCompanyContractId) {
              return [
                { affiliateCompanyContractId: "c-legacy-upward", amountCents: 18000n, effectDirection: "increase" },
                { affiliateCompanyContractId: "c-legacy-upward", amountCents: 3000n, effectDirection: "decrease" }
              ];
            }
            return [];
          })
        }
      });
      const projection = {
        readProjectCompatibilitySnapshot: jest.fn().mockImplementation(
          async (_actorUserId, _input, readAdditional) => ({
            projection: baseAggregate({ contractDrilldown: [] }),
            additional: await readAdditional(tx, ["project-1"], { moneyComplete: true, cutoffAt, readAt }),
            canExportDetail: true
          })
        )
      };
      const service = new ProjectService(tx as never, undefined, undefined, undefined, undefined, projection as never);

      const result = await service.getOperatingFundsOverview("project-1", "finance-1");

      // historicalSettled=60000; historicalPaid=20000 + net extraUpwardReceived=(18000-3000)=15000 => paid=35000, unpaid=25000
      expect(result.contractDrilldown).toEqual([
        expect.objectContaining({
          contractKey: "c-legacy-upward",
          isInternalUpward: true,
          settledCents: "60000",
          paidCents: "35000",
          unpaidCents: "25000"
        })
      ]);
    });
  });

});
