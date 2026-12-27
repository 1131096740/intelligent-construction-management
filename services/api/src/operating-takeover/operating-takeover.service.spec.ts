import { OperatingTakeoverService } from "./operating-takeover.service";
import { OperatingTakeoverSourceAdapter } from "./operating-takeover-source.adapter";
import { fingerprint } from "./operating-takeover.utils";
import type { OperatingSourceSnapshot } from "../operating-ledger/operating-source-adapter";

describe("OperatingTakeoverService", () => {
  it("precheck is read-only and rejects no valid historical expense row", async () => {
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", operatingLedgerEffectiveDate: new Date("2026-08-16T00:00:00.000Z") }) },
      operatingTakeoverRow: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) };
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
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) };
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
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) };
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
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) };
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
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) };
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
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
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

  it("exposes confirmation progress and activation readiness based on current rows snapshot", async () => {
    const baseRow = {
      id: "row-1",
      rowNo: 1,
      sceneKey: "owner_settlement",
      definitionVersion: 1,
      businessRef: "第5期",
      occurredAt: new Date("2026-06-30T00:00:00.000Z"),
      periodLabel: "第5期",
      amountCents: 10000n,
      valuesSnapshot: { businessRef: "第5期", amountYuan: "100.00" },
      evidenceLevel: "A",
      reviewStatus: "pending",
      duplicateStatus: "none",
      duplicateNote: null,
      reviewConclusion: null,
      revision: 1,
      generatedFactId: null,
      issues: [] as Array<{ id: string; severity: string; status: string; message: string }>,
      attachmentGroups: []
    };
    const currentSnapshot = fingerprint({
      rows: [{ id: baseRow.id, revision: baseRow.revision, values: baseRow.valuesSnapshot }]
    });
    const staleSnapshot = fingerprint({
      rows: [{ id: baseRow.id, revision: 0, values: baseRow.valuesSnapshot }]
    });

    const buildService = (
      batchOverrides: Record<string, unknown>,
      roles: string[] = ["contract_director"],
      effectiveDate: Date | null = new Date("2026-08-16T00:00:00.000Z")
    ) => {
      const findFirst = jest.fn().mockResolvedValue({
        id: "batch-1",
        projectId: "project-1",
        batchNo: "OT-20261215-001",
        sourceFileId: null,
        sourceFileName: null,
        sceneKeys: ["owner_settlement"],
        status: "under_review",
        revision: 2,
        importFingerprint: "fp-1",
        totalRows: 1,
        readyRows: 1,
        blockedRows: 0,
        warningRows: 0,
        createdByUserId: "user-creator",
        activatedAt: null,
        activatedByUserId: null,
        createdAt: new Date("2026-12-15T08:00:00.000Z"),
        rows: [baseRow],
        attachmentGroups: [],
        issues: [],
        confirmations: [],
        activation: null,
        ...batchOverrides
      });
      const userFindMany = jest.fn().mockResolvedValue([
        { id: "u-contract", name: "合同主管甲" },
        { id: "u-finance", name: "财务主管乙" }
      ]);
      return new OperatingTakeoverService(
        {
          project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", operatingLedgerEffectiveDate: effectiveDate }) },
          operatingTakeoverBatch: { findFirst },
          user: { findMany: userFindMany }
        } as never,
        {} as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(roles) } as never,
        {} as never,
        {} as never,
        {} as never
      );
    };

    // 1. Neither profession confirmed yet
    const noneConfirmed = await buildService({}).detail("project-1", "batch-1", "u-contract");
    expect(noneConfirmed.requiredProfessions).toEqual(["contract", "finance"]);
    expect(noneConfirmed.confirmedProfessions).toEqual([]);
    expect(noneConfirmed.missingProfessions).toEqual(["contract", "finance"]);
    expect(noneConfirmed.canActivateNow).toBe(false);
    expect(noneConfirmed.activateBlockedReason).toBe("需先完成合同专业确认、财务专业确认后才能激活");

    // 2. Contract confirmed on revision 1 while batch revision already incremented to 2
    const contractOnly = await buildService({
      revision: 2,
      confirmations: [
        {
          idempotencyKey: "k-1",
          profession: "contract",
          revision: 1,
          confirmedByUserId: "u-contract",
          confirmedAt: new Date("2026-12-15T09:00:00.000Z"),
          snapshot: { fingerprint: currentSnapshot, rowCount: 1 }
        }
      ]
    }).detail("project-1", "batch-1", "u-contract");
    expect(contractOnly.confirmedProfessions).toEqual([
      {
        profession: "contract",
        confirmedByUserId: "u-contract",
        confirmedByName: "合同主管甲",
        confirmedAt: "2026-12-15T09:00:00.000Z",
        revision: 1
      }
    ]);
    expect(contractOnly.missingProfessions).toEqual(["finance"]);
    expect(contractOnly.canActivateNow).toBe(false);
    expect(contractOnly.activateBlockedReason).toBe("需先完成财务专业确认后才能激活");

    // 3. Both professions confirmed current snapshot -> director can activate, staff cannot
    const bothConfirmations = [
      {
        idempotencyKey: "k-2",
        profession: "finance",
        revision: 2,
        confirmedByUserId: "u-finance",
        confirmedAt: new Date("2026-12-15T10:00:00.000Z"),
        snapshot: { fingerprint: currentSnapshot, rowCount: 1 }
      },
      {
        idempotencyKey: "k-1",
        profession: "contract",
        revision: 1,
        confirmedByUserId: "u-contract",
        confirmedAt: new Date("2026-12-15T09:00:00.000Z"),
        snapshot: { fingerprint: currentSnapshot, rowCount: 1 }
      }
    ];
    const readyForDirector = await buildService({ revision: 3, confirmations: bothConfirmations }, ["finance_director"]).detail("project-1", "batch-1", "u-finance");
    expect(readyForDirector.confirmedProfessions.map((c) => c.profession)).toEqual(["contract", "finance"]);
    expect(readyForDirector.missingProfessions).toEqual([]);
    expect(readyForDirector.canActivateNow).toBe(true);
    expect(readyForDirector.activateBlockedReason).toBeNull();

    const blockedForStaff = await buildService({ revision: 3, confirmations: bothConfirmations }, ["contract_staff"]).detail("project-1", "batch-1", "u-staff");
    expect(blockedForStaff.missingProfessions).toEqual([]);
    expect(blockedForStaff.canActivateNow).toBe(false);
    expect(blockedForStaff.activateBlockedReason).toBe("当前岗位无权激活历史经营接管批次");

    // 4. Stale snapshot confirmation (after row edit) is ignored
    const afterRowEdit = await buildService({
      revision: 4,
      confirmations: [
        {
          idempotencyKey: "k-old",
          profession: "contract",
          revision: 1,
          confirmedByUserId: "u-contract",
          confirmedAt: new Date("2026-12-15T09:00:00.000Z"),
          snapshot: { fingerprint: staleSnapshot, rowCount: 1 }
        }
      ]
    }).detail("project-1", "batch-1", "u-contract");
    expect(afterRowEdit.confirmedProfessions).toEqual([]);
    expect(afterRowEdit.missingProfessions).toEqual(["contract", "finance"]);
    expect(afterRowEdit.canActivateNow).toBe(false);

    // 5. Open blocking issue blocks activation even when both professions confirmed
    const withBlockingIssue = await buildService({
      revision: 3,
      rows: [{ ...baseRow, issues: [{ id: "iss-1", severity: "error", status: "open", message: "字段异常" }] }],
      confirmations: bothConfirmations
    }).detail("project-1", "batch-1", "u-contract");
    expect(withBlockingIssue.canActivateNow).toBe(false);
    expect(withBlockingIssue.activateBlockedReason).toBe("存在未解决的阻断问题或确定重复，不能激活");

    // 6. Single-profession scene (historical_expense) only requires finance
    const expenseRow = { ...baseRow, sceneKey: "historical_expense" };
    const expenseSnapshot = fingerprint({
      rows: [{ id: expenseRow.id, revision: expenseRow.revision, values: expenseRow.valuesSnapshot }]
    });
    const expenseReady = await buildService({
      sceneKeys: ["historical_expense"],
      rows: [expenseRow],
      confirmations: [
        {
          idempotencyKey: "k-fin",
          profession: "finance",
          revision: 1,
          confirmedByUserId: "u-finance",
          confirmedAt: new Date("2026-12-15T10:00:00.000Z"),
          snapshot: { fingerprint: expenseSnapshot, rowCount: 1 }
        }
      ]
    }, ["finance_director"]).detail("project-1", "batch-1", "u-finance");
    expect(expenseReady.requiredProfessions).toEqual(["finance"]);
    expect(expenseReady.missingProfessions).toEqual([]);
    expect(expenseReady.canActivateNow).toBe(true);
    expect(expenseReady.activateBlockedReason).toBeNull();
  });

  it("maps self_operated owner_settlement/owner_payment to generalContractorCompanyEntityId and hard-blocks external-only scenes", async () => {
    const prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-self-1",
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z"),
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: "company-gc-1"
        })
      },
      operatingTakeoverRow: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const definitions = {
      validateDraftWithRoles: jest.fn().mockResolvedValue({
        valid: true,
        definitionVersion: 1,
        errors: []
      }),
      validateDraft: jest.fn().mockResolvedValue({
        valid: true,
        definitionVersion: 1,
        errors: []
      })
    };
    const visibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director", "finance_director"])
    };
    const service = new OperatingTakeoverService(
      prisma as never,
      definitions as never,
      visibility as never,
      {} as never,
      {} as never,
      { record: jest.fn() } as never
    );

    const scenes = await service.sceneList("project-self-1", "u-1");
    const sceneKeys = scenes.map((s) => s.key);
    expect(sceneKeys).toContain("owner_settlement");
    expect(sceneKeys).toContain("owner_payment");
    expect(sceneKeys).not.toContain("construction_enterprise_deduction");
    expect(sceneKeys).not.toContain("construction_enterprise_company_payment");
    expect(sceneKeys).not.toContain("construction_enterprise_downstream_payment");
    expect(sceneKeys).not.toContain("construction_enterprise_wage");

    const precheck = await service.precheck("project-self-1", "u-1", {
      rows: [
        {
          sceneKey: "construction_enterprise_deduction",
          values: {
            businessRef: "DED-1",
            occurredAt: "2026-07-10",
            amountYuan: "1000.00",
            deductionType: "final_deduction",
            costCategoryCode: "other_project_cost"
          }
        }
      ]
    });
    expect(precheck.summary.blockedRows).toBe(1);
    expect(precheck.rows[0]?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "self_operated_forbidden_scene",
          severity: "error"
        })
      ])
    );

    const tx = {
      project: prisma.project,
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "anchor-self-1",
          businessPartyId: "company-gc-1",
          businessPartyVersionId: "company-gc-v1",
          affiliateNameSnapshot: "我方总包公司",
          affiliateCreditCodeSnapshot: "91310000GC"
        })
      },
      businessParty: {
        findFirst: jest.fn().mockResolvedValue({ id: "owner-1", name: "建设单位甲", status: "active" })
      }
    };
    const batch = { id: "batch-1", batchNo: "OT-001", confirmations: [] };
    const factInputFn = (service as unknown as {
      factInput: (
        t: unknown,
        pid: string,
        b: unknown,
        r: unknown,
        actor: string
      ) => Promise<{ input: { subjects: Record<string, unknown>; impacts: Array<{ impactKind: string; subject?: unknown }> } }>;
    }).factInput.bind(service);

    const ownerSettlement = await factInputFn(
      tx,
      "project-self-1",
      batch,
      {
        id: "row-1",
        rowNo: 1,
        sceneKey: "owner_settlement",
        occurredAt: new Date("2026-07-15T00:00:00.000Z"),
        valuesSnapshot: { counterpartyName: "建设单位甲" },
        evidenceLevel: "A",
        revision: 1,
        amountCents: 500_000n
      },
      "u-1"
    );
    expect(ownerSettlement.input.subjects.creditor).toEqual({
      kind: "participating_company",
      id: "company-gc-1"
    });

    const ownerPayment = await factInputFn(
      tx,
      "project-self-1",
      batch,
      {
        id: "row-2",
        rowNo: 2,
        sceneKey: "owner_payment",
        occurredAt: new Date("2026-07-20T00:00:00.000Z"),
        valuesSnapshot: { counterpartyName: "建设单位甲" },
        evidenceLevel: "A",
        revision: 1,
        amountCents: 300_000n
      },
      "u-1"
    );
    expect(ownerPayment.input.subjects.payee).toEqual({
      kind: "participating_company",
      id: "company-gc-1"
    });
    expect(ownerPayment.input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          impactKind: "company_project_funds_increase",
          subject: { kind: "participating_company", id: "company-gc-1" }
        })
      ])
    );

    await expect(
      factInputFn(
        tx,
        "project-self-1",
        batch,
        {
          id: "row-3",
          rowNo: 3,
          sceneKey: "construction_enterprise_company_payment",
          occurredAt: new Date("2026-07-20T00:00:00.000Z"),
          valuesSnapshot: {},
          evidenceLevel: "A",
          revision: 1,
          amountCents: 100_000n
        },
        "u-1"
      )
    ).rejects.toThrow("自营总包项目无外部施工企业");
  });

  it("emits construction_enterprise_funds_freeze as decrease and release as increase aligned with #275 clearing", () => {
    const service = new OperatingTakeoverService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const impactsFn = (service as unknown as {
      impacts: (...args: unknown[]) => Array<{ impactKind: string; direction: string }>;
    }).impacts.bind(service);
    const subject = { kind: "construction_enterprise", id: "ce-1" };

    const holdImpacts = impactsFn(
      "construction_enterprise_deduction",
      50_000n,
      { deductionType: "temporary_hold", costCategoryCode: "construction_enterprise_deduction" },
      { costBearingCompany: subject },
      undefined,
      undefined,
      false,
      "row-hold-1"
    );
    expect(holdImpacts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        impactKind: "construction_enterprise_funds_freeze",
        direction: "decrease"
      })
    ]));

    const returnImpacts = impactsFn(
      "construction_enterprise_deduction",
      20_000n,
      { deductionType: "return", costCategoryCode: "construction_enterprise_deduction" },
      { costBearingCompany: subject },
      "estimated_clearing_expense",
      "construction_enterprise_funds_release",
      false,
      "row-return-1"
    );
    expect(returnImpacts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        impactKind: "construction_enterprise_funds_release",
        direction: "increase"
      })
    ]));
  });

  it("scopes impact idempotencyKey by sourceBusinessId so identical amounts never collide and replay matches 100%", async () => {
    const prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z"),
          contractingMode: "external_construction_enterprise",
          generalContractorCompanyEntityId: null
        })
      }
    };
    const tx = {
      project: prisma.project,
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyId: "ce-1",
          businessPartyVersionId: "ce-v1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91530000CE"
        })
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue({
          id: "ppc-1",
          companyEntityId: "co-1",
          companyNameSnapshot: "云南署舜建筑有限公司"
        })
      }
    };
    const service = new OperatingTakeoverService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const adapter = new OperatingTakeoverSourceAdapter();
    const factInputFn = (service as unknown as {
      factInput: (
        t: unknown,
        pid: string,
        b: unknown,
        r: unknown,
        actor: string
      ) => Promise<{
        input: {
          projectId: string;
          sourceType: string;
          sourceBusinessId: string;
          sourceBusinessCode: string;
          sourceVersion: number;
          sourceSnapshot: Record<string, unknown>;
          impacts: Array<{ idempotencyKey: string; sourceImpactKey: string; amountCents: bigint }>;
        };
      }>;
    }).factInput.bind(service);

    // Same batch, two rows with identical amount (2,000.00)
    const batch1 = { id: "batch-1", batchNo: "IMP-B01", confirmations: [] };
    const row1 = {
      id: "row-same-amt-1",
      rowNo: 1,
      sceneKey: "historical_expense",
      occurredAt: new Date("2026-08-10T00:00:00.000Z"),
      valuesSnapshot: {
        businessRef: "EXP-001",
        costBearingCompanyName: "云南署舜建筑有限公司",
        costCategoryCode: "other_project_cost",
        sourceDescription: "第一笔两千元费用"
      },
      evidenceLevel: "A",
      revision: 1,
      amountCents: 200_000n
    };
    const row2 = {
      ...row1,
      id: "row-same-amt-2",
      rowNo: 2,
      valuesSnapshot: {
        ...row1.valuesSnapshot,
        businessRef: "EXP-002",
        sourceDescription: "第二笔两千元费用"
      }
    };
    // Cross-batch row with the exact same amount (2,000.00)
    const batch2 = { id: "batch-2", batchNo: "IMP-B02", confirmations: [] };
    const row3 = {
      ...row1,
      id: "row-cross-batch-3",
      rowNo: 1,
      valuesSnapshot: {
        ...row1.valuesSnapshot,
        businessRef: "EXP-003",
        sourceDescription: "跨批次两千元费用"
      }
    };

    const res1 = await factInputFn(tx, "project-1", batch1, row1, "u-fin");
    const res2 = await factInputFn(tx, "project-1", batch1, row2, "u-fin");
    const res3 = await factInputFn(tx, "project-2", batch2, row3, "u-fin");

    expect(res1.input.impacts[0]?.idempotencyKey).toBe("row-same-amt-1:cost:200000");
    expect(res2.input.impacts[0]?.idempotencyKey).toBe("row-same-amt-2:cost:200000");
    expect(res3.input.impacts[0]?.idempotencyKey).toBe("row-cross-batch-3:cost:200000");

    const allKeys = [
      res1.input.impacts[0]?.idempotencyKey,
      res2.input.impacts[0]?.idempotencyKey,
      res3.input.impacts[0]?.idempotencyKey
    ];
    expect(new Set(allKeys).size).toBe(3);

    // Verify adapter replay matches written impact idempotencyKey 100% identically
    for (const res of [res1, res2, res3]) {
      const replayed = adapter.toOperatingFactInput({
        projectId: res.input.projectId,
        sourceType: res.input.sourceType,
        sourceBusinessId: res.input.sourceBusinessId,
        sourceBusinessCode: res.input.sourceBusinessCode,
        sourceVersion: res.input.sourceVersion,
        status: "confirmed",
        sourceSnapshot: res.input.sourceSnapshot
      } as unknown as OperatingSourceSnapshot);
      expect(replayed.input.impacts.map((imp) => imp.idempotencyKey)).toEqual(
        res.input.impacts.map((imp) => imp.idempotencyKey)
      );
    }
  });

  it("T-07: excludes LSFY- history expense batches from list/detail, maps affiliate remittance as fund_movement, and emits payable_increase for unpaid expenses & employee_advance", async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: "b-ot",
        projectId: "project-1",
        batchNo: "OT-20261220-001",
        sourceFileId: null,
        sourceFileName: null,
        sceneKeys: ["owner_settlement"],
        status: "under_review",
        revision: 1,
        importFingerprint: "fp-ot",
        totalRows: 1,
        readyRows: 1,
        blockedRows: 0,
        warningRows: 0,
        createdByUserId: "u-1",
        activatedAt: null,
        activatedByUserId: null,
        createdAt: new Date("2026-12-20T00:00:00.000Z")
      },
      {
        id: "b-lsfy",
        projectId: "project-1",
        batchNo: "LSFY-20261220-001",
        sourceFileId: null,
        sourceFileName: null,
        sceneKeys: ["historical_expense"],
        status: "under_review",
        revision: 1,
        importFingerprint: "fp-lsfy",
        totalRows: 1,
        readyRows: 1,
        blockedRows: 0,
        warningRows: 0,
        createdByUserId: "u-1",
        activatedAt: null,
        activatedByUserId: null,
        createdAt: new Date("2026-12-20T00:00:00.000Z")
      }
    ]);
    const findFirst = jest.fn().mockResolvedValue({
      id: "b-lsfy",
      projectId: "project-1",
      batchNo: "LSFY-20261220-001",
      status: "under_review",
      createdByUserId: "u-1",
      rows: [],
      attachmentGroups: [],
      issues: [],
      confirmations: [],
      activation: null
    });
    const prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z"),
          contractingMode: "external_construction_enterprise",
          generalContractorCompanyEntityId: null
        })
      },
      operatingTakeoverBatch: { findMany, findFirst }
    };
    const service = new OperatingTakeoverService(
      prisma as never,
      {} as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      {} as never,
      {} as never,
      {} as never
    );

    const listed = await service.list("project-1", "u-1");
    expect(listed.map((b) => b.batchNo)).toEqual(["OT-20261220-001"]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          NOT: { batchNo: { startsWith: "LSFY-" } }
        })
      })
    );
    await expect(service.detail("project-1", "b-lsfy", "u-1")).rejects.toThrow("历史接管批次不存在");

    const tx = {
      project: prisma.project,
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyId: "ce-1",
          businessPartyVersionId: "ce-v1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91530000CE"
        })
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue({
          id: "ppc-1",
          companyEntityId: "co-1",
          companyNameSnapshot: "云南署舜建筑有限公司"
        })
      },
      businessParty: {
        findFirst: jest.fn().mockResolvedValue({
          id: "supplier-1",
          name: "劳务分包队",
          status: "active"
        })
      }
    };
    const factInputFn = (service as unknown as {
      factInput: (
        t: unknown,
        pid: string,
        b: unknown,
        r: unknown,
        actor: string
      ) => Promise<{
        input: {
          factKind: string;
          impacts: Array<{ impactKind: string; direction: string; amountCents: bigint; subject?: unknown }>;
        };
      }>;
    }).factInput.bind(service);
    const batch = { id: "b-ot", batchNo: "OT-20261220-001", confirmations: [] };

    const remittance = await factInputFn(
      tx,
      "project-1",
      batch,
      {
        id: "row-remit-1",
        rowNo: 1,
        sceneKey: "construction_enterprise_company_payment",
        occurredAt: new Date("2026-08-10T00:00:00.000Z"),
        valuesSnapshot: {
          businessRef: "REMIT-1",
          payeeName: "云南署舜建筑有限公司",
          sourceDescription: "施工企业拨款"
        },
        evidenceLevel: "A",
        revision: 1,
        amountCents: 500_000n
      },
      "u-1"
    );
    expect(remittance.input.factKind).toBe("fund_movement");

    const unpaidExpense = await factInputFn(
      tx,
      "project-1",
      batch,
      {
        id: "row-unpaid-1",
        rowNo: 2,
        sceneKey: "historical_expense",
        occurredAt: new Date("2026-08-10T00:00:00.000Z"),
        valuesSnapshot: {
          businessRef: "EXP-UNPAID-1",
          costBearingCompanyName: "云南署舜建筑有限公司",
          counterpartyName: "劳务分包队",
          paymentStatus: "unpaid",
          costCategoryCode: "crew_and_labor",
          sourceDescription: "未付历史零星人工费"
        },
        evidenceLevel: "A",
        revision: 1,
        amountCents: 100_000n
      },
      "u-1"
    );
    expect(unpaidExpense.input.impacts).toEqual([
      expect.objectContaining({ impactKind: "confirmed_cost", direction: "increase", amountCents: 100_000n }),
      expect.objectContaining({
        impactKind: "payable_increase",
        direction: "increase",
        amountCents: 100_000n,
        subject: { kind: "downstream_counterparty", id: "supplier-1" }
      })
    ]);

    const employeeOutOfPocket = await factInputFn(
      tx,
      "project-1",
      batch,
      {
        id: "row-emp-adv-1",
        rowNo: 3,
        sceneKey: "employee_advance",
        occurredAt: new Date("2026-08-10T00:00:00.000Z"),
        valuesSnapshot: {
          businessRef: "EMP-ADV-1",
          employeeName: "张三",
          entryType: "expense_advance",
          costBearingCompanyName: "云南署舜建筑有限公司",
          counterpartyName: "劳务分包队",
          costCategoryCode: "project_daily_expense",
          sourceDescription: "员工垫付未报销"
        },
        evidenceLevel: "A",
        revision: 1,
        amountCents: 50_000n
      },
      "u-1"
    );
    expect(employeeOutOfPocket.input.impacts).toEqual([
      expect.objectContaining({ impactKind: "confirmed_cost", direction: "increase", amountCents: 50_000n }),
      expect.objectContaining({
        impactKind: "payable_increase",
        direction: "increase",
        amountCents: 50_000n,
        subject: { kind: "employee", id: "employee:张三" }
      })
    ]);
  });

});
