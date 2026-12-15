import { OperatingTakeoverService } from "./operating-takeover.service";

describe("OperatingTakeoverService", () => {
  it("precheck is read-only and rejects no valid historical expense row", async () => {
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", operatingLedgerEffectiveDate: new Date("2026-08-16T00:00:00.000Z") }) },
      operatingTakeoverRow: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_accountant"]) };
    const definitions = { validateDraft: jest.fn().mockResolvedValue({ valid: true, definitionVersion: 1, errors: [] }) };
    const service = new OperatingTakeoverService(
      prisma as never,
      definitions as never,
      visibility as never,
      {} as never,
      {} as never,
      {} as never
    );

    const result = await service.precheck("project-1", "user-1", {
      sceneKey: "historical_expense",
      rows: [{
        definitionVersion: 1,
        values: {
          businessRef: "历史-001",
          occurredAt: "2026-08-01",
          amountYuan: "100.05",
          counterpartyName: "供应商甲",
          costCategoryCode: "material",
          evidenceLevel: "A",
          sourceDescription: "原始付款凭据"
        }
      }]
    });

    expect(result.zeroWrites).toBe(true);
    expect(result.summary).toMatchObject({ totalRows: 1, readyRows: 1, blockedRows: 0 });
    expect(prisma.operatingTakeoverRow.findMany).toHaveBeenCalledTimes(1);
  });

  it("defaults omitted evidenceLevel to A during precheck and blocks legacy C-grade gap rows", async () => {
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", operatingLedgerEffectiveDate: new Date("2026-08-16T00:00:00.000Z") }) },
      operatingTakeoverRow: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_accountant"]) };
    const definitions = { validateDraft: jest.fn().mockResolvedValue({ valid: true, definitionVersion: 1, errors: [] }) };
    const service = new OperatingTakeoverService(
      prisma as never,
      definitions as never,
      visibility as never,
      {} as never,
      {} as never,
      {} as never
    );

    const result = await service.precheck("project-1", "user-1", {
      sceneKey: "historical_expense",
      rows: [
        {
          definitionVersion: 1,
          values: {
            businessRef: "历史-无等级-001",
            occurredAt: "2026-08-01",
            amountYuan: "100.05",
            counterpartyName: "供应商甲",
            costCategoryCode: "material",
            sourceDescription: "原始付款凭据"
          }
        },
        {
          definitionVersion: 1,
          values: {
            businessRef: "历史-缺口-002",
            occurredAt: "2026-08-01",
            amountYuan: "100.05",
            counterpartyName: "供应商乙",
            costCategoryCode: "material",
            evidenceLevel: "C",
            sourceDescription: "缺少凭证"
          }
        }
      ]
    });

    expect(result.summary).toMatchObject({ totalRows: 2, readyRows: 1, blockedRows: 1 });
    expect(result.rows[0]?.evidenceLevel).toBe("A");
    expect(result.rows[1]?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "invalid_value",
        message: "老项目期初补录不再支持缺口暂存，请凑齐业务凭证后再正式录入"
      })
    ]));
  });

  it("blocks employee and deduction rows when their business subtype is missing", async () => {
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", operatingLedgerEffectiveDate: new Date("2026-08-16T00:00:00.000Z") }) },
      operatingTakeoverRow: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_accountant"]) };
    const definitions = { validateDraft: jest.fn().mockResolvedValue({ valid: true, definitionVersion: 1, errors: [] }) };
    const service = new OperatingTakeoverService(
      prisma as never,
      definitions as never,
      visibility as never,
      {} as never,
      {} as never,
      {} as never
    );

    const result = await service.precheck("project-1", "user-1", {
      rows: [
        {
          sceneKey: "employee_advance",
          definitionVersion: 1,
          values: {
            businessRef: "员工-001",
            occurredAt: "2026-08-01",
            amountYuan: "100.00",
            actualPayerName: "员工甲",
            costBearingCompanyName: "我方公司",
            evidenceLevel: "A",
            sourceDescription: "员工垫资单"
          }
        },
        {
          sceneKey: "construction_enterprise_deduction",
          definitionVersion: 1,
          values: {
            businessRef: "扣费-001",
            occurredAt: "2026-08-02",
            amountYuan: "200.00",
            costCategoryCode: "construction_enterprise_deduction",
            evidenceLevel: "A",
            sourceDescription: "施工企业对账单"
          }
        }
      ]
    });

    expect(result.summary).toMatchObject({ totalRows: 2, blockedRows: 2, readyRows: 0 });
    expect(result.rows[0].issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "missing_entry_type" })
    ]));
    expect(result.rows[1].issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "missing_deduction_type" })
    ]));
  });

  it("allows precheck for finance but reserves batch creation for the contract director", async () => {
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", operatingLedgerEffectiveDate: new Date("2026-08-16T00:00:00.000Z") }) }
    };
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_accountant"]) };
    const service = new OperatingTakeoverService(
      prisma as never,
      {} as never,
      visibility as never,
      {} as never,
      {} as never,
      {} as never
    );

    await expect(service.createBatch("project-1", "user-1", {
      rows: [{
        sceneKey: "historical_expense",
        values: {
          businessRef: "历史-001",
          occurredAt: "2026-08-01",
          amountYuan: "100.00",
          counterpartyName: "供应商甲",
          costCategoryCode: "material",
          evidenceLevel: "A",
          sourceDescription: "原始付款凭据"
        }
      }]
    })).rejects.toThrow("合同部负责人创建");
  });

  it("keeps missing definition versions blocked instead of silently upgrading them", async () => {
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", operatingLedgerEffectiveDate: new Date("2026-08-16T00:00:00.000Z") }) },
      operatingTakeoverRow: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_accountant"]) };
    const definitions = {
      validateDraft: jest.fn().mockResolvedValue({
        valid: false,
        definitionVersion: null,
        errors: [{ code: "definition_version_required", message: "请携带当前字段定义版本" }]
      })
    };
    const service = new OperatingTakeoverService(
      prisma as never,
      definitions as never,
      visibility as never,
      {} as never,
      {} as never,
      {} as never
    );

    const result = await service.precheck("project-1", "user-1", {
      sceneKey: "historical_expense",
      rows: [{
        values: {
          businessRef: "历史-版本缺失",
          occurredAt: "2026-08-01",
          amountYuan: "100.00",
          counterpartyName: "供应商甲",
          costCategoryCode: "material",
          evidenceLevel: "A",
          sourceDescription: "原始付款凭据"
        }
      }]
    });

    expect(result.summary).toMatchObject({ totalRows: 1, readyRows: 0, blockedRows: 1 });
    expect(result.rows[0]?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "definition_version_required" })
    ]));
    expect(definitions.validateDraft).toHaveBeenCalledWith(
      "historical_expense",
      "project-1",
      "user-1",
      expect.objectContaining({ definitionVersion: undefined })
    );
  });

  it("rejects a stale row revision before evaluating or writing the row", async () => {
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", operatingLedgerEffectiveDate: new Date("2026-08-16T00:00:00.000Z") }) },
      operatingTakeoverRow: {
        findFirst: jest.fn().mockResolvedValue({ id: "row-1", revision: 2, batch: { status: "under_review" } })
      }
    };
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) };
    const definitions = { validateDraft: jest.fn() };
    const service = new OperatingTakeoverService(
      prisma as never,
      definitions as never,
      visibility as never,
      {} as never,
      {} as never,
      {} as never
    );

    await expect(service.updateRow("project-1", "batch-1", "row-1", "user-1", {
      expectedRevision: 1,
      values: {}
    })).rejects.toThrow("版本已变化");
    expect(definitions.validateDraft).not.toHaveBeenCalled();
  });
  it("reuses the exact attachment group after a lost response without bypassing actor scope", async () => {
    const group = { id: "group-1", links: [{ fileId: "file-1" }, { fileId: "file-2" }] };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "batch-1" }]),
      operatingTakeoverBatch: { findFirst: jest.fn().mockResolvedValue({ id: "batch-1" }) },
      operatingTakeoverRow: { findFirst: jest.fn().mockResolvedValue({ id: "row-1" }) },
      operatingTakeoverAttachmentGroup: { findMany: jest.fn().mockResolvedValue([group]), create: jest.fn() }
    };
    const files = { assertCanUseHistoricalTakeoverFile: jest.fn() };
    const audit = { record: jest.fn() };
    const service = new OperatingTakeoverService(
      { project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1" }) }, $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) } as never, {} as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_accountant"]) } as never,
      files as never, {} as never, audit as never
    );
    expect(await service.addAttachmentGroup("project-1","batch-1","user-1",{ rowId: "row-1", purpose: "凭证", fileIds: ["file-2","file-1"] })).toBe(group);
    expect(tx.operatingTakeoverAttachmentGroup.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { batchId: "batch-1", rowId: "row-1", purpose: "凭证", createdByUserId: "user-1" } }));
    expect(files.assertCanUseHistoricalTakeoverFile).not.toHaveBeenCalled();
    expect(tx.operatingTakeoverAttachmentGroup.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("includes batch-level attachment groups alongside row attachment groups in batch detail", async () => {
    const batchGroup = { id: "batch-group-1", rowId: null, purpose: "进度款支付申请表", links: [{ id: "link-1", fileId: "file-1" }] };
    const rowGroup = { id: "row-group-1", rowId: "row-1", purpose: "第5期结算单", links: [{ id: "link-2", fileId: "file-2" }] };
    const findFirst = jest.fn().mockResolvedValue({
      id: "batch-1",
      projectId: "project-1",
      batchNo: "OT-20261215-001",
      sourceFileId: null,
      sourceFileName: null,
      sceneKeys: ["owner_settlement"],
      status: "under_review",
      revision: 1,
      importFingerprint: "fp-1",
      totalRows: 1,
      readyRows: 1,
      blockedRows: 0,
      warningRows: 0,
      createdByUserId: "user-1",
      activatedAt: null,
      createdAt: new Date("2026-12-15T08:00:00.000Z"),
      rows: [{
        id: "row-1",
        rowNo: 1,
        sceneKey: "owner_settlement",
        definitionVersion: 1,
        businessRef: "第5期",
        occurredAt: new Date("2026-06-30T00:00:00.000Z"),
        periodLabel: "第5期",
        amountCents: 10000n,
        valuesSnapshot: { businessRef: "第5期" },
        evidenceLevel: "A",
        reviewStatus: "pending",
        duplicateStatus: "none",
        duplicateNote: null,
        reviewConclusion: null,
        revision: 1,
        generatedFactId: null,
        issues: [],
        attachmentGroups: [rowGroup]
      }],
      attachmentGroups: [batchGroup],
      issues: [],
      confirmations: [],
      activation: null
    });
    const service = new OperatingTakeoverService(
      { project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1" }) }, operatingTakeoverBatch: { findFirst } } as never,
      {} as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
      {} as never,
      {} as never,
      {} as never
    );

    const result = await service.detail("project-1", "batch-1", "user-1");

    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({
        attachmentGroups: { where: { rowId: null }, orderBy: { createdAt: "asc" }, include: { links: true } }
      })
    }));
    expect(result.attachmentGroups).toEqual([batchGroup]);
    expect(result.rows[0]?.attachmentGroups).toEqual([rowGroup]);
  });

});
