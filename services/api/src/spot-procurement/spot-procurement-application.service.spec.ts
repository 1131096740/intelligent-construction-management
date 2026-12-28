import { Reflector } from "@nestjs/core";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { PermissionGuard } from "../auth/guards/permission.guard";
import { JwtTokenService } from "../auth/jwt-token.service";
import { hash } from "bcryptjs";
import { AuthService } from "../auth/auth.service";
import { Test } from "@nestjs/testing";
import { SpotProcurementController } from "./spot-procurement.controller";
import { SpotProcurementReadService } from "./spot-procurement-read.service";
import { SpotProcurementSettlementService } from "./spot-procurement-settlement.service";
import { SpotProcurementPaymentService } from "./spot-procurement-payment.service";
import { mockConfiguredApprovalAssignments } from "../../prisma/fixtures/project-approval-configuration";
import "reflect-metadata";
import { ConflictException } from "@nestjs/common";
import { createApiValidationPipe } from "../validation/api-validation";
import { ConfirmAbnormalTerminationDto } from "./dto/confirm-abnormal-termination.dto";
import { RequestAbnormalTerminationDto } from "./dto/request-abnormal-termination.dto";
import { SpotProcurementApplicationService } from "./spot-procurement-application.service";

const realFormDraft = {
  projectId: "project-1",
  applicationDepartment: "工程部",
  applicationName: "杨帅",
  requestedArrivalAt: "2026-07-20T00:00:00.000Z",
  reason: "新运粮河分洪工程现场需补充免烧砖",
  note: "优先送至北门",
  lines: [
    {
      materialName: "免烧砖",
      specification: "240×115×53",
      unit: "块",
      quantity: "1200",
      note: "二次结构"
    }
  ],
  attachments: []
};

function procurement(status = "draft") {
  return {
    id: "procurement-1",
    projectId: "project-1",
    code: "LXCG-001",
    applicantUserId: "material-1",
    handlerUserId: "material-1",
    currentVersionId: "version-1",
    status,
    closedAt: null,
    supplierPartyId: null,
    supplierKey: null,
    supplierNameSnapshot: null,
    approvedAmountCents: null,
    actualCostCents: null
  };
}

function version(status = "draft") {
  return {
    id: "version-1",
    procurementId: "procurement-1",
    versionNo: 1,
    status,
    reason: realFormDraft.reason,
    note: realFormDraft.note,
    supplierPartyId: null,
    supplierKey: null,
    supplierNameSnapshot: null,
    handlerUserId: "material-1",
    applicationDepartmentSnapshot: realFormDraft.applicationDepartment,
    applicationNameSnapshot: realFormDraft.applicationName,
    purchaserNameSnapshot: "杨帅",
    purchaserDepartmentId: "department-1",
    purchaserDepartmentNameSnapshot: "工程部",
    requestedArrivalAt: new Date(realFormDraft.requestedArrivalAt),
    totalAmountCents: null,
    changeReason: null,
    changeSummary: null,
    submittedAt: null,
    approvedAt: null,
    createdByUserId: "material-1"
  };
}

function frozenRealFormLine(overrides: Record<string, unknown> = {}) {
  return {
    id: "line-1",
    versionId: "version-1",
    sortOrder: 1,
    materialName: "免烧砖",
    specification: "240×115×53",
    unit: "块",
    quantity: { toString: () => "1200" },
    invoiceMode: null,
    invoiceType: null,
    vatRateOptionId: null,
    vatRateValueSnapshot: null,
    vatRateLabelSnapshot: null,
    unitPrice: null,
    amountCents: null,
    usageLocation: null,
    note: "二次结构",
    createdAt: new Date("2026-07-20T00:00:00.000Z"),
    ...overrides
  };
}

function context(roleKey = "material_staff", notifications?: unknown) {
  const tx = {
    project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: roleKey }]) },
    position: { findMany: jest.fn().mockResolvedValue([]) },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: "material-1",
        name: "杨帅",
        departmentId: "department-1",
        isActive: true
      })
    },
    department: { findUnique: jest.fn().mockResolvedValue({ name: "工程部", isActive: true }) },
    fileObject: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurement: {
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...procurement(), ...data })),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    spotProcurementVersion: {
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...version(), ...data })),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 })
    },
    spotProcurementLine: {
      count: jest.fn().mockResolvedValue(1),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([frozenRealFormLine()])
    },
    spotProcurementAttachment: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([])
    },
    approvalInstance: {
      create: jest.fn().mockResolvedValue({ id: "approval-1" }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 })
    },
    approvalActionLog: { create: jest.fn().mockResolvedValue({}) },
    spotProcurementPayment: {
      create: jest.fn().mockResolvedValue({ id: "payment-1", code: "LXCG-001-V1-P001" }),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 })
    },
    spotProcurementReceipt: {
      create: jest.fn().mockResolvedValue({ id: "receipt-1" }),
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    spotProcurementReceiptDelegation: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 })
    },
    spotProcurementReceiptRevision: {
      create: jest.fn().mockResolvedValue({ id: "receipt-revision-1" })
    },
    spotProcurementPaymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
    spotProcurementAbnormalTermination: {
      create: jest.fn().mockImplementation(({ data }) =>
        Promise.resolve({
          id: "termination-1",
          requestedAt: new Date("2026-07-18T08:00:00.000Z"),
          confirmedByUserId: null,
          confirmedAt: null,
          ...data
        })
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    $executeRaw: jest.fn().mockResolvedValue(undefined),
    $queryRaw: jest.fn()
  };
  const prisma = { $transaction: jest.fn(async (operation) => operation(tx)) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const pilot = { assertEnabled: jest.fn() };
  const approvalForms = { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) };
  const balances = { releaseForShortage: jest.fn().mockResolvedValue({}) };
  const entryTransactions = {
    freezeSubmissionSnapshotInTransaction: jest.fn().mockResolvedValue({ revision: 1 })
  };
  const entryDefinitions = {
    validateDraftInTransaction: jest.fn().mockResolvedValue({ valid: true, errors: [] })
  };
  return {
    tx,
    audit,
    balances,
    pilot,
    approvalForms,
    entryTransactions,
    entryDefinitions,
    service: new SpotProcurementApplicationService(
      prisma as never,
      audit as never,
      pilot as never,
      approvalForms as never,
      undefined,
      balances as never,
      entryTransactions as never,
      entryDefinitions as never,
      notifications as never,
      new AuthService(prisma as never, {} as never)
    )
  };
}

function queueActiveSignature(
  queryRaw: jest.Mock,
  actorUserId = "manager-1"
) {
  queryRaw
    .mockResolvedValueOnce([{
name: "签批人甲", id: actorUserId, isActive: true }])
    .mockResolvedValueOnce([
      {
        id: "signature-version-1",
        fileId: "signature-file-1",
        contentSha256: "a".repeat(64)
      }
    ])
    .mockResolvedValueOnce([
      {
        id: "signature-file-1",
        contentSha256: "a".repeat(64),
        storageStatus: "active"
      }
    ]);
}

function mockAbandonmentLocks(
  tx: ReturnType<typeof context>["tx"],
  options: {
    root?: ReturnType<typeof procurement>;
    currentVersion?: ReturnType<typeof version>;
    versions?: Array<{ id: string; submittedAt: Date | null }>;
    payments?: Array<{
      id: string;
      status: string;
      submittedAt: Date | null;
      supplierBalanceAmountCents: bigint;
    }>;
    approvals?: Array<{ id: string; businessType: string; status: string }>;
    approvalActions?: Array<{ id: string }>;
    reservations?: Array<{
      accountId: string;
      paymentId: string;
      amountCents: bigint;
      releasedAmountCents: bigint;
      status: string;
    }>;
    executions?: Array<{ id: string }>;
    receipt?: Record<string, unknown> | null;
    receiptRevision?: Array<{ id: string }>;
    delegations?: Array<{ id: string; revokedAt: Date | null }>;
    reviews?: Array<{ id: string }>;
    discrepancies?: Array<{ id: string }>;
    refunds?: Array<{ id: string }>;
    paymentArchives?: Array<{ id: string }>;
    archiveRecords?: Array<{ id: string }>;
    lockCurrentVersion?: boolean;
  } = {}
) {
  const versions = options.versions ?? [{ id: "version-1", submittedAt: null }];
  const payments = options.payments ?? [];
  const approvals = options.approvals ?? [];
  tx.$queryRaw
    .mockResolvedValueOnce([options.root ?? procurement()]);
  if (options.lockCurrentVersion !== false) {
    tx.$queryRaw.mockResolvedValueOnce([options.currentVersion ?? version()]);
  }
  tx.$queryRaw
    .mockResolvedValueOnce(versions)
    .mockResolvedValueOnce(payments)
    .mockResolvedValueOnce(approvals);
  if (approvals.length) {
    tx.$queryRaw.mockResolvedValueOnce(options.approvalActions ?? []);
  }
  if (payments.length) {
    const reservations = options.reservations ?? [];
    tx.$queryRaw.mockResolvedValueOnce(reservations);
    if (reservations.length) {
      tx.$queryRaw.mockResolvedValueOnce(
        reservations.map((reservation) => ({ id: reservation.accountId }))
      );
    }
    tx.$queryRaw.mockResolvedValueOnce(options.executions ?? []);
  }
  tx.$queryRaw.mockResolvedValueOnce(options.receipt ? [options.receipt] : []);
  if (options.receipt) {
    tx.$queryRaw
      .mockResolvedValueOnce(options.receiptRevision ?? [{ id: "receipt-revision-1" }])
      .mockResolvedValueOnce(options.delegations ?? [])
      .mockResolvedValueOnce(options.reviews ?? []);
  }
  tx.$queryRaw
    .mockResolvedValueOnce(options.discrepancies ?? [])
    .mockResolvedValueOnce(options.refunds ?? []);
  if (payments.length) {
    tx.$queryRaw.mockResolvedValueOnce(options.paymentArchives ?? []);
  }
  tx.$queryRaw.mockResolvedValueOnce(options.archiveRecords ?? []);
}

describe("PUR-01 production material request", () => {
  it("allows the company material director to create through JWT and every production write guard", async () => {
    const { service, tx } = context();
    tx.userPosition.findMany.mockImplementation(({ where }: { where: { projectId: string | null } }) => Promise.resolve(where.projectId === null ? [{ positionId: "director-position" }] : []));
    tx.position.findMany.mockResolvedValue([{ id: "director-position", key: "material_director" }] as never);
    tx.projectMember.findMany.mockResolvedValue([]);
    tx.$queryRaw.mockResolvedValue([]);
    const module = await Test.createTestingModule({ controllers: [SpotProcurementController], providers: [
      { provide: SpotProcurementApplicationService, useValue: service },
      { provide: SpotProcurementReadService, useValue: {} },
      { provide: SpotProcurementSettlementService, useValue: {} },
      { provide: SpotProcurementPaymentService, useValue: {} }
    ] }).compile();
    const app = module.createNestApplication({ logger: false });
    const tokens = new JwtTokenService();
    app.useGlobalGuards(new JwtAuthGuard(new Reflector(), tokens, tx as never), new PermissionGuard(new Reflector(), tx as never));
    app.useGlobalPipes(createApiValidationPipe());
    await app.listen(0, "127.0.0.1");
    try {
      const response = await fetch(`${await app.getUrl()}/spot-procurements`, { method: "POST", headers: {
        "content-type": "application/json", authorization: `Bearer ${tokens.signAccessToken({ id: "material-1", name: "物资主管", phone: "13800000001" })}`
      }, body: JSON.stringify({ projectId: "project-1", lines: [{ materialName: "铲子" }] }) });
      expect({ status: response.status, body: await response.json() }).toEqual(expect.objectContaining({ status: 201 }));
      const count = tx.spotProcurement.create.mock.calls.length;
      const downgrade = await fetch(`${await app.getUrl()}/spot-procurements`, {method:"POST", headers:{"content-type":"application/json",authorization:`Bearer ${tokens.signAccessToken({id:"material-1",name:"物资主管",phone:null})}`},body:JSON.stringify({projectId:"project-1",requestProtocolVersion:1,lines:[{materialName:"客户端不得降级"}]})});
      expect(downgrade.status).toBe(400);
      tx.userPosition.findMany.mockResolvedValue([]);
      tx.projectMember.findMany.mockResolvedValue([{positionKey: "material_director"}]);
      const invalidScope = await fetch(`${await app.getUrl()}/spot-procurements`, {method: "POST", headers: {"content-type":"application/json", authorization: `Bearer ${tokens.signAccessToken({id:"material-1",name:"旧主管",phone:null})}`}, body: JSON.stringify({projectId:"project-1",lines:[{materialName:"没有公司岗位的申请"}]})});
      expect(invalidScope.status).toBe(403);
      tx.projectMember.findMany.mockImplementation(({where}: {where: {projectId: string}}) => Promise.resolve(where.projectId === "project-1" ? [{positionKey: "material_staff"}] : []));
      const second = await fetch(`${await app.getUrl()}/spot-procurements`, {method: "POST", headers: {"content-type":"application/json", authorization: `Bearer ${tokens.signAccessToken({id:"material-1",name:"物资员",phone:null})}`}, body: JSON.stringify({projectId:"project-2",lines:[{materialName:"跨项目材料"}]})});
      expect(second.status).toBe(403);
      const invalid = await fetch(`${await app.getUrl()}/spot-procurements`, {method: "POST", headers: {"content-type":"application/json", authorization: `Bearer ${tokens.signAccessToken({id:"material-1",name:"物资员",phone:null})}`}, body: JSON.stringify({projectId:"project-1",lines:[{materialName:"扎丝",quantity:"1.23456"}]})});
      expect(invalid.status).toBe(400);
      tx.user.findUnique.mockResolvedValue({id:"material-1",name:"已停用人员",departmentId:null,isActive:false} as never);
      const disabled = await fetch(`${await app.getUrl()}/spot-procurements`, {method: "POST", headers: {"content-type":"application/json", authorization: `Bearer ${tokens.signAccessToken({id:"material-1",name:"物资员",phone:null})}`}, body: JSON.stringify({projectId:"project-1",lines:[{materialName:"扎丝"}]})});
      expect(disabled.status).toBe(401);
      expect(tx.spotProcurement.create).toHaveBeenCalledTimes(count);

    } finally { await app.close(); }
  });

  it("retains known four-decimal estimates and never substitutes unknown quantity with zero", async () => {
    const { service, tx } = context();
    await service.createDraft("material-1", { ...realFormDraft, estimatedTotalAmount: "1200.1234", lines: [
      { materialName: "扎丝", quantity: "1.2345", estimatedUnitPrice: "1.2345" },
      { materialName: "帆布", estimatedUnitPrice: "20.0000" }
    ] } as never);
    expect(tx.spotProcurementVersion.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ estimatedTotalAmount: expect.objectContaining({}) }) }));
    const saved = tx.spotProcurementLine.createMany.mock.calls[0][0].data;
    expect(saved[0].estimatedAmount.toString()).toBe("1.524");
    expect(saved[0].quantity.toString()).toBe("1.2345");
    expect(saved[1].estimatedAmount).toBeNull();
    expect(saved[1].quantity).toBeNull();
    expect(saved[1].estimatedUnitPrice.toString()).toBe("20");
  });

  it.each(["save", "submit"])("rejects stale v2 %s before changing a line, snapshot, approval or audit", async action => {
    const {service, tx, audit, entryTransactions} = context();
    tx.$queryRaw.mockResolvedValueOnce([procurement()]).mockResolvedValueOnce([{...version(), requestProtocolVersion: 2, draftRevision: 4}]);
    const call = action === "save" ? service.updateDraft("procurement-1", "material-1", {...realFormDraft, expectedDraftRevision: 3, expectedVersionId: "version-1"} as never)
      : Reflect.apply(service.submit, service, ["procurement-1", "material-1", {expectedDraftRevision: 3, expectedVersionId: "version-1"}]);
    await expect(call).rejects.toMatchObject({status: 409});
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementLine.deleteMany).not.toHaveBeenCalled();
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(entryTransactions.freezeSubmissionSnapshotInTransaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each(["save", "submit"])("rejects a late old-version %s after return even when both revisions are one", async action => {
    const {service, tx, audit} = context();
    tx.$queryRaw.mockResolvedValueOnce([procurement()]).mockResolvedValueOnce([{...version(), id: "version-2", requestProtocolVersion: 2, draftRevision: 1}]);
    const input = {expectedVersionId: "version-1", expectedDraftRevision: 1};
    await expect(action === "save" ? service.updateDraft("procurement-1", "material-1", {...realFormDraft, ...input}) : service.submit("procurement-1", "material-1", input)).rejects.toMatchObject({status: 409});
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled(); expect(tx.spotProcurementLine.deleteMany).not.toHaveBeenCalled(); expect(tx.approvalInstance.create).not.toHaveBeenCalled(); expect(audit.record).not.toHaveBeenCalled();
  });

  it("saves a director request for another project without inventing an arrival date, quantity or unit", async () => {
    const { service, tx } = context("material_director");
    tx.userPosition.findMany.mockImplementation(({where}: {where: {projectId: string | null}}) => Promise.resolve(where.projectId === null ? [{positionId: "director-position"}] : []));
    tx.position.findMany.mockResolvedValue([{id:"director-position",key:"material_director"}] as never);
    tx.$queryRaw.mockResolvedValue([]);
    const result = await service.createDraft("material-1", {
      ...realFormDraft,
      requestedArrivalAt: undefined,
      lines: [{ materialName: "铲子" }]
    } as never);
    expect(result.status).toBe("draft");
    expect(tx.spotProcurementVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ requestedArrivalAt: null })
    }));
    expect(tx.spotProcurementLine.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.arrayContaining([expect.objectContaining({ materialName: "铲子", quantity: null, unit: null })])
    }));
  });
});

describe("SpotProcurementApplicationService real-form application", () => {
  it("requires an explicit confirmation before the finance director can terminate a paid procurement", async () => {
    const pipe = createApiValidationPipe();

    await expect(
      pipe.transform(
        { reason: "   " },
        { type: "body", metatype: RequestAbnormalTerminationDto }
      )
    ).rejects.toMatchObject({
      response: { errors: expect.arrayContaining(["异常终止原因不能为空白"]) }
    });
    await expect(
      pipe.transform(
        { confirmTermination: false },
        { type: "body", metatype: ConfirmAbnormalTerminationDto }
      )
    ).rejects.toMatchObject({
      response: {
        errors: expect.arrayContaining([
          "请明确确认异常终止本次零星采购"
        ])
      }
    });
  });

  it.each([3, 10000])("已删除零采申请的日编号 %i 不得在新申请中复用", async sequence => {
    const { service, tx } = context();
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const values = new Map(parts.map(part => [part.type, part.value]));
    const prefix = `LXCG-${values.get("year")}${values.get("month")}${values.get("day")}-`;
    tx.spotProcurement.findMany.mockResolvedValue([{ code: `${prefix}001` }]);
    tx.auditLog.findMany.mockResolvedValue([{ metadata: { code: `${prefix}${String(sequence).padStart(3, "0")}` } }]);
    await service.createDraft("material-1", realFormDraft);
    expect(tx.spotProcurement.create).toHaveBeenCalledWith({ data: expect.objectContaining({ code: `${prefix}${String(sequence + 1).padStart(3, "0")}` }) });
    expect(tx.auditLog.findMany).toHaveBeenCalledWith({ where: { action: "spot_procurement.draft.delete", metadata: { path: ["code"], string_starts_with: prefix } }, select: { metadata: true } });
  });

  it("freezes the paper A4 application facts without supplier, price, amount, or invoice data", async () => {
    const { service, tx } = context();

    const result = await service.createDraft("material-1", realFormDraft);

    expect(tx.spotProcurement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        code: expect.stringMatching(/^LXCG-\d{8}-001$/u),
        supplierPartyId: null,
        supplierKey: null,
        supplierNameSnapshot: null,
        applicantUserId: "material-1",
        handlerUserId: "material-1",
        approvedAmountCents: null
      })
    });
    expect(tx.spotProcurementVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        applicationDepartmentSnapshot: "工程部",
        applicationNameSnapshot: "杨帅",
        purchaserNameSnapshot: "杨帅",
        purchaserDepartmentNameSnapshot: "工程部",
        requestedArrivalAt: new Date(realFormDraft.requestedArrivalAt),
        totalAmountCents: null,
        supplierNameSnapshot: null
      })
    });
    expect(tx.spotProcurementLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          materialName: "免烧砖",
          quantity: expect.anything(),
          unitPrice: null,
          amountCents: null,
          invoiceMode: null,
          invoiceType: null
        })
      ]
    });
    expect(result).toMatchObject({
      code: expect.stringMatching(/^LXCG-\d{8}-001$/u),
      status: "draft",
      totalAmountCents: null,
      amountStatus: "pending_payment_application"
    });
  });

  it("validates a created draft against real server-created version and line coordinates", async () => {
    const { service, tx, entryDefinitions } = context();

    await service.createDraft("material-1", {
      ...realFormDraft,
      entryDefinitionVersions: { application: 1, line: 1 }
    });

    expect(entryDefinitions.validateDraftInTransaction.mock.calls).toEqual([
      [tx, "spot_procurement.request_v2", "project-1", "material-1", expect.objectContaining({
        definitionVersion: 1,
        target: { entityType: "spot_procurement_version", entityId: "version-1" }
      })],
      [tx, "spot_procurement.request_line_v2", "project-1", "material-1", expect.objectContaining({
        definitionVersion: 1,
        target: { entityType: "spot_procurement_line", entityId: "line-1" }
      })]
    ]);
  });

  it("rejects a mixed or stale definition envelope before publishing the created draft", async () => {
    const { service, tx, audit, entryDefinitions } = context();

    await expect(service.createDraft("material-1", {
      ...realFormDraft,
      entryDefinitionVersions: { application: 2, line: 1 }
    })).rejects.toThrow("零采填写定义已更新");

    expect(entryDefinitions.validateDraftInTransaction).not.toHaveBeenCalled();
    expect(tx.spotProcurement.update).toHaveBeenCalledWith({
      where: { id: "procurement-1" },
      data: { currentVersionId: "version-1" }
    });
    expect(tx.spotProcurement.update.mock.invocationCallOrder[0])
      .toBeLessThan(entryDefinitions.validateDraftInTransaction.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("generates a Shanghai-date application number after locking the daily sequence", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-07-19T00:30:00.000Z"));
    try {
      const { service, tx } = context();
      tx.spotProcurement.findMany.mockResolvedValue([
        { code: "LXCG-20260719-002" },
        { code: "LXCG-20260719-009" }
      ]);

      await expect(service.createDraft("material-1", realFormDraft)).resolves.toMatchObject({
        code: "LXCG-20260719-010"
      });
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.spotProcurement.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ code: "LXCG-20260719-010" })
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("PUR-01公司物资主管仍可提交本人草稿，不因发起而跳过主管职责", async () => {
    const { service, tx } = context("material_director");
    tx.userPosition.findMany.mockImplementation(({where}: {where: {projectId: string | null}}) => Promise.resolve(where.projectId === null ? [{positionId: "director-position"}] : []));
    tx.position.findMany.mockResolvedValue([{id:"director-position",key:"material_director"}] as never);
    tx.$queryRaw.mockResolvedValueOnce([procurement()]).mockResolvedValueOnce([version()]);
    mockConfiguredApprovalAssignments(tx);
    await expect(service.submit("procurement-1", "material-1")).resolves.toMatchObject({status: "approval_pending"});
    expect(tx.approvalInstance.create).toHaveBeenCalledWith(expect.objectContaining({data: expect.objectContaining({frozenNodes: expect.arrayContaining([expect.objectContaining({roleKeys: ["material_director"]})])})}));
  });

  it("freezes the locked current version and each real line before creating approval facts", async () => {
    const { service, tx, entryTransactions } = context();
    tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([version()]);
    tx.spotProcurementLine.findMany.mockResolvedValue([
      frozenRealFormLine(),
      frozenRealFormLine({
        id: "line-2",
        sortOrder: 2,
        materialName: "水泥",
        specification: null,
        unit: "袋",
        quantity: { toString: () => "2.50" },
        note: null
      })
    ]);

    mockConfiguredApprovalAssignments(tx);
    await service.submit("procurement-1", "material-1");

    expect(entryTransactions.freezeSubmissionSnapshotInTransaction.mock.calls).toEqual([
      [tx, "material-1", {
        sceneKey: "spot_procurement.application",
        definitionVersion: 1,
        expectedRevision: 0,
        operation: "edit",
        target: { projectId: "project-1", entityType: "spot_procurement_version", entityId: "version-1" },
        values: {
          applicationDepartment: "工程部",
          applicationName: "杨帅",
          requestedArrivalAt: "2026-07-20",
          reason: realFormDraft.reason,
          note: realFormDraft.note
        }
      }],
      [tx, "material-1", {
        sceneKey: "spot_procurement.application_line",
        definitionVersion: 1,
        expectedRevision: 0,
        operation: "edit",
        target: { projectId: "project-1", entityType: "spot_procurement_line", entityId: "line-1" },
        values: {
          materialName: "免烧砖", specification: "240×115×53", unit: "块", quantity: "1200", note: "二次结构"
        }
      }],
      [tx, "material-1", {
        sceneKey: "spot_procurement.application_line",
        definitionVersion: 1,
        expectedRevision: 0,
        operation: "edit",
        target: { projectId: "project-1", entityType: "spot_procurement_line", entityId: "line-2" },
        values: {
          materialName: "水泥", specification: null, unit: "袋", quantity: "2.50", note: null
        }
      }]
    ]);
    expect(entryTransactions.freezeSubmissionSnapshotInTransaction.mock.invocationCallOrder.at(-1))
      .toBeLessThan(tx.approvalInstance.create.mock.invocationCallOrder[0]!);
  });

  it("keeps approval and status writes empty when any entry snapshot freeze fails", async () => {
    const { service, tx, audit, entryTransactions } = context();
    tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([version()]);
    entryTransactions.freezeSubmissionSnapshotInTransaction
      .mockResolvedValueOnce({ revision: 1 })
      .mockRejectedValueOnce(new Error("line freeze failed"));

    await expect(service.submit("procurement-1", "material-1"))
      .rejects.toThrow("line freeze failed");

    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("completes compatible final approval with a payment draft and without receipt writes", async () => {
    const { service, tx } = context("project_manager");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "项目经理审批", mode: "any", roleKeys: ["project_manager"] }
          ],
          applicantUserId: "material-1"
        }
      ]);
    queueActiveSignature(tx.$queryRaw);

    const result = await service.review("procurement-1", "manager-1", {
      decision: "approve",
      expectedVersionId: "version-1",
      expectedApprovalInstanceId: "approval-1",
      expectedNodeIndex: 0
    });

    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        procurementId: "procurement-1",
        procurementVersionId: "version-1",
        status: "draft",
        payeeNameSnapshot: null,
        settlementAmountCents: 0n,
        companyPaymentAmountCents: 0n,
        draftOrigin: "auto_after_procurement_approval"
      })
    });
    expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceiptRevision.create).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        approvalInstanceId: "approval-1",
        action: "approve",
        actorUserId: "manager-1",
        approvedRoleKey: "project_manager",
        representedUserId: "manager-1",
        signatureFileIdSnapshot: "signature-file-1",
        signatureSha256Snapshot: "a".repeat(64),
        signatureVersionIdSnapshot: "signature-version-1",
        metadata: { reviewRoleKey: "project_manager", approverName: "签批人甲" }
      })
    });
    expect(result).toMatchObject({ status: "approved_in_progress" });
  });

  it("fails an approval closed before any write when the reviewer has no canvas signature", async () => {
    const { service, tx, audit, approvalForms } = context("project_manager");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "项目经理审批", mode: "any", roleKeys: ["project_manager"] }
          ],
          applicantUserId: "material-1"
        }
      ])
      .mockResolvedValueOnce([{ id: "manager-1", isActive: true, name: "签批人甲" }])
      .mockResolvedValueOnce([]);

    await expect(
      service.review("procurement-1", "manager-1", {
        decision: "approve",
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      })
    ).rejects.toThrow(
      "审批手写签名未配置，请先在个人设置中完成手写签名后重试"
    );

    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceiptRevision.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(approvalForms.tryRefreshLatestForBusiness).not.toHaveBeenCalled();
  });

  it("fails an approval closed before any write when the signature file digest has drifted", async () => {
    const { service, tx, audit, approvalForms } = context("project_manager");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "项目经理审批", mode: "any", roleKeys: ["project_manager"] }
          ],
          applicantUserId: "material-1"
        }
      ])
      .mockResolvedValueOnce([{ id: "manager-1", isActive: true, name: "签批人甲" }])
      .mockResolvedValueOnce([
        {
          id: "signature-version-1",
          fileId: "signature-file-1",
          contentSha256: "a".repeat(64)
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "signature-file-1",
          contentSha256: "b".repeat(64),
          storageStatus: "active"
        }
      ]);

    await expect(
      service.review("procurement-1", "manager-1", {
        decision: "approve",
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      })
    ).rejects.toThrow("审批手写签名版本校验失败，请重新签名后重试");

    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceiptRevision.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(approvalForms.tryRefreshLatestForBusiness).not.toHaveBeenCalled();
  });

  it("rejects without reading or recording a handwritten approval signature", async () => {
    const { service, tx } = context("project_manager");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "项目经理审批", mode: "any", roleKeys: ["project_manager"] }
          ],
          applicantUserId: "material-1"
        }
      ]);

    await expect(
      service.review("procurement-1", "manager-1", {
        decision: "reject",
        comment: "资料不完整",
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      })
    ).resolves.toMatchObject({ status: "draft" });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "reject",
        approvedRoleKey: "project_manager",
        representedUserId: "manager-1"
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.not.objectContaining({
        signatureFileIdSnapshot: expect.anything(),
        signatureSha256Snapshot: expect.anything(),
        signatureVersionIdSnapshot: expect.anything()
      })
    });
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
  });

  it("returns the frozen approval to a new draft revision without creating payment or receipt facts", async () => {
    const { service, tx, audit } = context("project_manager");
    tx.spotProcurementLine.findMany.mockResolvedValue([
      frozenRealFormLine()
    ]);
    tx.spotProcurementAttachment.findMany.mockResolvedValue([
      {
        id: "attachment-1",
        versionId: "version-1",
        fileId: "file-1",
        category: "quotation",
        uploadedByUserId: "material-1"
      }
    ]);
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"]
            }
          ],
          applicantUserId: "material-1"
        }
      ]);
    tx.spotProcurementVersion.create.mockResolvedValueOnce({
      ...version("draft"),
      id: "version-2",
      versionNo: 2,
      changeReason: "请补充报价依据",
      createdByUserId: "manager-1"
    });

    await expect(
      service.review("procurement-1", "manager-1", {
        decision: "return_to_applicant",
        comment: "  请补充报价依据  ",
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      })
    ).resolves.toMatchObject({
      status: "draft",
      currentVersionId: "version-2",
      versionNo: 2,
      versionStatus: "draft"
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        approvalInstanceId: "approval-1",
        action: "return_to_applicant",
        actorUserId: "manager-1",
        comment: "请补充报价依据",
        approvedRoleKey: "project_manager",
        representedUserId: "manager-1",
        metadata: { reviewRoleKey: "project_manager" }
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.not.objectContaining({
        signatureFileIdSnapshot: expect.anything(),
        signatureSha256Snapshot: expect.anything(),
        signatureVersionIdSnapshot: expect.anything()
      })
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-1" },
      data: { status: "returned_to_applicant" }
    });
    expect(tx.spotProcurementVersion.update).toHaveBeenCalledWith({
      where: { id: "version-1" },
      data: { status: "returned" }
    });
    expect(tx.spotProcurementVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        procurementId: "procurement-1",
        versionNo: 2,
        status: "draft",
        changeReason: "请补充报价依据",
        createdByUserId: "manager-1"
      })
    });
    expect(tx.spotProcurementLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          versionId: "version-2",
          materialName: "免烧砖",
          quantity: expect.anything(),
          invoiceMode: null,
          invoiceType: null,
          vatRateOptionId: null,
          vatRateValueSnapshot: null,
          vatRateLabelSnapshot: null,
          unitPrice: null,
          amountCents: null,
          usageLocation: null
        })
      ]
    });
    expect(tx.spotProcurementAttachment.createMany).toHaveBeenCalledWith({
      data: [
        {
          versionId: "version-2",
          fileId: "file-1",
          category: "quotation",
          uploadedByUserId: "material-1"
        }
      ]
    });
    expect(tx.spotProcurement.update).toHaveBeenCalledWith({
      where: { id: "procurement-1" },
      data: expect.objectContaining({
        currentVersionId: "version-2",
        status: "draft"
      })
    });
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.approval.return_to_applicant",
        businessId: "version-1",
        metadata: expect.objectContaining({
          procurementId: "procurement-1",
          sourceVersionId: "version-1",
          newVersionId: "version-2",
          reviewRoleKey: "project_manager"
        })
      })
    );
  });

  it("withdraws one exact pending approval into a new draft revision with frozen coordinates", async () => {
    const { service, tx, audit, pilot } = context();
    tx.spotProcurementLine.findMany.mockResolvedValue([
      frozenRealFormLine()
    ]);
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"]
            }
          ],
          applicantUserId: "material-1"
        }
      ]);
    tx.spotProcurementVersion.create.mockResolvedValueOnce({
      ...version("draft"),
      id: "version-2",
      versionNo: 2,
      changeReason: "申请人撤回采购审批",
      createdByUserId: "material-1"
    });

    await expect(
      service.withdrawApproval("procurement-1", "material-1", {
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      })
    ).resolves.toMatchObject({
      status: "draft",
      currentVersionId: "version-2",
      versionNo: 2,
      versionStatus: "draft"
    });

    expect(pilot.assertEnabled).toHaveBeenCalledWith("project-1");
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-1" },
      data: { status: "withdrawn" }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        approvalInstanceId: "approval-1",
        action: "withdraw",
        actorUserId: "material-1"
      })
    });
    expect(tx.spotProcurementVersion.update).toHaveBeenCalledWith({
      where: { id: "version-1" },
      data: { status: "withdrawn" }
    });
    expect(tx.spotProcurementLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          versionId: "version-2",
          materialName: "免烧砖",
          invoiceMode: null,
          vatRateOptionId: null,
          unitPrice: null,
          amountCents: null,
          usageLocation: null
        })
      ]
    });
    expect(tx.spotProcurement.update).toHaveBeenCalledWith({
      where: { id: "procurement-1" },
      data: expect.objectContaining({
        currentVersionId: "version-2",
        status: "draft"
      })
    });
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.approval.withdraw",
        businessId: "version-1",
        metadata: expect.objectContaining({
          procurementId: "procurement-1",
          sourceVersionId: "version-1",
          newVersionId: "version-2",
          expectedVersionId: "version-1",
          expectedApprovalInstanceId: "approval-1",
          expectedNodeIndex: 0
        })
      })
    );
  });

  it("blocks withdrawal once any approver has already approved in the current round", async () => {
    const { service, tx, audit } = context();
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 1,
          frozenNodes: [
            {
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"],
              approvedRoleKeys: ["project_manager"]
            },
            {
              name: "财务主管审批",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: []
            }
          ],
          applicantUserId: "material-1"
        }
      ]);

    await expect(
      service.withdrawApproval("procurement-1", "material-1", {
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 1
      })
    ).rejects.toThrow("已有审批人同意，当前不可自行撤回，请联系后续审批人退回");
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    [
      "version",
      {
        expectedVersionId: "version-stale",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 1
      }
    ],
    [
      "approval instance",
      {
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-stale",
        expectedNodeIndex: 1
      }
    ],
    [
      "approval node",
      {
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      }
    ]
  ])(
    "rejects a stale withdrawal %s with zero writes",
    async (_label, coordinates) => {
      const { service, tx, audit, approvalForms } = context();
      tx.$queryRaw
        .mockResolvedValueOnce([procurement("approval_pending")])
        .mockResolvedValueOnce([version("approval_pending")])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 1,
            frozenNodes: [],
            applicantUserId: "material-1"
          }
        ]);

      await expect(
        service.withdrawApproval(
          "procurement-1",
          "material-1",
          coordinates
        )
      ).rejects.toMatchObject({ status: 409 });

      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
      expect(tx.spotProcurement.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(
        approvalForms.tryRefreshLatestForBusiness
      ).not.toHaveBeenCalled();
    }
  );

  it.each(["approval_pending", "draft"])(
    "checks withdrawal ownership before pilot, current-version, and %s status disclosure",
    async (status) => {
    const { service, tx, audit, pilot } = context();
    tx.$queryRaw
      .mockResolvedValueOnce([
        {
          ...procurement(status),
          applicantUserId: "applicant-1"
        }
      ])
      .mockResolvedValueOnce([version("approval_pending")]);

    await expect(
      service.withdrawApproval("procurement-1", "observer-1", {
        expectedVersionId:
          status === "approval_pending" ? "version-1" : "forged-version",
        expectedApprovalInstanceId:
          status === "approval_pending" ? "approval-1" : "forged-approval",
        expectedNodeIndex: status === "approval_pending" ? 1 : 99
      })
    ).rejects.toMatchObject({ status: 403 });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(pilot.assertEnabled).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      "legacy root and version facts on withdrawal",
      "withdraw",
      {
        root: {
          supplierPartyId: "party-1",
          supplierKey: "party:party-1",
          supplierNameSnapshot: "旧版供应商",
          approvedAmountCents: 12_000n
        },
        currentVersion: {
          supplierPartyId: "party-1",
          supplierKey: "party:party-1",
          supplierNameSnapshot: "旧版供应商",
          totalAmountCents: 12_000n
        },
        line: {
          invoiceMode: "invoice",
          invoiceType: "vat_general",
          vatRateOptionId: "vat-13",
          vatRateValueSnapshot: { toString: () => "0.13" },
          vatRateLabelSnapshot: "13%",
          unitPrice: { toString: () => "10" },
          amountCents: 12_000n,
          usageLocation: "旧版使用地点"
        }
      }
    ],
    [
      "mixed line financial facts on return to applicant",
      "return",
      {
        root: {},
        currentVersion: {},
        line: { amountCents: 1n }
      }
    ]
  ])(
    "fails %s closed before any workflow or revision write",
    async (_label, operation, legacyFacts) => {
      const { service, tx, audit, approvalForms } = context(
        "project_manager"
      );
      tx.$queryRaw
        .mockResolvedValueOnce([
          {
            ...procurement("approval_pending"),
            ...legacyFacts.root
          }
        ])
        .mockResolvedValueOnce([
          {
            ...version("approval_pending"),
            ...legacyFacts.currentVersion
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "项目经理审批",
                mode: "any",
                roleKeys: ["project_manager"]
              }
            ],
            applicantUserId: "material-1"
          }
        ]);
      tx.spotProcurementLine.findMany.mockResolvedValue([
        frozenRealFormLine(legacyFacts.line)
      ]);

      const request =
        operation === "withdraw"
          ? service.withdrawApproval("procurement-1", "material-1", {
              expectedVersionId: "version-1",
              expectedApprovalInstanceId: "approval-1",
              expectedNodeIndex: 0
            })
          : service.review("procurement-1", "manager-1", {
              decision: "return_to_applicant",
              comment: "请补充资料",
              expectedVersionId: "version-1",
              expectedApprovalInstanceId: "approval-1",
              expectedNodeIndex: 0
            });

      await expect(request).rejects.toMatchObject({ status: 409 });

      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.create).not.toHaveBeenCalled();
      expect(tx.spotProcurementLine.createMany).not.toHaveBeenCalled();
      expect(tx.spotProcurementAttachment.createMany).not.toHaveBeenCalled();
      expect(tx.spotProcurement.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(
        approvalForms.tryRefreshLatestForBusiness
      ).not.toHaveBeenCalled();
    }
  );

  it.each(["update", "submit", "approve", "create_version"] as const)(
    "keeps legacy procurement facts read-only through the %s entry point",
    async (operation) => {
      const { service, tx, audit, approvalForms } = context(
        operation === "approve" ? "project_manager" : "material_staff"
      );
      const rootStatus = operation === "approve" ? "approval_pending" : "draft";
      const versionStatus =
        operation === "approve"
          ? "approval_pending"
          : operation === "create_version"
            ? "rejected"
            : "draft";
      tx.$queryRaw
        .mockResolvedValueOnce([
          {
            ...procurement(rootStatus),
            supplierPartyId: "party-legacy",
            supplierKey: "party:party-legacy",
            supplierNameSnapshot: "旧版供应商"
          }
        ])
        .mockResolvedValueOnce([version(versionStatus)]);
      if (operation === "approve") {
        tx.$queryRaw.mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "项目经理审批",
                mode: "any",
                roleKeys: ["project_manager"]
              }
            ],
            applicantUserId: "material-1"
          }
        ]);
      }

      const request =
        operation === "update"
          ? service.updateDraft(
              "procurement-1",
              "material-1",
              realFormDraft
            )
          : operation === "submit"
            ? service.submit("procurement-1", "material-1")
            : operation === "approve"
              ? service.review("procurement-1", "manager-1", {
                  decision: "approve",
                  expectedVersionId: "version-1",
                  expectedApprovalInstanceId: "approval-1",
                  expectedNodeIndex: 0
                })
              : service.createVersion("procurement-1", "material-1", {
                  ...realFormDraft,
                  changeReason: "调整采购范围"
                });

      await expect(request).rejects.toMatchObject({ status: 409 });

      expect(tx.approvalInstance.create).not.toHaveBeenCalled();
      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.create).not.toHaveBeenCalled();
      expect(tx.spotProcurementLine.deleteMany).not.toHaveBeenCalled();
      expect(tx.spotProcurementLine.createMany).not.toHaveBeenCalled();
      expect(tx.spotProcurementAttachment.deleteMany).not.toHaveBeenCalled();
      expect(tx.spotProcurementAttachment.createMany).not.toHaveBeenCalled();
      expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
      expect(tx.spotProcurement.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(
        approvalForms.tryRefreshLatestForBusiness
      ).not.toHaveBeenCalled();
    }
  );

  it.each<
    [
      string,
      {
        lines?: Array<ReturnType<typeof frozenRealFormLine>>;
        version?: { handlerUserId: string };
        payment?: boolean;
        receipt?: boolean;
      }
    ]
  >([
    ["empty material facts", { lines: [] }],
    ["mismatched frozen handler", { version: { handlerUserId: "other-handler" } }],
    ["existing payment facts", { payment: true }],
    ["existing receipt facts", { receipt: true }]
  ])(
    "fails withdrawal closed for %s before any workflow write",
    async (_label, anomaly) => {
      const { service, tx, audit, approvalForms } = context();
      tx.$queryRaw
        .mockResolvedValueOnce([procurement("approval_pending")])
        .mockResolvedValueOnce([
          {
            ...version("approval_pending"),
            ...(anomaly.version ?? {})
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 1,
            frozenNodes: [],
            applicantUserId: "material-1"
          }
        ]);
      tx.spotProcurementLine.findMany.mockResolvedValue(
        anomaly.lines ?? [frozenRealFormLine()]
      );
      if (anomaly.payment) {
        tx.spotProcurementPayment.findMany.mockResolvedValue([
          { id: "payment-legacy" }
        ]);
      }
      if (anomaly.receipt) {
        tx.spotProcurementReceipt.findUnique.mockResolvedValue({
          id: "receipt-legacy"
        });
      }

      await expect(
        service.withdrawApproval("procurement-1", "material-1", {
          expectedVersionId: "version-1",
          expectedApprovalInstanceId: "approval-1",
          expectedNodeIndex: 1
        })
      ).rejects.toMatchObject({ status: 409 });

      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.create).not.toHaveBeenCalled();
      expect(tx.spotProcurement.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(
        approvalForms.tryRefreshLatestForBusiness
      ).not.toHaveBeenCalled();
    }
  );

  it("rejects a withdrawal when the frozen approval applicant does not match the procurement applicant", async () => {
    const { service, tx, audit } = context();
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 1,
          frozenNodes: [],
          applicantUserId: "different-applicant"
        }
      ]);

    await expect(
      service.withdrawApproval("procurement-1", "material-1", {
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 1
      })
    ).rejects.toMatchObject({ status: 409 });

    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects approval review when the frozen applicant does not match the procurement applicant", async () => {
    const { service, tx, audit } = context("project_manager");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"]
            }
          ],
          applicantUserId: "different-applicant"
        }
      ]);

    await expect(
      service.review("procurement-1", "manager-1", {
        decision: "approve",
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      })
    ).rejects.toMatchObject({ status: 409 });

    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", []],
    [
      "duplicate",
      [
        {
          id: "approval-2",
          status: "approval_pending",
          currentNodeIndex: 1,
          frozenNodes: [],
          applicantUserId: "material-1"
        },
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 1,
          frozenNodes: [],
          applicantUserId: "material-1"
        }
      ]
    ]
  ])(
    "fails withdrawal closed for a %s pending approval instance set",
    async (_label, approvals) => {
      const { service, tx, audit, approvalForms } = context();
      tx.$queryRaw
        .mockResolvedValueOnce([procurement("approval_pending")])
        .mockResolvedValueOnce([version("approval_pending")])
        .mockResolvedValueOnce(approvals);

      await expect(
        service.withdrawApproval("procurement-1", "material-1", {
          expectedVersionId: "version-1",
          expectedApprovalInstanceId: "approval-1",
          expectedNodeIndex: 1
        })
      ).rejects.toMatchObject({ status: 409 });

      const approvalLockSql = tx.$queryRaw.mock.calls[2]?.[0] as {
        strings?: readonly string[];
      };
      const approvalLockText =
        approvalLockSql.strings?.join(" ") ?? "";
      expect(approvalLockText).toContain(
        'ORDER BY "updatedAt" DESC, "id" DESC'
      );
      expect(approvalLockText).toContain("FOR UPDATE");
      expect(approvalLockText).not.toContain("LIMIT 1");
      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
      expect(tx.spotProcurement.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(
        approvalForms.tryRefreshLatestForBusiness
      ).not.toHaveBeenCalled();
    }
  );

  it("rejects a row-lock-serialized duplicate review before it crosses into the actor's next role", async () => {
    const { service, tx, audit } = context();
    tx.projectMember.findMany.mockResolvedValue([
      { positionKey: "material_director" },
      { positionKey: "project_manager" }
    ]);
    const frozenNodes = [
      {
        name: "物资主管审批",
        mode: "any",
        roleKeys: ["material_director"]
      },
      {
        name: "项目经理审批",
        mode: "any",
        roleKeys: ["project_manager"]
      }
    ];
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes,
          applicantUserId: "material-1"
        }
      ]);
    queueActiveSignature(tx.$queryRaw, "dual-role-1");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 1,
          frozenNodes: [
            { ...frozenNodes[0], approvedRoleKeys: ["material_director"] },
            frozenNodes[1]
          ],
          applicantUserId: "material-1"
        }
      ]);
    const frozenRequest = {
      decision: "approve" as const,
      expectedVersionId: "version-1",
      expectedApprovalInstanceId: "approval-1",
      expectedNodeIndex: 0
    };

    await expect(
      service.review("procurement-1", "dual-role-1", frozenRequest)
    ).resolves.toMatchObject({ status: "approval_pending" });
    await expect(
      service.review("procurement-1", "dual-role-1", frozenRequest)
    ).rejects.toMatchObject({
      status: 409
    });

    expect(tx.approvalActionLog.create).toHaveBeenCalledTimes(1);
    expect(tx.approvalInstance.update).toHaveBeenCalledTimes(1);
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "version",
      {
        decision: "approve",
        expectedVersionId: "version-stale",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      }
    ],
    [
      "approval instance",
      {
        decision: "reject",
        comment: "资料不完整",
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-stale",
        expectedNodeIndex: 0
      }
    ],
    [
      "approval node",
      {
        decision: "approve",
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 1
      }
    ]
  ])("rejects a stale expected %s with zero writes", async (_label, coordinates) => {
    const { service, tx, audit, approvalForms } = context("project_manager");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"]
            }
          ],
          applicantUserId: "applicant-1"
        }
      ]);

    await expect(
      service.review("procurement-1", "manager-1", coordinates as never)
    ).rejects.toMatchObject({
      status: 409
    });

    const approvalLockSql = tx.$queryRaw.mock.calls[2]?.[0] as {
      strings?: readonly string[];
    };
    const approvalLockText = approvalLockSql.strings?.join(" ") ?? "";
    expect(approvalLockText).toContain(
      'ORDER BY "updatedAt" DESC, "id" DESC'
    );
    expect(approvalLockText).toContain("FOR UPDATE");
    expect(approvalLockText).not.toContain("LIMIT 1");
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
    expect(tx.spotProcurement.updateMany).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceiptRevision.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(approvalForms.tryRefreshLatestForBusiness).not.toHaveBeenCalled();
  });

  it.each([
    [
      "non-node reviewer with wrong coordinates",
      "finance_director",
      "finance-director-1",
      "applicant-1",
      {
        expectedVersionId: "version-stale",
        expectedApprovalInstanceId: "approval-stale",
        expectedNodeIndex: 9
      }
    ],
    [
      "non-node reviewer with correctly guessed coordinates",
      "finance_director",
      "finance-director-1",
      "applicant-1",
      {
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      }
    ],
    [
      "ordinary self-reviewer with wrong coordinates",
      "project_manager",
      "manager-1",
      "manager-1",
      {
        expectedVersionId: "version-stale",
        expectedApprovalInstanceId: "approval-stale",
        expectedNodeIndex: 9
      }
    ],
    [
      "ordinary self-reviewer with correctly guessed coordinates",
      "project_manager",
      "manager-1",
      "manager-1",
      {
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-1",
        expectedNodeIndex: 0
      }
    ]
  ])(
    "rejects unauthorized or stale review without writes for %s",
    async (_label, roleKey, actorUserId, applicantUserId, coordinates) => {
      const { service, tx, audit, approvalForms } = context(roleKey);
      tx.$queryRaw
        .mockResolvedValueOnce([procurement("approval_pending")])
        .mockResolvedValueOnce([version("approval_pending")])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "项目经理审批",
                mode: "any",
                roleKeys: ["project_manager"]
              }
            ],
            applicantUserId
          }
        ]);

      await expect(
        service.review("procurement-1", actorUserId, {
          decision: "approve",
          ...coordinates
        } as never)
      ).rejects.toMatchObject({
        status: actorUserId === applicantUserId ? 409 : 403
      });

      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementVersion.updateMany).not.toHaveBeenCalled();
      expect(tx.spotProcurement.update).not.toHaveBeenCalled();
      expect(tx.spotProcurement.updateMany).not.toHaveBeenCalled();
      expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
      expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
      expect(tx.spotProcurementReceiptRevision.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(approvalForms.tryRefreshLatestForBusiness).not.toHaveBeenCalled();
    }
  );

  it("fails closed with zero writes when the current version has two pending approval instances", async () => {
    const { service, tx, audit, approvalForms } = context("project_manager");
    const frozenNodes = [
      {
        name: "项目经理审批",
        mode: "any",
        roleKeys: ["project_manager"]
      }
    ];
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approval_pending")])
      .mockResolvedValueOnce([version("approval_pending")])
      .mockResolvedValueOnce([
        {
          id: "approval-2",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes,
          applicantUserId: "applicant-1"
        },
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          frozenNodes,
          applicantUserId: "applicant-1"
        }
      ]);

    await expect(
      service.review("procurement-1", "manager-1", {
        decision: "approve",
        expectedVersionId: "version-1",
        expectedApprovalInstanceId: "approval-2",
        expectedNodeIndex: 0
      })
    ).rejects.toMatchObject({
      status: 409
    });

    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
    expect(tx.spotProcurement.updateMany).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementReceiptRevision.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(approvalForms.tryRefreshLatestForBusiness).not.toHaveBeenCalled();
  });

  it("preserves the approved v2 request and purchase task before any revision preparation or write", async () => {
    const { service, tx, audit } = context("material_staff");
    tx.$queryRaw.mockResolvedValueOnce([procurement("approved_in_progress")])
      .mockResolvedValueOnce([{...version("approved"),requestProtocolVersion:2}]);
    await expect(service.createVersion("procurement-1", "material-1", {...realFormDraft,changeReason:"新增需求"}))
      .rejects.toMatchObject({status:409,message:"申请已全部批准，请另建申请补充需求，不能修订撤回采购待办"});
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementVersion.create).not.toHaveBeenCalled();
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.findMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("refuses a normal procurement version change after any real payment", async () => {
    const { service, tx } = context("material_staff");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approved_in_progress")])
      .mockResolvedValueOnce([version("approved")]);
    tx.spotProcurementPayment.findMany.mockResolvedValue([{ id: "payment-1", status: "paid" }]);
    tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({ id: "execution-1" });

    await expect(
      service.createVersion("procurement-1", "material-1", {
        ...realFormDraft,
        changeReason: "材料范围发生变化"
      })
    ).rejects.toEqual(
      expect.objectContaining<Partial<ConflictException>>({
        message: "采购已发生真实付款，不能通过普通版本变更覆盖既有事实"
      })
    );
  });

  it("keeps normal voiding available only before real payment", async () => {
    const { service, tx } = context("project_manager");
    mockAbandonmentLocks(tx, {
      root: procurement("approved_in_progress"),
      payments: [{
        id: "payment-1",
        status: "draft",
        submittedAt: null,
        supplierBalanceAmountCents: 0n
      }],
      executions: [{ id: "execution-1" }]
      ,lockCurrentVersion: false
    });

    await expect(
      service.voidProcurement(
        "procurement-1",
        "manager-1",
        "已付款，改走异常终止"
      )
    ).rejects.toMatchObject({ message: "采购已发生实际付款历史，不能放弃或撤销" });
  });

  it("deletes a never-submitted procurement draft with database audit retained", async () => {
    const { service, tx } = context("material_staff");
    mockAbandonmentLocks(tx);
    tx.$queryRaw.mockResolvedValueOnce([{ deleted: true }]);

    await expect(
      service.abandonDraft("procurement-1", "material-1", {
        action: "delete_pristine_draft"
      })
    ).resolves.toMatchObject({
      status: "deleted",
      action: "delete_pristine_draft",
      idempotent: false
    });
    expect(tx.spotProcurementVersion.update).not.toHaveBeenCalled();
    expect(tx.spotProcurement.updateMany).not.toHaveBeenCalled();
    expect(tx.$queryRaw.mock.calls.some(([query]) => query.strings.join("").includes("jg_delete_unsubmitted_spot_procurement"))).toBe(true);
  });

  it("requires abandonment with a reason when any procurement version was submitted", async () => {
    const { service, tx } = context("material_staff");
    mockAbandonmentLocks(tx, {
      versions: [
        { id: "version-0", submittedAt: new Date("2026-07-18T00:00:00.000Z") },
        { id: "version-1", submittedAt: null }
      ],
      approvals: [{
        id: "approval-1",
        businessType: "spot_procurement_version",
        status: "returned_to_applicant"
      }],
      approvalActions: [{ id: "action-1" }]
    });
    await expect(
      service.abandonDraft("procurement-1", "material-1", {
        action: "delete_pristine_draft"
      })
    ).rejects.toThrow("只能放弃申请");

    const second = context("material_staff");
    mockAbandonmentLocks(second.tx, {
      versions: [
        { id: "version-0", submittedAt: new Date("2026-07-18T00:00:00.000Z") },
        { id: "version-1", submittedAt: null }
      ],
      approvals: [{
        id: "approval-1",
        businessType: "spot_procurement_version",
        status: "returned_to_applicant"
      }],
      approvalActions: [{ id: "action-1" }]
    });
    await expect(
      second.service.abandonDraft("procurement-1", "material-1", {
        action: "abandon_application",
        reason: "   "
      })
    ).rejects.toThrow("必须填写原因");
  });

  it("allows only the current handler who still has a material role", async () => {
    const other = context("material_staff");
    other.tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([version()]);
    await expect(
      other.service.abandonDraft("procurement-1", "other-material-user", {
        action: "delete_pristine_draft"
      })
    ).rejects.toThrow("只有当前采购经办人");

    const noRole = context("employee");
    noRole.tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([version()]);
    await expect(
      noRole.service.abandonDraft("procurement-1", "material-1", {
        action: "delete_pristine_draft"
      })
    ).rejects.toThrow("不再具备物资岗位");
  });

  it("invalidates only safe child drafts, revokes receipt delegation, and closes returned approvals", async () => {
    const { service, tx } = context("material_staff");
    mockAbandonmentLocks(tx, {
      versions: [
        { id: "version-0", submittedAt: new Date("2026-07-18T00:00:00.000Z") },
        { id: "version-1", submittedAt: null }
      ],
      payments: [{
        id: "payment-draft",
        status: "draft",
        submittedAt: null,
        supplierBalanceAmountCents: 0n
      }],
      approvals: [{
        id: "approval-returned",
        businessType: "spot_procurement_version",
        status: "returned_to_applicant"
      }],
      receipt: {
        id: "receipt-1",
        status: "draft",
        currentRevisionNo: 1,
        firstSubmittedAt: null,
        submittedAt: null,
        invalidatedAt: null
      },
      delegations: [{ id: "delegation-1", revokedAt: null }]
    });

    await service.abandonDraft("procurement-1", "material-1", {
      action: "abandon_application",
      reason: "现场需求已取消"
    });

    expect(tx.spotProcurementPayment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ["payment-draft"] }, submittedAt: null })
      })
    );
    expect(tx.spotProcurementReceipt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "invalidated" })
      })
    );
    expect(tx.spotProcurementReceiptDelegation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["delegation-1"] }, revokedAt: null }
      })
    );
    expect(tx.approvalInstance.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["approval-returned"] },
        status: {
          in: ["approval_pending", "in_progress", "returned_to_applicant"]
        }
      },
      data: { status: "cancelled" }
    });
  });

  it("releases only the residual reserved balance once before deleting a child draft", async () => {
    const { service, tx, balances } = context("material_staff");
    mockAbandonmentLocks(tx, {
      root: { ...procurement(), supplierKey: "party:supplier-1" } as never,
      payments: [{
        id: "payment-draft",
        status: "draft",
        submittedAt: null,
        supplierBalanceAmountCents: 100n
      }],
      reservations: [{
        accountId: "balance-account-1",
        paymentId: "payment-draft",
        amountCents: 100n,
        releasedAmountCents: 40n,
        status: "reserved"
      }]
    });

    tx.$queryRaw.mockResolvedValueOnce([{ deleted: true }]);
    await service.abandonDraft("procurement-1", "material-1", {
      action: "delete_pristine_draft"
    });

    expect(balances.releaseForShortage).toHaveBeenCalledTimes(1);
    expect(balances.releaseForShortage).toHaveBeenCalledWith(tx, {
      paymentId: "payment-draft",
      expectedReservedAmountCents: 100n,
      releaseAmountCents: 60n,
      expectedProjectId: "project-1",
      expectedSupplierKey: "party:supplier-1",
      actorUserId: "material-1",
      reason: "删除从未提交的采购草稿"
    });
  });

  it.each([
    ["submitted payment", { payments: [{ id: "payment-1", status: "approval_pending", submittedAt: new Date(), supplierBalanceAmountCents: 0n }] }, "正式付款申请"],
    ["executed balance", { payments: [{ id: "payment-1", status: "draft", submittedAt: null, supplierBalanceAmountCents: 100n }], reservations: [{ accountId: "balance-account-1", paymentId: "payment-1", amountCents: 100n, releasedAmountCents: 0n, status: "executed" }] }, "余额抵扣"],
    ["submitted receipt", { receipt: { id: "receipt-1", status: "submitted", currentRevisionNo: 1, firstSubmittedAt: new Date(), submittedAt: new Date(), invalidatedAt: null } }, "收货单已提交"],
    ["discrepancy", { discrepancies: [{ id: "discrepancy-1" }] }, "收货差异"],
    ["refund", { refunds: [{ id: "refund-1" }] }, "退款事实"],
    ["archive", { archiveRecords: [{ id: "archive-1" }] }, "归档证据"]
  ])("fails closed on %s facts", async (_name, options, message) => {
    const { service, tx } = context("material_staff");
    mockAbandonmentLocks(tx, options as never);
    await expect(
      service.abandonDraft("procurement-1", "material-1", {
        action: "delete_pristine_draft"
      })
    ).rejects.toThrow(message as string);
    expect(tx.spotProcurement.updateMany).not.toHaveBeenCalled();
  });

  it("returns an existing abandonment without releasing or auditing twice", async () => {
    const { service, tx, audit, balances } = context("material_staff");
    tx.$queryRaw.mockResolvedValueOnce([{
      ...procurement("abandoned"),
      abandonedAt: new Date("2026-07-19T10:00:00.000Z"),
      abandonedByUserId: "material-1",
      abandonReason: "现场取消"
    }]);

    await expect(
      service.abandonDraft("procurement-1", "material-1", {
        action: "abandon_application",
        reason: "现场取消"
      })
    ).resolves.toMatchObject({ status: "abandoned", idempotent: true });
    expect(balances.releaseForShortage).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("lets the handler request paid-procurement termination and makes the same request idempotent", async () => {
    const { service, tx } = context("material_staff");
    const request = { reason: "商户无法继续供货，需要终止" };
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approved_in_progress")])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([procurement("approved_in_progress")])
      .mockResolvedValueOnce([
        {
          id: "termination-1",
          procurementId: "procurement-1",
          status: "requested",
          reason: request.reason,
          requestedByUserId: "material-1",
          requestedAt: new Date("2026-07-18T08:00:00.000Z"),
          confirmedByUserId: null,
          confirmedAt: null
        }
      ]);
    tx.spotProcurementPayment.findMany.mockResolvedValue([
      { id: "payment-1" }
    ]);
    tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({
      id: "execution-1"
    });

    const first = await service.requestAbnormalTermination(
      "procurement-1",
      "material-1",
      request
    );
    const replay = await service.requestAbnormalTermination(
      "procurement-1",
      "material-1",
      request
    );

    expect(first).toEqual(replay);
    expect(
      tx.spotProcurementAbnormalTermination.create
    ).toHaveBeenCalledWith({
      data: expect.objectContaining({
        procurementId: "procurement-1",
        status: "requested",
        reason: request.reason,
        requestedByUserId: "material-1"
      })
    });
    expect(
      tx.spotProcurementAbnormalTermination.create
    ).toHaveBeenCalledTimes(1);
  });

  it("only lets the finance director confirm once and locks the procurement as abnormally terminated", async () => {
    const { service, tx } = context("finance_director");
    const termination = {
      id: "termination-1",
      procurementId: "procurement-1",
      status: "requested",
      reason: "商户无法继续供货",
      requestedByUserId: "material-1",
      requestedAt: new Date("2026-07-18T08:00:00.000Z"),
      confirmedByUserId: null,
      confirmedAt: null
    };
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("approved_in_progress")])
      .mockResolvedValueOnce([termination]);
    tx.spotProcurementPayment.findMany.mockResolvedValue([
      { id: "payment-1" }
    ]);
    tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({
      id: "execution-1"
    });

    const result = await service.confirmAbnormalTermination(
      "procurement-1",
      "finance-director-1",
      { confirmTermination: true }
    );

    expect(result).toMatchObject({ status: "confirmed" });
    expect(
      tx.spotProcurementAbnormalTermination.updateMany
    ).toHaveBeenCalledWith({
      where: { id: "termination-1", status: "requested" },
      data: expect.objectContaining({
        status: "confirmed",
        confirmedByUserId: "finance-director-1"
      })
    });
    expect(tx.spotProcurement.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: "procurement-1",
        status: "approved_in_progress"
      }),
      data: { status: "abnormally_terminated" }
    });

    tx.$queryRaw
      .mockResolvedValueOnce([procurement("abnormally_terminated")]);
    await expect(
      service.confirmAbnormalTermination(
        "procurement-1",
        "finance-director-1",
        { confirmTermination: true }
      )
    ).rejects.toEqual(
      new ConflictException("零星采购已经异常终止")
    );
  });

  it("rejects termination before actual payment and confirmation by a project manager", async () => {
    const noPayment = context("material_staff");
    noPayment.tx.$queryRaw.mockResolvedValueOnce([
      procurement("approved_in_progress")
    ]);
    noPayment.tx.spotProcurementPayment.findMany.mockResolvedValue([
      { id: "payment-1" }
    ]);
    noPayment.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue(null);
    await expect(
      noPayment.service.requestAbnormalTermination(
        "procurement-1",
        "material-1",
        { reason: "尚未实际付款" }
      )
    ).rejects.toEqual(
      new ConflictException("采购尚未发生真实付款，不能异常终止")
    );

    const manager = context("project_manager");
    manager.tx.$queryRaw.mockResolvedValueOnce([
      procurement("approved_in_progress")
    ]);
    await expect(
      manager.service.confirmAbnormalTermination(
        "procurement-1",
        "manager-1",
        { confirmTermination: true }
      )
    ).rejects.toMatchObject({
      message: "只有本项目财务主管可以确认异常终止"
    });
  });

  it("blocks abnormal termination while any child spot payment is approval_pending or approved_pending_payment", async () => {
    const reqCtx = context("material_staff");
    reqCtx.tx.$queryRaw.mockResolvedValueOnce([procurement("approved_in_progress")]);
    reqCtx.tx.spotProcurementPayment.findMany.mockResolvedValue([
      { id: "payment-paid", status: "paid" },
      { id: "payment-pending", status: "approval_pending" }
    ]);
    reqCtx.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({ id: "exec-paid-1" });
    await expect(
      reqCtx.service.requestAbnormalTermination("procurement-1", "material-1", {
        reason: "商户失联"
      })
    ).rejects.toEqual(
      new ConflictException("当前采购存在审批中或已批待付的付款申请，请先撤回、驳回或作废后再异常终止")
    );

    const confirmCtx = context("finance_director");
    confirmCtx.tx.$queryRaw.mockResolvedValueOnce([procurement("approved_in_progress")]);
    confirmCtx.tx.spotProcurementPayment.findMany.mockResolvedValue([
      { id: "payment-paid", status: "paid" },
      { id: "payment-wait-pay", status: "approved_pending_payment" }
    ]);
    confirmCtx.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({ id: "exec-paid-1" });
    await expect(
      confirmCtx.service.confirmAbnormalTermination("procurement-1", "finance-director-1", {
        confirmTermination: true
      })
    ).rejects.toEqual(
      new ConflictException("当前采购存在审批中或已批待付的付款申请，请先撤回、驳回或作废后再异常终止")
    );

    // 零真实付款但存在审批中付款单时，优先提示“采购尚未发生真实付款，不能异常终止”
    const zeroPaidCtx = context("material_staff");
    zeroPaidCtx.tx.$queryRaw.mockResolvedValueOnce([procurement("approved_in_progress")]);
    zeroPaidCtx.tx.spotProcurementPayment.findMany.mockResolvedValue([
      { id: "payment-pending-only", status: "approval_pending" }
    ]);
    zeroPaidCtx.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue(null);
    await expect(
      zeroPaidCtx.service.requestAbnormalTermination("procurement-1", "material-1", {
        reason: "尚未实际付款"
      })
    ).rejects.toEqual(
      new ConflictException("采购尚未发生真实付款，不能异常终止")
    );
  });

  it("P1-8: blocks abnormal termination when a child payment is partially_paid or a linked reimbursement is active", async () => {
    // 1. partially_paid payment blocks requestAbnormalTermination and confirmAbnormalTermination
    const reqPartial = context("material_staff");
    reqPartial.tx.$queryRaw.mockResolvedValueOnce([procurement("approved_in_progress")]);
    reqPartial.tx.spotProcurementPayment.findMany.mockResolvedValue([
      { id: "payment-partial", status: "partially_paid" }
    ]);
    reqPartial.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({ id: "exec-1" });
    await expect(
      reqPartial.service.requestAbnormalTermination("procurement-1", "material-1", {
        reason: "商户中断供货"
      })
    ).rejects.toEqual(
      new ConflictException(
        "当前采购存在部分实付的付款申请，请先完成剩余实付或办理差额取消/核销后再异常终止"
      )
    );

    const confirmPartial = context("finance_director");
    confirmPartial.tx.$queryRaw.mockResolvedValueOnce([procurement("approved_in_progress")]);
    confirmPartial.tx.spotProcurementPayment.findMany.mockResolvedValue([
      { id: "payment-partial", status: "partially_paid" }
    ]);
    confirmPartial.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({ id: "exec-1" });
    await expect(
      confirmPartial.service.confirmAbnormalTermination("procurement-1", "finance-director-1", {
        confirmTermination: true
      })
    ).rejects.toEqual(
      new ConflictException(
        "当前采购存在部分实付的付款申请，请先完成剩余实付或办理差额取消/核销后再异常终止"
      )
    );

    // 2. in-flight linked reimbursements (approval_pending / approved_pending_payment / partially_paid) block abnormal termination
    const attachLinkedClaims = (
      tx: Record<string, unknown>,
      claims: Array<{ mode: "legacy" | "link"; status: string }>
    ) => {
      Object.assign(tx, {
        expenseClaim: {
          count: jest.fn(async ({ where }: { where: { status: { in: string[] } } }) =>
            claims.filter((c) => c.mode === "legacy" && where.status.in.includes(c.status)).length
          )
        },
        expenseClaimProcurementLink: {
          count: jest.fn(
            async ({ where }: { where: { expenseClaim: { status: { in: string[] } } } }) =>
              claims.filter(
                (c) => c.mode === "link" && where.expenseClaim.status.in.includes(c.status)
              ).length
          )
        }
      });
    };

    for (const blockingStatus of ["approval_pending", "approved_pending_payment", "partially_paid"] as const) {
      const legacyBlock = context("finance_director");
      legacyBlock.tx.$queryRaw.mockResolvedValueOnce([procurement("approved_in_progress")]);
      legacyBlock.tx.spotProcurementPayment.findMany.mockResolvedValue([
        { id: "payment-paid", status: "paid" }
      ]);
      legacyBlock.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({ id: "exec-1" });
      attachLinkedClaims(legacyBlock.tx, [{ mode: "legacy", status: blockingStatus }]);
      await expect(
        legacyBlock.service.confirmAbnormalTermination("procurement-1", "finance-director-1", {
          confirmTermination: true
        })
      ).rejects.toEqual(
        new ConflictException("当前仍有审批中、已批待付或部分实付的零星材料垫付报销，不能确认异常终止")
      );

      const linkBlock = context("material_staff");
      linkBlock.tx.$queryRaw.mockResolvedValueOnce([procurement("approved_in_progress")]);
      linkBlock.tx.spotProcurementPayment.findMany.mockResolvedValue([
        { id: "payment-paid", status: "paid" }
      ]);
      linkBlock.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({ id: "exec-1" });
      attachLinkedClaims(linkBlock.tx, [{ mode: "link", status: blockingStatus }]);
      await expect(
        linkBlock.service.requestAbnormalTermination("procurement-1", "material-1", {
          reason: "商户中断供货"
        })
      ).rejects.toEqual(
        new ConflictException("当前仍有审批中、已批待付或部分实付的零星材料垫付报销，不能发起异常终止")
      );
    }

    // 3. already-settled (paid / offset_completed) linked reimbursements MUST allow abnormal termination
    for (const settledStatus of ["paid", "offset_completed"] as const) {
      const reqAllowed = context("material_staff");
      reqAllowed.tx.$queryRaw
        .mockResolvedValueOnce([procurement("approved_in_progress")])
        .mockResolvedValueOnce([]);
      reqAllowed.tx.spotProcurementPayment.findMany.mockResolvedValue([
        { id: "payment-paid", status: "paid" }
      ]);
      reqAllowed.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({ id: "exec-1" });
      attachLinkedClaims(reqAllowed.tx, [
        { mode: "legacy", status: settledStatus },
        { mode: "link", status: settledStatus }
      ]);
      await expect(
        reqAllowed.service.requestAbnormalTermination("procurement-1", "material-1", {
          reason: "已结清垫付后异常终止"
        })
      ).resolves.toMatchObject({ status: "requested" });

      const confirmAllowed = context("finance_director");
      confirmAllowed.tx.$queryRaw
        .mockResolvedValueOnce([procurement("approved_in_progress")])
        .mockResolvedValueOnce([
          {
            id: "termination-1",
            procurementId: "procurement-1",
            status: "requested",
            reason: "已结清垫付后异常终止",
            requestedByUserId: "material-1",
            requestedAt: new Date("2026-07-18T08:00:00.000Z"),
            confirmedByUserId: null,
            confirmedAt: null
          }
        ]);
      confirmAllowed.tx.spotProcurementPayment.findMany.mockResolvedValue([
        { id: "payment-paid", status: "paid" }
      ]);
      confirmAllowed.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue({ id: "exec-1" });
      attachLinkedClaims(confirmAllowed.tx, [
        { mode: "legacy", status: settledStatus },
        { mode: "link", status: settledStatus }
      ]);
      await expect(
        confirmAllowed.service.confirmAbnormalTermination("procurement-1", "finance-director-1", {
          confirmTermination: true
        })
      ).resolves.toMatchObject({ status: "confirmed" });
    }
  });
});


it("并联申请允许项目经理先同意，仍等待物资主管", async () => {
  const { service, tx } = context("project_manager");
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")])
    .mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{ id: "approval-1", status: "approval_pending", currentNodeIndex: 0,
      applicantUserId: "material-1", frozenNodes: [
        { name: "物资主管", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel" },
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel" }
      ] }]);
  tx.$queryRaw.mockResolvedValueOnce([{projectId: "project-1", userId: "manager-1", roleKey: "project_manager", userIsActive: true}]);
  queueActiveSignature(tx.$queryRaw);
  await expect(service.review("procurement-1", "manager-1", {
    decision: "approve", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 1
  })).resolves.toMatchObject({ status: "approval_pending", versionStatus: "approval_pending" });
});


it("缺岗仍可提交，新轮冻结串联职责协议", async () => {
  const { service, tx } = context();
  tx.$queryRaw.mockResolvedValueOnce([procurement()]).mockResolvedValueOnce([version()]);
  mockConfiguredApprovalAssignments(tx);
  await expect(service.submit("procurement-1", "material-1")).resolves.toMatchObject({ status: "approval_pending" });
  expect(tx.approvalInstance.create).toHaveBeenCalledWith({data: expect.objectContaining({ frozenNodes: [
    { name: "项目经理审批", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
    { name: "物资部主管审批", mode: "any", roleKeys: ["material_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
  ] })});
});


it("并联任一驳回直接回到可编辑新草稿，保留原制单人", async () => {
  const { service, tx } = context("project_manager");
  tx.spotProcurementVersion.create.mockImplementation(async ({ data }) => ({ ...version(), ...data, id: "version-2" }));
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{ id: "approval-1", status: "approval_pending", currentNodeIndex: 0, applicantUserId: "material-1", frozenNodes: [
      {name: "物资", mode: "any", roleKeys: ["material_director"], approvedRoleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"},
      {name: "项目", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel"}
    ] }]);
  tx.$queryRaw.mockResolvedValueOnce([{projectId: "project-1", userId: "manager-1", roleKey: "project_manager", userIsActive: true}]);
  await expect(service.review("procurement-1", "manager-1", {
    decision: "reject", comment: "请修改需求", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 1
  })).resolves.toMatchObject({ status: "draft", versionStatus: "draft", currentVersionId: "version-2" });
});

it("经理先办后物资主管完成最后职责，才转入采购后继", async () => {
  const { service, tx } = context("material_director");
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{ id: "approval-1", status: "approval_pending", currentNodeIndex: 0, applicantUserId: "material-1", frozenNodes: [
      {name: "物资", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"},
      {name: "项目", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel"}
    ] }]);
  tx.$queryRaw.mockResolvedValueOnce([{projectId: "project-1", userId: "director-1", roleKey: "material_director", userIsActive: true}]).mockResolvedValueOnce([]);
  queueActiveSignature(tx.$queryRaw);
  await expect(service.review("procurement-1", "director-1", {
    decision: "approve", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 0
  })).resolves.toMatchObject({ status: "approved_in_progress", versionStatus: "approved" });
});

it("兼岗人员不能再次处理已经同意的同一职责", async () => {
  const { service, tx } = context("material_director");
  tx.projectMember.findMany.mockResolvedValue([{positionKey: "material_director"}, {positionKey: "project_manager"}]);
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{ id: "approval-1", status: "approval_pending", currentNodeIndex: 1, applicantUserId: "material-1", frozenNodes: [
      {name: "物资", mode: "any", roleKeys: ["material_director"], approvedRoleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"},
      {name: "项目", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel"}
    ] }]);
  await expect(service.review("procurement-1", "both-1", {
    decision: "approve", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 0
  })).rejects.toMatchObject({status: 409});
});


it("合成HTTP并联经理职责可先同意，错误职责不越权", async () => {
  const { service, tx } = context("project_manager");
  const round = { id: "approval-1", status: "approval_pending", currentNodeIndex: 0, applicantUserId: "material-1", frozenNodes: [
    {name: "物资", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"},
    {name: "项目", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel"}
  ] };
  const module = await Test.createTestingModule({ controllers: [SpotProcurementController], providers: [
    {provide: SpotProcurementApplicationService, useValue: service},
    {provide: SpotProcurementReadService, useValue: null},
    {provide: SpotProcurementSettlementService, useValue: null},
    {provide: SpotProcurementPaymentService, useValue: null}
  ] }).compile();
  const app = module.createNestApplication({logger: false});
  app.use((request: { user?: { id: string } }, _response: unknown, next: () => void) => { request.user = {id: "manager-1"}; next(); });
  app.useGlobalPipes(createApiValidationPipe());
  await app.listen(0, "127.0.0.1");
  try {
    const url = `${await app.getUrl()}/spot-procurements/procurement-1/approval`;
    const post = (index: number) => fetch(url, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({decision: "approve", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: index})});
    tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")]).mockResolvedValueOnce([round]);
    tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect((await post(0)).status).toBe(403);
    tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")]).mockResolvedValueOnce([round]);
    tx.$queryRaw.mockResolvedValueOnce([{projectId: "project-1", userId: "manager-1", roleKey: "project_manager", userIsActive: true}]);
    queueActiveSignature(tx.$queryRaw);
    const response = await post(1);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({status: "approval_pending", versionStatus: "approval_pending"});
  } finally { await app.close(); }
});

it("停用或调离后的旧链接不能用旧岗位上下文驳回并联申请", async () => {
  const {service, tx} = context("project_manager");
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{id: "approval-1", status: "approval_pending", currentNodeIndex: 0, applicantUserId: "material-1", frozenNodes: [
      {name: "物资主管", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"},
      {name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel"}
    ]}]).mockResolvedValueOnce([]);
  await expect(service.review("procurement-1", "manager-1", {decision: "reject", comment: "旧链接办理", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 1})).rejects.toMatchObject({status: 403});
});

it.each(["approve", "reject", "return_to_applicant"] as const)("本人%s缺少自审原因时拒绝办理", async (decision) => {
  const {service, tx} = context("project_manager");
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{id: "approval-1", status: "approval_pending", currentNodeIndex: 0, applicantUserId: "material-1", frozenNodes: [
      {name: "物资主管", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"},
      {name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel"}
    ]}]).mockResolvedValueOnce([{projectId: "project-1", userId: "material-1", roleKey: "project_manager", userIsActive: true}]);
  await expect(service.review("procurement-1", "material-1", {decision, comment: "本人办理", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 1})).rejects.toThrow("请填写自审原因");
});


it("本人逐职责审批带自审原因和本人密码后可以办理", async () => {
  const {service, tx} = context("project_manager");
  tx.user.findUnique.mockResolvedValue({id: "material-1", name: "制单人", departmentId: "department-1", isActive: true, passwordHash: await hash("synthetic-current-password", 4)} as never);
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{id: "approval-1", status: "approval_pending", currentNodeIndex: 0, applicantUserId: "material-1", frozenNodes: [
      {name: "物资主管", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"},
      {name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel"}
    ]}]).mockResolvedValueOnce([{projectId: "project-1", userId: "material-1", roleKey: "project_manager", userIsActive: true}]);
  queueActiveSignature(tx.$queryRaw, "material-1");
  await expect(service.review("procurement-1", "material-1", {decision: "approve", selfReviewReason: "兼任项目经理，核对本职责", confirmationPassword: "synthetic-current-password", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 1} as never)).resolves.toMatchObject({status: "approval_pending"});
});

it("有效临时委托只办理指定的未完成职责并使用实办人签名", async () => {
  const {service, tx} = context("employee");
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{id: "approval-1", status: "approval_pending", currentNodeIndex: 0, applicantUserId: "material-1", frozenNodes: [
      {name: "物资主管", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"},
      {name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel"}
    ]}]).mockResolvedValueOnce([])
    .mockResolvedValueOnce([{id: "delegation-1", fromUserId: "manager-1"}])
    .mockResolvedValueOnce([{projectId: "project-1", userId: "manager-1", roleKey: "project_manager", userIsActive: true}]);
  queueActiveSignature(tx.$queryRaw, "delegate-1");
  await expect(service.review("procurement-1", "delegate-1", {decision: "approve", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 1})).resolves.toMatchObject({status: "approval_pending"});
});

it.each([undefined, "wrong-password"])("新并联本人办理缺少或错误密码不能写入：%s", async password => {
  const {service, tx} = context("project_manager");
  tx.user.findUnique.mockResolvedValue({id:"material-1",name:"制单人",isActive:true,passwordHash:await hash("synthetic-current-password",4)} as never);
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{id:"approval-1",status:"approval_pending",currentNodeIndex:0,applicantUserId:"material-1",frozenNodes:[
      {name:"物资主管",mode:"any",roleKeys:["material_director"],protocolVersion:1,executionMode:"parallel"},
      {name:"项目经理",mode:"any",roleKeys:["project_manager"],protocolVersion:1,executionMode:"parallel"}
    ]}]).mockResolvedValueOnce([{projectId:"project-1",userId:"material-1",roleKey:"project_manager",userIsActive:true}]);
  await expect(service.review("procurement-1","material-1",{decision:"approve",selfReviewReason:"核对本职责",confirmationPassword:password,expectedVersionId:"version-1",expectedApprovalInstanceId:"approval-1",expectedNodeIndex:1})).rejects.toThrow(password ? "密码不正确" : "当前密码");
  expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  expect(tx.spotProcurement.update).not.toHaveBeenCalled();
});

it.each([false, true])("受托人无有效委托或委托人已失去职责均零写入：%s", async hasMandate => {
  const {service, tx}=context("employee");
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([version("approval_pending")])
    .mockResolvedValueOnce([{id:"approval-1",status:"approval_pending",currentNodeIndex:0,applicantUserId:"material-1",frozenNodes:[
      {name:"物资主管",mode:"any",roleKeys:["material_director"],protocolVersion:1,executionMode:"parallel"},
      {name:"项目经理",mode:"any",roleKeys:["project_manager"],protocolVersion:1,executionMode:"parallel"}
    ]}]).mockResolvedValueOnce([]).mockResolvedValueOnce(hasMandate ? [{id:"mandate",fromUserId:"former-manager"}] : []).mockResolvedValueOnce([]);
  await expect(service.review("procurement-1","delegate-1",{decision:"approve",expectedVersionId:"version-1",expectedApprovalInstanceId:"approval-1",expectedNodeIndex:1})).rejects.toThrow("当前用户不是本审批节点处理人");
  expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
});

it("PUR-01 v2末岗仅进入项目采购待办，不创建收货或付款草稿", async () => {
  const { service, tx } = context("material_director");
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")]).mockResolvedValueOnce([{...version("approval_pending"), requestProtocolVersion: 2}])
    .mockResolvedValueOnce([{ id: "approval-1", status: "approval_pending", currentNodeIndex: 0, applicantUserId: "material-1", frozenNodes: [
      {name: "物资", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"},
      {name: "项目", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel"}
    ] }]);
  tx.$queryRaw.mockResolvedValueOnce([{projectId: "project-1", userId: "director-1", roleKey: "material_director", userIsActive: true}]).mockResolvedValueOnce([]);
  queueActiveSignature(tx.$queryRaw);
  await expect(service.review("procurement-1", "director-1", {
    decision: "approve", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 0
  })).resolves.toMatchObject({ status: "approved_in_progress", versionStatus: "approved" });
  expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
  expect(tx.spotProcurementReceipt.create).not.toHaveBeenCalled();
  expect(tx.spotProcurementReceiptRevision.create).not.toHaveBeenCalled();
});

it.each(["reject", "return_to_applicant"] as const)("v2 %s 与新草稿在同事务记入退回通知，完成后才尝试发送", async (decision) => {
  const notifications = {
    queueCorrectionInTransaction: jest.fn().mockResolvedValue(undefined),
    dispatchQueued: jest.fn().mockResolvedValue(undefined)
  };
  const {service, tx} = context("material_director", notifications);
  tx.$queryRaw.mockResolvedValueOnce([procurement("approval_pending")])
    .mockResolvedValueOnce([{...version("approval_pending"), requestProtocolVersion: 2}])
    .mockResolvedValueOnce([{id: "approval-1", status: "approval_pending", currentNodeIndex: 0, applicantUserId: "material-1", frozenNodes: [
      {name: "物资", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel"}
    ]}])
    .mockResolvedValueOnce([{projectId: "project-1", userId: "director-1", roleKey: "material_director", userIsActive: true}])
    .mockResolvedValueOnce([]);
  tx.spotProcurementVersion.create.mockResolvedValueOnce({...version("draft"), id: "version-2", versionNo: 2, requestProtocolVersion: 2});

  await expect(service.review("procurement-1", "director-1", {
    decision, comment: "需要补充说明", expectedVersionId: "version-1", expectedApprovalInstanceId: "approval-1", expectedNodeIndex: 0
  })).resolves.toMatchObject({status: "draft", currentVersionId: "version-2"});
  expect(notifications.queueCorrectionInTransaction).toHaveBeenCalledWith(tx,
    expect.objectContaining({id: "approval-1", applicantUserId: "material-1"}), "version-2", 0);
  expect(notifications.queueCorrectionInTransaction.mock.invocationCallOrder[0]).toBeLessThan(notifications.dispatchQueued.mock.invocationCallOrder[0]);
});

describe("Wave 2: SpotProcurement draft projectId switching", () => {
  it("allows initial draft to switch projectId, re-verifies target project permission, and updates SpotProcurement.projectId", async () => {
    const { service, tx } = context("material_staff");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("draft")])
      .mockResolvedValueOnce([{ ...version("draft"), requestProtocolVersion: 2, draftRevision: 1 }]);
    (tx.spotProcurementVersion as Record<string, unknown>).findFirst = jest.fn().mockResolvedValue(null);
    tx.project.findUnique.mockResolvedValue({ id: "project-2", isActive: true, name: "新项目" });
    tx.spotProcurementLine.findMany.mockResolvedValue([frozenRealFormLine()]);
    tx.spotProcurementAttachment.findMany.mockResolvedValue([]);

    const result = await service.updateDraft("procurement-1", "material-1", {
      projectId: "project-2",
      expectedVersionId: "version-1",
      expectedDraftRevision: 1,
      applicationDepartment: "工程部",
      applicationName: "杨帅",
      reason: "切换所属项目",
      lines: [{ materialName: "免烧砖", unit: "块", quantity: "1200" }]
    });

    expect(result.projectId).toBe("project-2");
    expect(tx.spotProcurement.update).toHaveBeenCalledWith({
      where: { id: "procurement-1" },
      data: { projectId: "project-2" }
    });
  });

  it("blocks switching projectId when actor lacks create role on target project", async () => {
    const { service, tx } = context("material_staff");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("draft")])
      .mockResolvedValueOnce([{ ...version("draft"), requestProtocolVersion: 2, draftRevision: 1 }]);
    (tx.spotProcurementVersion as Record<string, unknown>).findFirst = jest.fn().mockResolvedValue(null);
    tx.project.findUnique.mockResolvedValue({ id: "project-2", isActive: true, name: "无权项目" });
    tx.projectMember.findMany
      .mockResolvedValueOnce([{ positionKey: "material_staff" }])
      .mockResolvedValueOnce([{ positionKey: "employee" }]);

    await expect(
      service.updateDraft("procurement-1", "material-1", {
        projectId: "project-2",
        expectedVersionId: "version-1",
        expectedDraftRevision: 1,
        applicationDepartment: "工程部",
        applicationName: "杨帅",
        reason: "尝试越权换项目",
        lines: [{ materialName: "免烧砖", unit: "块", quantity: "1200" }]
      })
    ).rejects.toThrow("当前账号在目标项目不具备零星材料采购创建权限");
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
  });

  it("blocks switching projectId on post-effective change draft (already has approved version)", async () => {
    const { service, tx } = context("material_staff");
    tx.$queryRaw
      .mockResolvedValueOnce([procurement("draft")])
      .mockResolvedValueOnce([{ ...version("draft"), versionNo: 2, requestProtocolVersion: 2, draftRevision: 1 }]);
    (tx.spotProcurementVersion as Record<string, unknown>).findFirst = jest.fn().mockResolvedValue({ id: "version-1" });

    await expect(
      service.updateDraft("procurement-1", "material-1", {
        projectId: "project-2",
        expectedVersionId: "version-1",
        expectedDraftRevision: 1,
        applicationDepartment: "工程部",
        applicationName: "杨帅",
        reason: "变更版本尝试换项目",
        lines: [{ materialName: "免烧砖", unit: "块", quantity: "1200" }]
      })
    ).rejects.toThrow("已审批生效后的采购变更草稿不可修改所属项目");
    expect(tx.spotProcurement.update).not.toHaveBeenCalled();
  });
});
