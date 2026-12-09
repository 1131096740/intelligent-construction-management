import { ForbiddenException } from "@nestjs/common";

import { WageStatementService } from "./wage-statement.service";

describe("WageStatementService aggregate reads", () => {
  function setup() {
    const currentVersion = {
      id: "version-1",
      revision: 1,
      status: "submitted",
      reviewDisposition: null,
      reviewReturnedAt: null,
      updatedAt: new Date("2026-08-31T09:00:00.000Z"),
      sourceVersion: {
        externalReference: "PAYROLL-2026-08",
        sourceVersion: "v1"
      },
      personLines: [
        {
          employeeId: "employee-secret",
          approvedAmountCents: 100000n,
          positionCategorySnapshot: { category: "project_manager" },
          projectAllocations: [{ id: "allocation-1", projectId: "project-1", amountCents: 100000n }]
        },
        {
          employeeId: "employee-other",
          approvedAmountCents: 90000n,
          positionCategorySnapshot: { category: "project_manager" },
          projectAllocations: [{ id: "allocation-2", projectId: "project-2", amountCents: 90000n }]
        }
      ]
    };
    const statement = {
      id: "statement-1",
      employmentCompanyId: "company-1",
      wageMonth: "2026-08",
      currentRevision: 1,
      updatedAt: new Date("2026-08-31T10:00:00.000Z"),
      versions: [currentVersion]
    };
    const queryRaw = jest.fn().mockResolvedValue([{
      statementVersionId: "version-1",
      personLineCount: 2n,
      positionCategoryCount: 1n,
      projectAllocationCount: 2n
    }]);
    const wageStatement = {
      findMany: jest.fn().mockResolvedValue([statement]),
      count: jest.fn().mockResolvedValue(1),
      findUnique: jest.fn().mockResolvedValue(statement)
    };
    const companyEntity = {
      findMany: jest.fn().mockResolvedValue([{ id: "company-1", name: "甲公司" }])
    };
    const transactionClient = {
      $queryRaw: queryRaw,
      wageStatement,
      companyEntity,
      auditLog: { create: jest.fn().mockResolvedValue({ id: "audit-1" }) }
    };
    const prisma = {
      $transaction: jest.fn((work: (client: typeof transactionClient) => unknown) => work(transactionClient)),
      $queryRaw: queryRaw,
      wageStatement,
      companyEntity
    };
    const roles = {
      resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_accountant"]),
      resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_accountant"])
    };
    const audit = { record: jest.fn().mockResolvedValue({ id: "audit-1" }) };
    return {
      service: new WageStatementService(prisma as never, roles as never, audit as never),
      prisma,
      roles,
      audit
    };
  }

  it("returns only non-sensitive company-month aggregates to an authorized global finance user", async () => {
    const { service } = setup();

    const result = await service.listWorkbench("finance-user");

    expect(result).toEqual({
      capabilities: {
        canPrepare: false,
        canSubmit: false,
        canReturn: false,
        canConfirm: false,
        canReadSensitive: true,
        canDownloadSensitive: true,
        canExportSensitive: true
      },
      page: 1,
      pageSize: 20,
      total: 1,
      totalPages: 1,
      items: [{
        statementId: "statement-1",
        employmentCompanyName: "甲公司",
        wageMonth: "2026-08",
        status: "submitted",
        statusLabel: "待确认",
        revision: 1,
        sourceLabel: "外部批准工资资料 PAYROLL-2026-08（v1）",
        personLineCount: 2,
        positionCategoryCount: 1,
        projectAllocationCount: 2,
        latestReviewReturn: null,
        updatedAt: "2026-08-31T10:00:00.000Z"
      }]
    });
    expect(JSON.stringify(result)).not.toContain("employee-secret");
    expect(JSON.stringify(result)).not.toContain("100000");
    expect(JSON.stringify(result)).not.toContain("allocation-1");
  });

  it("bounds the workbench query with validated pagination and returns page metadata", async () => {
    const { service, prisma } = setup();
    prisma.wageStatement.count.mockResolvedValue(31);

    const result = await service.listWorkbench("finance-user", { page: 2, pageSize: 20 } as never);

    expect(prisma.wageStatement.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 20, take: 20 }));
    expect(prisma.wageStatement.findMany.mock.calls[0]![0].select.versions).toEqual(expect.objectContaining({
      orderBy: { revision: "desc" },
      take: 2
    }));
    expect(result).toEqual(expect.objectContaining({ page: 2, pageSize: 20, total: 31, totalPages: 2 }));
    await expect(service.listWorkbench("finance-user", { page: 1, pageSize: 51 } as never)).rejects.toThrow("工资工作台每页最多读取 50 条");
  });

  it("returns a summary and source import preview without personal facts, monetary values, attachment references, or source snapshots", async () => {
    const { service } = setup();

    const [summary, preview] = await Promise.all([
      service.readSummary("finance-user", "statement-1"),
      service.readImportPreview("finance-user", "statement-1")
    ]);

    expect(summary).toEqual({
      capabilities: {
        canPrepare: false,
        canSubmit: false,
        canReturn: false,
        canConfirm: false,
        canReadSensitive: true,
        canDownloadSensitive: true,
        canExportSensitive: true
      },
      employmentCompanyName: "甲公司",
      wageMonth: "2026-08",
      statusLabel: "待确认",
      revision: 1,
      sourceLabel: "外部批准工资资料 PAYROLL-2026-08（v1）",
      personLineCount: 2,
      positionCategoryCount: 1,
      projectAllocationCount: 2,
      latestReviewReturn: null,
      categories: [{
        positionCategoryLabel: "岗位类别 1",
        personLineCount: 2,
        projectAllocationCount: 2
      }]
    });
    expect(preview).toEqual({
      employmentCompanyName: "甲公司",
      wageMonth: "2026-08",
      sourceLabel: "外部批准工资资料 PAYROLL-2026-08（v1）",
      sourceStatusLabel: "已冻结外部批准来源",
      personLineCount: 2,
      positionCategoryCount: 1,
      projectAllocationCount: 2
    });
    for (const payload of [summary, preview]) {
      expect(JSON.stringify(payload)).not.toContain("employee-secret");
      expect(JSON.stringify(payload)).not.toContain("100000");
      expect(JSON.stringify(payload)).not.toContain("allocation-1");
    }
  });

  it("audits every allowed or denied sensitive aggregate read without wage facts", async () => {
    const { service, roles, audit } = setup();

    await service.listWorkbench("finance-user");
    await service.readSummary("finance-user", "statement-1");
    await service.readImportPreview("finance-user", "statement-1");

    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      actorUserId: "finance-user",
      action: "wage_sensitive_read",
      businessType: "wage_statement_workbench",
      businessId: null,
      metadata: { reasonCode: "wage_sensitive_read_authorized", accessSurface: "workbench" }
    }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: "wage_sensitive_read",
      businessType: "wage_statement",
      businessId: "statement-1",
      metadata: { reasonCode: "wage_sensitive_read_authorized", accessSurface: "summary" }
    }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: "wage_sensitive_read",
      businessType: "wage_statement",
      businessId: "statement-1",
      metadata: { reasonCode: "wage_sensitive_read_authorized", accessSurface: "import_preview" }
    }));
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain("employee-secret");
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain("100000");

    audit.record.mockClear();
    roles.resolveActiveRoleScopesInTransaction.mockResolvedValue(["project_manager"]);
    await expect(service.readSummary("project-user", "statement-1"))
      .rejects.toThrow("当前公司岗位无权查看工资汇总");
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), {
      actorUserId: "project-user",
      action: "wage_sensitive_read.denied",
      businessType: "wage_statement",
      businessId: "statement-1",
      metadata: { reasonCode: "wage_sensitive_read_not_authorized", accessSurface: "summary" }
    });
  });

  it("projects a prior review_returned audit state while keeping the current replacement draft usable", async () => {
    const { service, prisma } = setup();
    const statement = (await prisma.wageStatement.findUnique())!;
    statement.currentRevision = 2;
    statement.versions = [
      { ...statement.versions[0], revision: 1, status: "superseded", reviewDisposition: "review_returned", reviewReturnedAt: new Date("2026-08-31T11:00:00.000Z") },
      { ...statement.versions[0], id: "version-2", revision: 2, status: "draft", reviewDisposition: null, reviewReturnedAt: null }
    ];
    const summary = await service.readSummary("finance-user", "statement-1");
    expect(summary).toEqual(expect.objectContaining({
      statusLabel: "草稿",
      latestReviewReturn: { revision: 1, returnedAt: "2026-08-31T11:00:00.000Z" }
    }));
  });

  it("rejects a non-finance global user before querying wage data", async () => {
    const { service, prisma, roles } = setup();
    roles.resolveActiveRoleScopesInTransaction.mockResolvedValue(["project_manager"]);

    await expect(service.listWorkbench("project-user")).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.wageStatement.findMany).not.toHaveBeenCalled();
  });

  it("keeps management aggregates separate from wage_sensitive_read and restricts project categories to effective project roles", async () => {
    const { prisma, roles } = setup();
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]),
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["project-1", ["project_manager"]]]))
    };
    roles.resolveActiveRoleScopes.mockRejectedValue(new Error("no global role"));
    const service = new WageStatementService(prisma as never, roles as never, undefined, undefined, visibility as never);

    await expect(service.readNonSensitiveSummary("project-manager", "statement-1")).resolves.toEqual({
      scope: "project_category",
      wageMonth: "2026-08",
      statusLabel: "待确认",
      revision: 1,
      positionCategoryCount: 1,
      projectAllocationCount: 1,
      categories: [{ positionCategoryLabel: "岗位类别 1", projectAllocationCount: 1 }]
    });
    expect(JSON.stringify(await service.readNonSensitiveSummary("project-manager", "statement-1"))).not.toContain("employee-secret");
    expect(JSON.stringify(await service.readNonSensitiveSummary("project-manager", "statement-1"))).not.toContain("100000");
  });

  it("gives chairman only sanitized company and project-count summaries", async () => {
    const { service, roles } = setup();
    roles.resolveActiveRoleScopes.mockResolvedValue(["chairman"]);

    const summary = await service.readNonSensitiveSummary("chairman-user", "statement-1");
    expect(summary).toEqual(expect.objectContaining({
      scope: "company",
      employmentCompanyName: "甲公司",
      projectAllocationCount: 2,
      projects: [
        { projectLabel: "项目 1", projectAllocationCount: 1 },
        { projectLabel: "项目 2", projectAllocationCount: 1 }
      ]
    }));
    expect(JSON.stringify(summary)).not.toContain("employee-secret");
    expect(JSON.stringify(summary)).not.toContain("100000");
    expect(JSON.stringify(summary)).not.toContain("project-1");
  });
});
