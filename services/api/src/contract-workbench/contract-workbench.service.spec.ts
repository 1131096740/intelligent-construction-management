import { Test } from "@nestjs/testing";
import { ContractWorkbenchController } from "./contract-workbench.controller";
import { Prisma } from "@prisma/client";
import { ForbiddenException } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { ContractWorkbenchService } from "./contract-workbench.service";
import { createBusinessEntryDefinitionRegistry } from "@jiangkong/shared-domain";
import { BusinessEntryTransactionService } from "../business-entry-definition/business-entry-transaction.service";
import { PrismaBusinessEntrySnapshotStore } from "../business-entry-definition/business-entry-definition.snapshot-store";
import { BUSINESS_ENTRY_TRANSACTION_REGISTRY } from "../business-entry-definition/business-entry-transaction-scene-registry";
import { CONTRACT_SETTLEMENT_MODE_ENTRY_DEFINITION } from "./contract-business-entry-definition";
import { AuditService } from "../audit/audit.service";

describe("ContractWorkbenchService", () => {
  const audit = {
    record: jest.fn()
  };
  const VALID_TAX_FACTS = {
    invoiceType: "vat_special",
    taxMode: "single_rate",
    defaultTaxRatePercent: "13",
    source: "contract_document"
  } as const;

  beforeEach(() => {
    audit.record.mockReset();
  });

  const TEMPLATE_SNAPSHOT = {
    fieldSchema: [
      { key: "project_name", label: "项目名称", type: "text" },
      { key: "amount_note", label: "金额说明", type: "long_text" }
    ],
    billSchema: [
      {
        key: "main_bill",
        name: "主合同清单",
        amountRole: "included",
        pricingMode: "tax_inclusive",
        quantityScale: 2,
        unitPriceScale: 2,
        columns: []
      }
    ],
    clauseSchema: [{ key: "clause_1", title: "第一条", numberingMode: "automatic", content: {} }],
    attachmentSchema: [],
    validationSchema: []
  };

  function makeService(tx: Record<string, unknown>, lineage?: Record<string, unknown>) {
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    return new ContractWorkbenchService(
      prisma,
      audit as never,
      undefined,
      lineage as never
    );
  }

  function withEmptyDraftLifecycleModels<T extends Record<string, unknown>>(
    prisma: T
  ) {
    const existing = prisma as Record<string, Record<string, unknown> | undefined>;
    return {
      ...prisma,
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([]),
        ...existing.approvalInstance
      },
      approvalActionLog: {
        count: jest.fn().mockResolvedValue(0),
        ...existing.approvalActionLog
      },
      contractFormalFile: {
        findMany: jest.fn().mockResolvedValue([]),
        ...existing.contractFormalFile
      },
      contractAuthorization: {
        count: jest.fn().mockResolvedValue(0),
        ...existing.contractAuthorization
      },
      contractVersionAuthorizationLink: {
        count: jest.fn().mockResolvedValue(0),
        ...existing.contractVersionAuthorizationLink
      },
      contractSealTask: {
        findMany: jest.fn().mockResolvedValue([]),
        ...existing.contractSealTask
      },
      contractArchiveFile: {
        count: jest.fn().mockResolvedValue(0),
        ...existing.contractArchiveFile
      },
      settlement: {
        count: jest.fn().mockResolvedValue(0),
        ...existing.settlement
      },
      paymentRequest: {
        count: jest.fn().mockResolvedValue(0),
        ...existing.paymentRequest
      }
    };
  }

  function ownedVersionTx(overrides: Record<string, unknown> = {}) {
    return {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "version-1" }]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          draftRevision: 4,
          amountCents: 0n,
          amountLimitType: "capped",
          pricingNature: "fixed_total",
          amountSource: "manual",
          amountAdjustmentReason: null,
          invoiceType: null,
          taxMode: "single_rate",
          defaultTaxRatePercent: null,
          taxFactStatus: "unconfirmed",
          taxFactSource: null,
          taxFactRevision: 0,
          taxFactsFrozenAt: null,
          layoutTemplateVersionId: null,
          draftData: { project_name: "旧" },
          templateSnapshot: TEMPLATE_SNAPSHOT,
          clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema,
          businessTemplateVersionId: "template-version-1"
        }),
        update: jest.fn().mockResolvedValue({ id: "version-1" }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null,
          contractTypeKey: "material_purchase"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractBill: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bill-1",
            billKey: "main_bill",
            name: "主合同清单",
            amountRole: "included",
            pricingMode: "tax_inclusive",
            quantityScale: 2,
            unitPriceScale: 2,
            schemaSnapshot: { columns: [] },
            sourceExcelFileId: null,
            revision: 1,
            taxInclusiveAmountCents: 1_000_000n,
            taxExclusiveAmountCents: 0n,
            taxAmountCents: 0n
          }
        ]),
        create: jest.fn().mockResolvedValue({ id: "bill-restored" }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractBillRow: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractPartySnapshot: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractDraftAttachment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractGeneratedDocument: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-1" }),
        update: jest.fn().mockResolvedValue({ id: "terms-1" })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      auditLog: { create: jest.fn() },
      ...overrides
    };
  }

  it("negotiates legacy workbench HTTP aliases and lists without turning a v2 unknown or four-place amount into cents", async () => {
    const tx = ownedVersionTx();
    const version = { ...(await tx.contractVersion.findUnique()), numericProtocolVersion: 2, amountYuan: null as Prisma.Decimal | null };
    const contract = await tx.contract.findUnique();
    tx.contractVersion.findUnique.mockResolvedValue(version);
    const prisma = { ...withEmptyDraftLifecycleModels(tx),
      contract: { ...tx.contract, findMany: jest.fn().mockResolvedValue([contract]) },
      contractVersion: { ...tx.contractVersion, findFirst: jest.fn().mockImplementation(async () => version), findMany: jest.fn().mockResolvedValue([version]) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { ...tx.contractGeneratedDocument, findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) }, position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new ContractWorkbenchService(prisma as never, audit as never);
    const module = await Test.createTestingModule({ controllers: [ContractWorkbenchController], providers: [{ provide: ContractWorkbenchService, useValue: service }] }).compile();
    const app = module.createNestApplication({ logger: false });
    app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: "owner-1" }; next(); });
    try {
      await app.listen(0, "127.0.0.1"); const base = await app.getUrl();
      expect((await fetch(`${base}/contract-workbench/contract-1`)).status).toBe(409);
      expect((await fetch(`${base}/contract-workbench?scope=my`)).status).toBe(409);
      for (const amount of [null, "0.0000", "1.5340"]) {
        version.amountYuan = amount === null ? null : new Prisma.Decimal(amount);
        const response = await fetch(`${base}/contract-workbench/contract-1`, { headers: { "x-contract-numeric-protocol": "2" } });
        expect(response.status).toBe(200);
        expect((await response.json()).version).toMatchObject({ amountYuan: amount, amountCents: amount === null ? null : amount === "0.0000" ? "0" : "153" });
      }
      expect((await fetch(`${base}/contract-workbench?scope=my`, { headers: { "x-contract-numeric-protocol": "2" } })).status).toBe(200);
    } finally { await app.close(); }
  });

  it("rejects an old HTTP draft writer before any version or bill writes can erase a v2 amount", async () => {
    const tx = ownedVersionTx();
    tx.contractVersion.findUnique.mockResolvedValue({ ...(await tx.contractVersion.findUnique()), numericProtocolVersion: 2, amountYuan: new Prisma.Decimal("1.5340") } as never);
    const service = makeService(tx);
    const module = await Test.createTestingModule({ controllers: [ContractWorkbenchController], providers: [{ provide: ContractWorkbenchService, useValue: service }] }).compile();
    const app = module.createNestApplication({ logger: false });
    app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: "owner-1" }; next(); });
    try {
      await app.listen(0, "127.0.0.1");
      const response = await fetch(`${await app.getUrl()}/contract-workbench/version-1`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: 4, draftData: {}, clauses: [], pricingNature: "fixed_total", amountSource: "manual", manualAmountCents: "153", taxFacts: VALID_TAX_FACTS }) });
      expect(response.status).toBe(404);
      for (const [path, body] of [["checkpoints", {}], ["checkpoints/old-point/restore", {}]] as const) {
        const removed = await fetch(`${await app.getUrl()}/contract-workbench/version-1/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        expect({ path, status: removed.status }).toEqual({ path, status: 404 });
      }
      const typeChange = await fetch(`${await app.getUrl()}/contract-workbench/version-1/type-change`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: 4, targetBusinessTemplateVersionId: "target", confirmed: true }) });
      expect(typeChange.status).toBe(409);
      expect(await typeChange.text()).toContain("精度已升级");
      expect(tx.contractVersion.updateMany).not.toHaveBeenCalled(); expect(tx.contractBill.createMany).not.toHaveBeenCalled(); expect(audit.record).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("preserves canonical four-place bills through a declared v2 HTTP type change rather than replacing them for their expanded scale", async () => {
    const tx = ownedVersionTx(); const original = await tx.contractVersion.findUnique();
    const version = { ...original, numericProtocolVersion: 2, amountSource: "bill_sum", amountYuan: new Prisma.Decimal("1.5340") };
    tx.contractVersion.findUnique.mockResolvedValue(version);
    const originalBills = await tx.contractBill.findMany();
    const bill = { ...originalBills[0], numericProtocolVersion: 2, quantityScale: 4, unitPriceScale: 4,
      taxInclusiveAmountYuan: new Prisma.Decimal("1.5340"), taxExclusiveAmountYuan: new Prisma.Decimal("1.5340"), taxAmountYuan: new Prisma.Decimal(0) };
    tx.contractBill.findMany.mockResolvedValue([bill]);
    const target = { id: "target", templateId: "template-2", status: "published", ...TEMPLATE_SNAPSHOT };
    const transaction = { ...tx, contractBusinessTemplateVersion: { findUnique: jest.fn().mockResolvedValue(target) },
      contractBusinessTemplate: { findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "material_purchase" }) },
      contract: { ...tx.contract, update: jest.fn().mockResolvedValue({ id: "contract-1" }) }
    };
    const service = makeService(transaction);
    const module = await Test.createTestingModule({ controllers: [ContractWorkbenchController], providers: [{ provide: ContractWorkbenchService, useValue: service }] }).compile();
    const app = module.createNestApplication({ logger: false });
    app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: "owner-1" }; next(); });
    try {
      await app.listen(0, "127.0.0.1");
      const response = await fetch(`${await app.getUrl()}/contract-workbench/version-1/type-change`, { method: "POST", headers: { "content-type": "application/json", "x-contract-numeric-protocol": "2" }, body: JSON.stringify({ expectedRevision: 4, targetBusinessTemplateVersionId: "target", confirmed: true }) });
      expect(response.status).toBe(201);
      expect(tx.contractBillRow.deleteMany).not.toHaveBeenCalled(); expect(tx.contractBill.deleteMany).not.toHaveBeenCalled();
      expect(tx.contractBill.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ quantityScale: 4, unitPriceScale: 4 }) }));
      expect(tx.contractVersion.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ amountYuan: "1.5340" }) }));
      expect(await response.json()).toMatchObject({ numericProtocolVersion: 2, amountYuan: "1.5340", amountCents: "153" });
    } finally { await app.close(); }
  });

  function hardFormalDraftTx() {
    return ownedVersionTx({
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          { id: "contract-1", contractId: "contract-1" }
        ])
        .mockResolvedValueOnce([{
          id: "version-1",
          contractId: "contract-1",
          status: "draft"
        }])
        .mockResolvedValueOnce([{
          hasSignedFormalFile: true,
          hasActiveSealTask: false,
          hasArchiveFile: false,
          hasSettlement: false,
          hasPaymentRequest: false
        }])
        .mockResolvedValue([{ id: "version-1" }]),
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { positionId: "position-1", projectId: null }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-1", key: "contract_director" }
        ])
      }
    });
  }

  function contractDraftBoundaryQuery(
    hardFormal = false,
    changeType = "original",
    hasHistoricalTakeoverRelation = false
  ) {
    let callIndex = 0;
    return jest.fn().mockImplementation(async () => {
      callIndex += 1;
      const boundaryStep = (callIndex - 1) % 3;
      if (boundaryStep === 0) {
        return [{ id: "contract-1", contractId: "contract-1" }];
      }
      if (boundaryStep === 1) {
        return [{
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          changeType,
          hasHistoricalTakeoverRelation
        }];
      }
      return [{
        hasSignedFormalFile: hardFormal,
        hasActiveSealTask: false,
        hasArchiveFile: false,
        hasSettlement: false,
        hasPaymentRequest: false
      }];
    });
  }

  function editableContractVersionModel(
    changeType = "original"
  ) {
    return {
      findFirst: jest.fn().mockResolvedValue({ id: "version-1" }),
      findUnique: jest.fn().mockResolvedValue({
        id: "version-1",
        contractId: "contract-1",
        versionNo: 1,
        status: "draft",
        changeType
      })
    };
  }

  it.each([
    [
      "save",
      (service: ContractWorkbenchService) =>
        service.saveDraft("version-1", "owner-1", {
          expectedRevision: 4,
          draftData: { project_name: "新名称" },
          clauses: [],
          pricingNature: "fixed_total",
          amountSource: "manual",
          manualAmountCents: "1000000",
          taxFacts: VALID_TAX_FACTS
        })
    ],
    [
      "settlement-mode confirmation",
      (service: ContractWorkbenchService) =>
        service.confirmSettlementMode("version-1", "director-1", {
          expectedRevision: 4,
          settlementMode: "settlement_required"
        })
    ],
    [
      "checkpoint creation",
      (service: ContractWorkbenchService) =>
        service.createCheckpoint("version-1", "owner-1", { name: "保存点" })
    ],
    [
      "checkpoint restore",
      (service: ContractWorkbenchService) =>
        service.restoreCheckpoint("version-1", "checkpoint-1", "owner-1")
    ],
    [
      "contract-type change",
      (service: ContractWorkbenchService) =>
        service.applyTypeChange("version-1", "owner-1", {
          targetBusinessTemplateVersionId: "template-version-2",
          expectedRevision: 4,
          confirmed: true
        })
    ]
  ])(
    "fails closed before %s when a draft-status version already has hard formal evidence",
    async (_name, mutate) => {
      const tx = hardFormalDraftTx();
      const service = makeService(tx);

      await expect(mutate(service)).rejects.toThrow(
        "合同已存在正式业务事实，不能继续编辑草稿"
      );

      const lockSql = tx.$queryRaw.mock.calls
        .slice(0, 2)
        .map(([query]) => (query as { strings?: readonly string[] }).strings?.join(" ") ?? "");
      expect(lockSql[0]).toContain("FOR UPDATE OF c");
      expect(lockSql[1]).toContain("FOR UPDATE OF cv");
      expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it("saves when expectedRevision matches and increments revision", async () => {
    const tx = ownedVersionTx();
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: { project_name: "新名称" },
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      taxFacts: VALID_TAX_FACTS
    });

    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "version-1",
          draftRevision: 4,
          status: { in: ["draft"] }
        },
        data: expect.objectContaining({ draftRevision: { increment: 1 } })
      })
    );
    expect(tx.contractGeneratedDocument.updateMany).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it("does not save a final-rejected retained application through the legacy workbench API", async () => {
    const tx = ownedVersionTx();
    const editableVersion = await tx.contractVersion.findUnique({});
    tx.contractVersion.findUnique.mockResolvedValue({
      ...editableVersion,
      status: "approval_rejected"
    });
    const service = makeService(tx);

    await expect(
      service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: { project_name: "不应保存" },
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000",
        taxFacts: VALID_TAX_FACTS
      })
    ).rejects.toThrow("合同草稿当前不可编辑");

    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("lets a contract director confirm the suggested settlement mode with a CAS revision", async () => {
    const tx = ownedVersionTx({
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "position-1", projectId: null }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-1", key: "contract_director" }])
      }
    });
    const service = makeService(tx);
    // Database fixtures only; exercise production authorization and freezing.
    Object.assign(tx.contract, {
      findUnique: jest.fn().mockResolvedValue({ id: "contract-1", projectId: "project-1" }),
      findMany: jest.fn().mockResolvedValue([{ projectId: "project-1" }])
    });
    Object.assign(tx, {
      businessEntrySubmissionSnapshot: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "snapshot-1", ...data }))
      },
      auditLog: { create: jest.fn() }
    });
    Reflect.set(service, "businessEntry", new BusinessEntryTransactionService(
      createBusinessEntryDefinitionRegistry([CONTRACT_SETTLEMENT_MODE_ENTRY_DEFINITION]),
      BUSINESS_ENTRY_TRANSACTION_REGISTRY,
      new PrismaBusinessEntrySnapshotStore({} as PrismaService, new AuditService())
    ));

    await service.confirmSettlementMode("version-1", "director-1", {
      expectedRevision: 4,
      settlementMode: "settlement_required"
    });

    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ draftRevision: 4 }),
      data: expect.objectContaining({
        settlementMode: "settlement_required",
        settlementModeSource: "contract_director",
        settlementModeConfirmedByUserId: "director-1",
        draftRevision: { increment: 1 }
      })
    }));
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "contract.settlement_mode.confirm"
    }));
  });

  it("keeps the formal code null when a system-contract draft is saved", async () => {
    const tx = ownedVersionTx({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          source: "system",
          code: null,
          ownerUserId: "owner-1",
          voidedAt: null,
          contractTypeKey: "material_purchase"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    });
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: { project_name: "新名称" },
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      taxFacts: VALID_TAX_FACTS
    });

    expect(tx.contract.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.not.objectContaining({ code: expect.anything() })
    }));
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      metadata: expect.not.objectContaining({ formalCode: expect.anything() })
    }));
  });

  it("preserves server-owned workbench references through the legacy save path", async () => {
    const tx = ownedVersionTx();
    const currentVersion = await tx.contractVersion.findUnique();
    tx.contractVersion.findUnique.mockResolvedValue({
      ...currentVersion,
      draftData: {
        project_name: "旧",
        workbenchReferences: {
          selectedNegotiationRoundId: "server-round",
          selectedOfflineRevisionId: null,
          referencedGeneratedDocumentIds: ["server-document"]
        }
      }
    });
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: {
        project_name: "新名称",
        workbenchReferences: {
          selectedNegotiationRoundId: "forged-round",
          referencedGeneratedDocumentIds: []
        }
      },
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      taxFacts: VALID_TAX_FACTS
    });

    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          draftData: expect.objectContaining({
            workbenchReferences: {
              selectedNegotiationRoundId: "server-round",
              selectedOfflineRevisionId: null,
              referencedGeneratedDocumentIds: ["server-document"]
            }
          })
        })
      })
    );
  });

  it("normalizes a legacy top-level field when the current editor writes fieldValues", async () => {
    const tx = ownedVersionTx();
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: {
        project_name: "旧名称",
        fieldValues: { project_name: "当前名称" }
      },
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      taxFacts: VALID_TAX_FACTS
    });

    const savedDraftData = tx.contractVersion.updateMany.mock.calls[0]?.[0].data.draftData;
    expect(savedDraftData).toMatchObject({
      fieldValues: { project_name: "当前名称" }
    });
    expect(savedDraftData).not.toHaveProperty("project_name");
  });

  it("rejects new or existing company bank bindings through the legacy writer without dropping them", async () => {
    const binding = { protocolVersion: 1, companyEntityId: "entity-1", companyEntityVersionNo: 3, companyEntityVersionId: "entity-version-3", values: { openingBank: "虚构银行", bankAccount: "A-123", paymentBank: "", paymentAccount: "" } };
    const input = { expectedRevision: 4, draftData: {}, clauses: [], pricingNature: "fixed_total" as const, amountSource: "manual" as const, manualAmountCents: "1000000", taxFacts: VALID_TAX_FACTS };
    const tx = ownedVersionTx(); const service = makeService(tx);
    await expect(service.saveDraft("version-1", "owner-1", { ...input, draftData: { companyBankBinding: binding } })).rejects.toThrow("新版合同工作台");
    const version = await tx.contractVersion.findUnique();
    version.draftData = { project_name: "旧", companyBankBinding: binding } as typeof version.draftData;
    for (const draftData of [{}, { companyBankBinding: null }, { companyBankBinding: { ...binding, companyEntityId: "other" } }]) {
      await expect(service.saveDraft("version-1", "owner-1", { ...input, draftData })).rejects.toThrow("新版合同工作台");
    }
    expect(version.draftData).toEqual({ project_name: "旧", companyBankBinding: binding });
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("derives the company entity snapshot and synchronizes the parent contract", async () => {
    const tx = ownedVersionTx({
      $queryRaw: jest.fn().mockResolvedValue([{ id: "entity-1" }]),
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-1",
          name: "云南某建设有限公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: "昆明市",
          dataStatus: "complete",
          currentVersionNo: 3,
          isActive: true
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-version-3",
          companyEntityId: "entity-1",
          versionNo: 3,
          name: "云南某建设有限公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: "昆明市"
        })
      }
    });
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      companyEntityId: "entity-1",
      draftData: { project_name: "新名称", myCompanyEntity: "伪造文本" },
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      taxFacts: VALID_TAX_FACTS
    });

    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        draftData: expect.objectContaining({
          companyEntitySelection: {
            id: "entity-1",
            versionId: "entity-version-3",
            versionNo: 3,
            name: "云南某建设有限公司",
            unifiedSocialCreditCode: "91350211M000100Y46",
            registeredAddress: "昆明市"
          },
          myCompanyEntity: "云南某建设有限公司"
        })
      })
    }));
    expect(tx.contract.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        companyEntityId: "entity-1",
        companyEntityName: "云南某建设有限公司"
      })
    }));
    expect(tx.contractGeneratedDocument.updateMany).not.toHaveBeenCalled();
  });

  it("stores canonical tax facts and mirrors Chinese values into draftData", async () => {
    const tx = ownedVersionTx();
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: { project_name: "新名称", fieldValues: {} },
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      taxFacts: {
        ...VALID_TAX_FACTS,
        defaultTaxRatePercent: "13.00"
      }
    });

    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: new Prisma.Decimal("13"),
          taxFactStatus: "draft",
          taxFactSource: "contract_document",
          taxFactRevision: { increment: 1 },
          taxFactsFrozenAt: null,
          draftData: {
            fieldValues: {
              project_name: "新名称",
              invoiceType: "增值税专用发票",
              taxRatePercent: "13"
            }
          }
        })
      })
    );
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        metadata: expect.objectContaining({
          taxFactsBefore: expect.objectContaining({ invoiceType: null }),
          taxFactsAfter: {
            invoiceType: "vat_special",
            taxMode: "single_rate",
            defaultTaxRatePercent: "13",
            source: "contract_document"
          }
        })
      })
    );
  });

  it.each(["-1", "101", "13.1234567"] as const)(
    "rejects an invalid canonical tax rate %s",
    async (defaultTaxRatePercent) => {
      const tx = ownedVersionTx();
      const service = makeService(tx);

      await expect(service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: {},
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000",
        taxFacts: {
          ...VALID_TAX_FACTS,
          defaultTaxRatePercent
        }
      })).rejects.toThrow("税率");
      expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    }
  );

  it("rejects a manual amount whenever a priced bill has real rows", async () => {
    const tx = ownedVersionTx();
    tx.contractBillRow.findMany.mockResolvedValue([
      { contractBillId: "bill-1" }
    ]);
    const service = makeService(tx);

    await expect(service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: {},
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      amountAdjustmentReason: "不再允许覆盖",
      taxFacts: VALID_TAX_FACTS
    })).rejects.toThrow("存在计价清单时，合同金额必须来自清单合计");
  });

  it("stores zero as the internal amount for an unlimited framework contract", async () => {
    const tx = ownedVersionTx();
    tx.contractVersion.findUnique.mockResolvedValue({
      ...(await tx.contractVersion.findUnique()),
      amountLimitType: "unlimited"
    });
    tx.contractBillRow.findMany.mockResolvedValue([
      { contractBillId: "bill-1" }
    ]);
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: {},
      clauses: [],
      pricingNature: "framework",
      amountSource: "bill_sum",
      taxFacts: VALID_TAX_FACTS
    });

    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amountSource: "bill_sum",
          amountCents: 0n
        })
      })
    );
  });

  it("stores an optional estimate only for an unlimited framework contract", async () => {
    const tx = ownedVersionTx();
    tx.contractVersion.findUnique.mockResolvedValue({
      ...(await tx.contractVersion.findUnique()),
      amountLimitType: "unlimited"
    });
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: {},
      clauses: [],
      pricingNature: "framework",
      amountSource: "bill_sum",
      estimatedAmountCents: "300000",
      taxFacts: VALID_TAX_FACTS
    });

    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amountCents: 0n,
          estimatedAmountCents: 300_000n
        })
      })
    );
  });

  it("rejects an estimate on a fixed or capped contract", async () => {
    const tx = ownedVersionTx();
    const service = makeService(tx);

    await expect(service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: {},
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      estimatedAmountCents: "300000",
      taxFacts: VALID_TAX_FACTS
    })).rejects.toThrow("预计发生金额仅适用于无固定总价合同");
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["manual", "1200000"],
    ["bill_sum", undefined]
  ] as const)("fails closed when a change draft %s amount drifts from its frozen declaration", async (amountSource, manualAmountCents) => {
    const tx = ownedVersionTx();
    if (amountSource === "bill_sum") {
      tx.contractBillRow.findMany.mockResolvedValue([{ contractBillId: "bill-1" }]);
    }
    tx.contractVersion.findUnique
      .mockResolvedValueOnce({
        id: "version-2",
        contractId: "contract-1",
        status: "draft",
        draftRevision: 4,
        changeType: "supplement",
        baseVersionId: "version-1",
        changeDirection: "increase",
        changeAmountCents: 100_000n,
        amountCents: 1_100_000n,
        pricingNature: "fixed_total",
        amountSource,
        draftData: { project_name: "旧" },
        templateSnapshot: {
          ...TEMPLATE_SNAPSHOT,
          supplementChangePolicy: {
            version: 1,
            editableFieldKeys: ["project_name"],
            editableClauseKeys: [],
            coreClauseKeys: ["clause_1"]
          }
        },
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      })
      .mockResolvedValueOnce({
        id: "version-1",
        amountCents: 1_000_000n,
        draftData: { project_name: "旧" },
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      });
    const service = makeService(tx);

    await expect(service.saveDraft("version-2", "owner-1", {
      expectedRevision: 4,
      draftData: { project_name: "新" },
      clauses: TEMPLATE_SNAPSHOT.clauseSchema,
      pricingNature: "fixed_total",
      amountSource,
      taxFacts: VALID_TAX_FACTS,
      ...(manualAmountCents ? { manualAmountCents } : {})
    })).rejects.toThrow("合同当前金额必须与已声明的增减金额保持一致");
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("saves an allowed schema child inside draftData.fieldValues", async () => {
    const changeTemplate = {
      ...TEMPLATE_SNAPSHOT,
      fieldSchema: [
        ...TEMPLATE_SNAPSHOT.fieldSchema,
        { key: "site_name", label: "项目名称", type: "text" },
        { key: "site_address", label: "项目地址", type: "text" }
      ],
      supplementChangePolicy: {
        version: 1,
        editableFieldKeys: ["site_name"],
        editableClauseKeys: [],
        coreClauseKeys: ["clause_1"]
      }
    };
    const baseDraftData = {
      contractName: "原合同",
      myCompanyEntity: "甲方公司",
      companyEntitySelection: {
        id: "entity-1",
        versionId: "entity-version-3",
        versionNo: 3,
        name: "甲方公司",
        unifiedSocialCreditCode: "91350211M000100Y46",
        registeredAddress: null
      },
      fieldValues: { site_name: "旧项目", site_address: "旧地址" },
      partyValues: { party_a: "甲方公司", party_b: "乙方公司" }
    };
    const tx = ownedVersionTx();
    tx.contractVersion.findUnique
      .mockResolvedValueOnce({
        id: "version-2",
        contractId: "contract-1",
        status: "draft",
        draftRevision: 4,
        changeType: "supplement",
        baseVersionId: "version-1",
        changeDirection: "increase",
        changeAmountCents: 100_000n,
        amountCents: 1_100_000n,
        pricingNature: "fixed_total",
        amountSource: "manual",
        amountAdjustmentReason: "冻结声明调整",
        draftData: baseDraftData,
        templateSnapshot: changeTemplate,
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      })
      .mockResolvedValueOnce({
        id: "version-1",
        amountCents: 1_000_000n,
        draftData: baseDraftData,
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      });
    const service = makeService(tx);
    const candidateDraftData = {
      contractName: baseDraftData.contractName,
      fieldValues: { ...baseDraftData.fieldValues, site_name: "新项目" },
      partyValues: baseDraftData.partyValues
    };

    await service.saveDraft("version-2", "owner-1", {
      expectedRevision: 4,
      draftData: candidateDraftData,
      clauses: TEMPLATE_SNAPSHOT.clauseSchema,
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1100000",
      amountAdjustmentReason: "冻结声明调整",
      taxFacts: VALID_TAX_FACTS
    });

    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          draftData: expect.objectContaining({
            myCompanyEntity: "甲方公司",
            companyEntitySelection: baseDraftData.companyEntitySelection,
            fieldValues: expect.objectContaining({
              site_name: "新项目",
              invoiceType: "增值税专用发票",
              taxRatePercent: "13"
            })
          })
        })
      })
    );
  });

  it("rejects a wrong value type even when the field key is allowed", () => {
    const service = makeService(ownedVersionTx()) as unknown as {
      validateDraftAgainstTemplate(
        draftData: Record<string, unknown>,
        clauses: unknown[],
        template: typeof TEMPLATE_SNAPSHOT
      ): void;
    };

    expect(() => service.validateDraftAgainstTemplate(
      { fieldValues: { project_name: 123 } },
      [],
      TEMPLATE_SNAPSHOT
    )).toThrow("字段 project_name 填写类型不正确");
  });

  it("fails closed when a supplement tries to change any payment settlement basis field", async () => {
    const tx = ownedVersionTx({
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([{
          name: "进度款",
          stageType: "progress",
          basis: "current_settlement",
          ratioBps: 8000,
          fixedAmountCents: null,
          triggerAnchor: "settlement_effective",
          triggerEvent: "结算归档确认生效",
          dueDays: 30,
          advanceDeductionMode: "none",
          advanceDeductionRatioBps: null,
          advanceDeductionStartRatioBps: null,
          requiresInvoice: true,
          allowsEarlyPayment: false,
          allowsInstallments: true,
          retentionBps: null,
          originalText: "原付款条款"
        }]),
        deleteMany: jest.fn(),
        createMany: jest.fn()
      }
    });
    tx.contractVersion.findUnique
      .mockResolvedValueOnce({
        id: "version-2",
        contractId: "contract-1",
        status: "draft",
        draftRevision: 4,
        changeType: "supplement",
        baseVersionId: "version-1",
        changeDirection: "increase",
        changeAmountCents: 100_000n,
        amountCents: 1_100_000n,
        pricingNature: "fixed_total",
        amountSource: "manual",
        draftData: { project_name: "旧" },
        templateSnapshot: TEMPLATE_SNAPSHOT,
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      })
      .mockResolvedValueOnce({
        id: "version-1",
        amountCents: 1_000_000n,
        draftData: { project_name: "旧" },
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      });
    tx.paymentTermsVersion.findFirst.mockResolvedValue({ id: "terms-2", originalText: "原付款条款" });
    const service = makeService(tx);

    await expect(service.saveDraft("version-2", "owner-1", {
      expectedRevision: 4,
      draftData: { project_name: "旧" },
      clauses: TEMPLATE_SNAPSHOT.clauseSchema,
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1100000",
      taxFacts: VALID_TAX_FACTS,
      paymentTermsOriginalText: "原付款条款",
      paymentStages: [{
        name: "进度款",
        basis: "current_settlement",
        ratioBps: 9000,
        triggerEvent: "结算归档确认生效",
        dueDays: 30,
        requiresInvoice: true,
        allowsInstallments: true,
        originalText: "原付款条款"
      }]
    })).rejects.toThrow("合同变更不得修改付款条款原文或结算基础规则");
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("treats an unchanged partial payment text payload as a no-op for change drafts", async () => {
    const tx = ownedVersionTx();
    tx.contractVersion.findUnique
      .mockResolvedValueOnce({
        id: "version-2",
        contractId: "contract-1",
        status: "draft",
        draftRevision: 4,
        changeType: "supplement",
        baseVersionId: "version-1",
        changeDirection: "increase",
        changeAmountCents: 100_000n,
        amountCents: 1_100_000n,
        pricingNature: "fixed_total",
        amountSource: "manual",
        draftData: { project_name: "旧" },
        templateSnapshot: TEMPLATE_SNAPSHOT,
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      })
      .mockResolvedValueOnce({
        id: "version-1",
        amountCents: 1_000_000n,
        draftData: { project_name: "旧" },
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      });
    tx.paymentTermsVersion.findFirst.mockResolvedValue({
      id: "terms-2",
      originalText: "原付款条款"
    });
    const service = makeService(tx);

    await service.saveDraft("version-2", "owner-1", {
      expectedRevision: 4,
      draftData: { project_name: "旧" },
      clauses: TEMPLATE_SNAPSHOT.clauseSchema,
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1100000",
      amountAdjustmentReason: "冻结声明调整",
      taxFacts: VALID_TAX_FACTS,
      paymentTermsOriginalText: "原付款条款"
    });

    expect(tx.paymentTermsVersion.update).not.toHaveBeenCalled();
    expect(tx.paymentTermsStage.deleteMany).not.toHaveBeenCalled();
    expect(tx.paymentTermsStage.createMany).not.toHaveBeenCalled();
  });

  it("treats unchanged partial payment stages as a no-op for change drafts", async () => {
    const storedStage = {
      name: "进度款",
      stageType: "progress",
      basis: "current_settlement",
      ratioBps: 8000,
      fixedAmountCents: null,
      triggerAnchor: "settlement_effective",
      triggerEvent: "结算归档确认生效",
      dueDays: 30,
      advanceDeductionMode: "none",
      advanceDeductionRatioBps: null,
      advanceDeductionStartRatioBps: null,
      requiresInvoice: true,
      allowsEarlyPayment: false,
      allowsInstallments: true,
      retentionBps: null,
      originalText: "原付款条款"
    };
    const tx = ownedVersionTx({
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([storedStage]),
        deleteMany: jest.fn(),
        createMany: jest.fn()
      }
    });
    tx.contractVersion.findUnique
      .mockResolvedValueOnce({
        id: "version-2",
        contractId: "contract-1",
        status: "draft",
        draftRevision: 4,
        changeType: "supplement",
        baseVersionId: "version-1",
        changeDirection: "increase",
        changeAmountCents: 100_000n,
        amountCents: 1_100_000n,
        pricingNature: "fixed_total",
        amountSource: "manual",
        draftData: { project_name: "旧" },
        templateSnapshot: TEMPLATE_SNAPSHOT,
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      })
      .mockResolvedValueOnce({
        id: "version-1",
        amountCents: 1_000_000n,
        draftData: { project_name: "旧" },
        clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
      });
    tx.paymentTermsVersion.findFirst.mockResolvedValue({
      id: "terms-2",
      originalText: "原付款条款"
    });
    const service = makeService(tx);

    await service.saveDraft("version-2", "owner-1", {
      expectedRevision: 4,
      draftData: { project_name: "旧" },
      clauses: TEMPLATE_SNAPSHOT.clauseSchema,
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1100000",
      amountAdjustmentReason: "冻结声明调整",
      taxFacts: VALID_TAX_FACTS,
      paymentStages: [{
        name: "进度款",
        basis: "current_settlement",
        ratioBps: 8000,
        triggerEvent: "结算归档确认生效",
        dueDays: 30,
        requiresInvoice: true,
        allowsInstallments: true,
        originalText: "原付款条款"
      }]
    });

    expect(tx.paymentTermsVersion.update).not.toHaveBeenCalled();
    expect(tx.paymentTermsStage.deleteMany).not.toHaveBeenCalled();
    expect(tx.paymentTermsStage.createMany).not.toHaveBeenCalled();
  });

  it("allows an incomplete draft to save", async () => {
    const tx = ownedVersionTx();
    const service = makeService(tx);

    await expect(
      service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: {},
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000",
        amountAdjustmentReason: "草稿尚未录完",
        taxFacts: {
          ...VALID_TAX_FACTS,
          invoiceType: null,
          defaultTaxRatePercent: null
        }
      })
    ).resolves.toBeDefined();
  });

  it("does not require the legacy adjustment reason for a fixed total without priced rows", async () => {
    const tx = ownedVersionTx();
    const service = makeService(tx);

    await expect(
      service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: {},
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "2000000",
        taxFacts: VALID_TAX_FACTS
      })
    ).resolves.toBeDefined();
    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amountAdjustmentReason: null })
      })
    );
  });

  it("saves structured payment terms with the draft", async () => {
    const tx = ownedVersionTx({
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-1" }),
        update: jest.fn().mockResolvedValue({ id: "terms-1" })
      },
      paymentTermsStage: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    });
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: { project_name: "新名称" },
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      taxFacts: VALID_TAX_FACTS,
      paymentTermsOriginalText: "结算归档后30天内付款80%。",
      paymentStages: [
        {
          name: "当期结算款",
          basis: "current_settlement",
          ratioBps: 8000,
          triggerEvent: "结算归档确认生效",
          dueDays: 30,
          requiresInvoice: true,
          allowsInstallments: true,
          originalText: "结算归档后30天内付款80%。"
        }
      ]
    });

    expect(tx.paymentTermsVersion.update).toHaveBeenCalledWith({
      where: { id: "terms-1" },
      data: { originalText: "结算归档后30天内付款80%。" }
    });
    expect(tx.paymentTermsStage.deleteMany).toHaveBeenCalledWith({
      where: { paymentTermsVersionId: "terms-1" }
    });
    expect(tx.paymentTermsStage.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          paymentTermsVersionId: "terms-1",
          name: "当期结算款",
          stageType: "progress",
          basis: "current_settlement",
          ratioBps: 8000,
          dueDays: 30,
          requiresInvoice: true,
          allowsEarlyPayment: false,
          allowsInstallments: true
        })
      ]
    });
  });

  it("keeps an identical aggregate payment-term snapshot stable", async () => {
    const stage = {
      id: "stage-1",
      name: "当期结算款",
      stageType: "progress",
      basis: "current_settlement",
      ratioBps: 8000,
      fixedAmountCents: null,
      triggerAnchor: "settlement_effective",
      triggerEvent: "结算归档确认生效",
      dueDays: 30,
      advanceDeductionMode: "none",
      advanceDeductionRatioBps: null,
      advanceDeductionStartRatioBps: null,
      requiresInvoice: true,
      allowsEarlyPayment: false,
      allowsInstallments: true,
      retentionBps: null,
      originalText: "结算归档后30天内付款80%。",
      createdAt: new Date()
    };
    const tx = {
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-1",
          originalText: "结算归档后30天内付款80%。"
        }),
        update: jest.fn()
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([stage]),
        update: jest.fn(),
        deleteMany: jest.fn(),
        createMany: jest.fn()
      }
    };
    const service = makeService(tx as never);

    await expect(
      service.replacePaymentTermsInTransaction(
        tx as never,
        { contractTypeKey: "material_purchase" },
        {
          id: "version-1",
          settlementMode: "settlement_required"
        } as never,
        {
          originalText: "结算归档后30天内付款80%。",
          stages: [
            {
              name: stage.name,
              basis: stage.basis,
              ratioBps: stage.ratioBps,
              triggerEvent: stage.triggerEvent,
              dueDays: stage.dueDays,
              requiresInvoice: stage.requiresInvoice,
              allowsEarlyPayment: stage.allowsEarlyPayment,
              allowsInstallments: stage.allowsInstallments,
              originalText: stage.originalText
            }
          ]
        } as never
      )
    ).resolves.toEqual({ changed: false });
    expect(tx.paymentTermsVersion.update).not.toHaveBeenCalled();
    expect(tx.paymentTermsStage.update).not.toHaveBeenCalled();
    expect(tx.paymentTermsStage.deleteMany).not.toHaveBeenCalled();
    expect(tx.paymentTermsStage.createMany).not.toHaveBeenCalled();
  });

  it("updates only the changed aggregate payment stage", async () => {
    const stage = {
      id: "stage-1",
      name: "原阶段",
      stageType: "progress",
      basis: "current_settlement",
      ratioBps: 8000,
      fixedAmountCents: null,
      triggerAnchor: "settlement_effective",
      triggerEvent: "结算归档确认生效",
      dueDays: 30,
      advanceDeductionMode: "none",
      advanceDeductionRatioBps: null,
      advanceDeductionStartRatioBps: null,
      requiresInvoice: true,
      allowsEarlyPayment: false,
      allowsInstallments: true,
      retentionBps: null,
      originalText: "原条款",
      createdAt: new Date()
    };
    const tx = {
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-1",
          originalText: "原条款"
        }),
        update: jest.fn()
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([stage]),
        update: jest.fn().mockResolvedValue({ id: stage.id }),
        deleteMany: jest.fn(),
        createMany: jest.fn()
      }
    };
    const service = makeService(tx as never);

    await expect(
      service.replacePaymentTermsInTransaction(
        tx as never,
        { contractTypeKey: "material_purchase" },
        {
          id: "version-1",
          settlementMode: "settlement_required"
        } as never,
        {
          originalText: "原条款",
          stages: [
            {
              name: "更新阶段",
              basis: "current_settlement",
              ratioBps: 8000,
              triggerEvent: "结算归档确认生效",
              dueDays: 30,
              requiresInvoice: true,
              allowsEarlyPayment: false,
              allowsInstallments: true,
              originalText: "原条款"
            }
          ]
        } as never
      )
    ).resolves.toEqual({ changed: true });
    expect(tx.paymentTermsStage.update).toHaveBeenCalledWith({
      where: { id: "stage-1" },
      data: expect.objectContaining({ name: "更新阶段" })
    });
    expect(tx.paymentTermsStage.deleteMany).not.toHaveBeenCalled();
    expect(tx.paymentTermsStage.createMany).not.toHaveBeenCalled();
  });

  it.each(["inside", "upward"])("binds company bank fields for %s in the aggregate draft transaction using the locked version", async (relationship) => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "entity-1" }]),
      companyEntity: { findUnique: jest.fn().mockResolvedValue({ id: "entity-1", dataStatus: "complete", currentVersionNo: 3, isActive: true }) },
      companyEntityVersion: { findUnique: jest.fn().mockResolvedValue({ id: "version-3", versionNo: 3, name: "虚构公司", unifiedSocialCreditCode: "TEST", registeredAddress: null }) },
      contractBill: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const binding = { protocolVersion: 1, companyEntityId: "entity-1", companyEntityVersionNo: 3, values: { openingBank: "虚构银行", bankAccount: "A-123", paymentBank: "", paymentAccount: "" } };
    const result = await makeService(tx as never).prepareAggregateDraftFieldsInTransaction(tx as never,
      { id: "version-1", changeType: "initial", baseVersionId: null, draftData: {}, templateSnapshot: { ...TEMPLATE_SNAPSHOT, billSchema: [] }, clauseSnapshot: [], amountLimitType: "capped", pricingNature: "fixed_total", amountSource: "manual", amountCents: 1000000n, estimatedAmountCents: null, amountAdjustmentReason: null, invoiceType: "vat_special", taxMode: "single_rate", defaultTaxRatePercent: new Prisma.Decimal("13"), taxFactSource: "contract_document", layoutTemplateVersionId: null } as never,
      { expectedRevision: 4, draft: { companyEntityId: "entity-1", draftData: { contractBasics: { relationship }, companyBankBinding: binding }, clauses: [], pricingNature: "fixed_total", amountSource: "manual", manualAmountCents: "1000000", taxFacts: VALID_TAX_FACTS }, negotiationDocuments: { referencedGeneratedDocumentIds: [] } } as never);
    expect(result.changed).toBe(true);
    expect(result.storedDraftData).toEqual(expect.objectContaining({ companyBankBinding: { ...binding, companyEntityVersionId: "version-3" } }));
    expect(tx.companyEntityVersion.findUnique).toHaveBeenCalled();
  });

  it("accepts validated nested DTO instances and treats absent versus empty negotiation references as identical", async () => {
    class ValidatedClauseDto {}
    class ValidatedTaxFactsDto {}
    class ValidatedPaymentStageDto {}
    const clause = Object.assign(new ValidatedClauseDto(), {
      key: "clause_1",
      title: "第一条",
      numberingMode: "automatic" as const,
      content: { text: "合同条款" }
    });
    const taxFacts = Object.assign(new ValidatedTaxFactsDto(), VALID_TAX_FACTS);
    const paymentStage = Object.assign(new ValidatedPaymentStageDto(), {
      name: "合同约定付款",
      basis: "contract_amount" as const,
      ratioBps: 8000,
      triggerEvent: "合同归档确认生效",
      dueDays: 30,
      requiresInvoice: true,
      allowsEarlyPayment: false,
      allowsInstallments: true,
      originalText: "合同归档确认生效后按约定比例付款。"
    });
    const tx = {
      contractBill: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = makeService(tx as never);

    await expect(
      service.prepareAggregateDraftFieldsInTransaction(
        tx as never,
        {
          id: "version-1",
          changeType: "initial",
          baseVersionId: null,
          draftData: {},
          templateSnapshot: {
            ...TEMPLATE_SNAPSHOT,
            billSchema: []
          },
          clauseSnapshot: [{ ...clause }],
          amountLimitType: "capped",
          pricingNature: "fixed_total",
          amountSource: "manual",
          amountCents: 1_000_000n,
          estimatedAmountCents: null,
          amountAdjustmentReason: null,
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: new Prisma.Decimal("13"),
          taxFactSource: "contract_document",
          layoutTemplateVersionId: null
        } as never,
        {
          expectedRevision: 4,
          draft: {
            draftData: {},
            clauses: [clause],
            pricingNature: "fixed_total",
            amountSource: "manual",
            manualAmountCents: "1000000",
            taxFacts
          },
          paymentTerms: {
            originalText: "合同归档确认生效后按约定比例付款。",
            stages: [paymentStage]
          },
          negotiationDocuments: {
            referencedGeneratedDocumentIds: []
          }
        } as never
      )
    ).resolves.toEqual(
      expect.objectContaining({
        workbenchReferencesChanged: false,
        data: expect.objectContaining({
          clauseSnapshot: [expect.objectContaining({ key: "clause_1" })]
        })
      })
    );
  });

  it("为通用合同保存合同生效后的冻结直接付款阶段", async () => {
    const tx = ownedVersionTx({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null,
          contractTypeKey: "generic_contract"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-1" }),
        update: jest.fn().mockResolvedValue({ id: "terms-1" })
      },
      paymentTermsStage: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    });
    const service = makeService(tx);

    await service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: { project_name: "通用合同" },
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      taxFacts: VALID_TAX_FACTS,
      paymentTermsOriginalText: "合同生效后30天内付款70%。",
      paymentStages: [
        {
          name: "合同约定付款",
          basis: "contract_amount",
          ratioBps: 7000,
          triggerEvent: "合同归档确认生效",
          dueDays: 30,
          requiresInvoice: true,
          allowsInstallments: true,
          originalText: "合同生效后30天内付款70%。"
        }
      ]
    });

    expect(tx.paymentTermsStage.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          paymentTermsVersionId: "terms-1",
          name: "合同约定付款",
          stageType: "progress",
          basis: "contract_amount",
          ratioBps: 7000,
          triggerAnchor: "contract_effective",
          triggerEvent: "合同归档确认生效"
        })
      ]
    });
  });

  it("拒绝通用合同伪造当期结算付款阶段", async () => {
    const tx = ownedVersionTx({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null,
          contractTypeKey: "generic_contract"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    });
    const service = makeService(tx);

    await expect(service.saveDraft("version-1", "owner-1", {
      expectedRevision: 4,
      draftData: {},
      clauses: [],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "1000000",
      taxFacts: VALID_TAX_FACTS,
      paymentStages: [{
        name: "当期结算款",
        basis: "current_settlement",
        ratioBps: 10000,
        triggerEvent: "结算归档确认生效",
        dueDays: 0,
        requiresInvoice: true,
        allowsInstallments: true,
        originalText: "不合法条款"
      }]
    })).rejects.toThrow("直接付款合同付款条款必须按合同金额计算");
  });

  it("does not use generated-document revision invalidation from the retired save path", async () => {
    const tx = ownedVersionTx({
      contractGeneratedDocument: {
        updateMany: jest.fn().mockRejectedValue(new Error("stale update failed"))
      }
    });
    const service = makeService(tx);

    await expect(service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: { project_name: "新名称" },
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000",
        taxFacts: VALID_TAX_FACTS
      })).resolves.toBeDefined();

    expect(tx.contractGeneratedDocument.updateMany).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalled();
  });

  it("rejects stale autosave without overwriting server data", async () => {
    const tx = ownedVersionTx({
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          draftRevision: 5,
          amountCents: 0n,
          pricingNature: "fixed_total",
          amountSource: "manual",
          layoutTemplateVersionId: null,
          draftData: { project_name: "服务器值" },
          templateSnapshot: TEMPLATE_SNAPSHOT,
          clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema,
          businessTemplateVersionId: "template-version-1"
        }),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      }
    });
    const service = makeService(tx);

    await expect(
      service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: { project_name: "本地修改" },
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000",
        taxFacts: VALID_TAX_FACTS
      })
    ).rejects.toThrow("合同草稿已被他人更新，请刷新后重新编辑");

    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.contractGeneratedDocument.updateMany).not.toHaveBeenCalled();
  });

  it("allows only the owner to edit a draft", async () => {
    const tx = ownedVersionTx();
    const service = makeService(tx);

    await expect(
      service.saveDraft("version-1", "intruder-1", {
        expectedRevision: 4,
        draftData: { project_name: "x" },
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000",
        taxFacts: VALID_TAX_FACTS
      })
    ).rejects.toThrow();
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("allows a contract director to view and transfer a draft", async () => {
    const tx = {
      $queryRaw: contractDraftBoundaryQuery(),
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractVersion: editableContractVersionModel(),
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-director" }]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ key: "contract_director" }])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "owner-2", isActive: true })
      },
      projectMember: {
        findFirst: jest.fn().mockResolvedValue({ userId: "owner-2" })
      },
      auditLog: { create: jest.fn() }
    };
    const service = makeService(tx);

    await service.transferDraft("contract-1", "director-1", { toUserId: "owner-2" });

    expect(tx.contract.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null
        }),
        data: { ownerUserId: "owner-2" }
      })
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: expect.objectContaining({ fromOwnerUserId: "owner-1", toUserId: "owner-2" })
      })
    );
  });

  it("publishes transfer capability for the exact latest editable contract version", async () => {
    const tx = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          voidedAt: null
        })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "version-1" })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ key: "contract_director" }])
      }
    };
    const service = makeService(tx);

    await expect(
      (service as unknown as {
        getTransferCapability(contractId: string, actorUserId: string): Promise<unknown>;
      }).getTransferCapability("contract-1", "director-1")
    ).resolves.toEqual({
      contractId: "contract-1",
      contractVersionId: "version-1",
      availableActions: ["transfer_contract_draft"]
    });
  });

  it("rejects transfer when the page version is no longer the latest editable version", async () => {
    const tx = {
      $queryRaw: contractDraftBoundaryQuery(),
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractVersion: editableContractVersionModel(),
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ key: "contract_director" }])
      },
      auditLog: { create: jest.fn() }
    };
    const service = makeService(tx);

    await expect(
      service.transferDraft("contract-1", "director-1", {
        toUserId: "owner-2",
        expectedContractVersionId: "version-stale"
      })
    ).rejects.toThrow("合同草稿版本已变化");
    expect(tx.contract.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("lists current and voided drafts separately", async () => {
    const myRows = [{ id: "contract-1", voidedAt: null }];
    const voidedRows = [{ id: "contract-2", voidedAt: new Date() }];
    const prisma = {
      contract: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }: { where: Record<string, unknown> }) =>
            Promise.resolve(where.voidedAt === null ? myRows : voidedRows)
          )
      },
      contractVersion: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ contractId: "contract-1" }, { contractId: "contract-2" }])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    } as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    const mine = await service.listDrafts("owner-1", "my");
    const voided = await service.listDrafts("owner-1", "voided");

    expect(mine).toEqual(myRows);
    expect(voided).toEqual(voidedRows);
  });

  it("excludes marker and relation-drift takeovers from the legacy draft list", async () => {
    const contracts = [
      { id: "contract-system", voidedAt: null },
      { id: "contract-marker", voidedAt: null },
      { id: "contract-relation", voidedAt: null }
    ];
    const prisma = {
      contract: {
        findMany: jest.fn().mockImplementation(({ where }) => Promise.resolve(
          contracts.filter((contract) => where.id.in.includes(contract.id))
        ))
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "version-system", contractId: "contract-system", changeType: "original" },
          {
            id: "version-marker",
            contractId: "contract-marker",
            changeType: "historical_takeover"
          },
          { id: "version-relation", contractId: "contract-relation", changeType: "original" }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          { contractVersionId: "version-relation" }
        ])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    } as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    await expect(service.listDrafts("owner-1", "my")).resolves.toEqual([
      contracts[0]
    ]);
    expect(prisma.contract.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ["contract-system"] } })
    }));
  });

  it("rejects an exact relation before a legacy GET status error", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          projectId: "project-1"
        })
      }
    } as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    await expect(service.getDraftFromExactVersion({
      id: "version-1",
      contractId: "contract-1",
      status: "effective",
      changeType: "original"
    } as never, "owner-1")).rejects.toMatchObject({
      response: {
        code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
        projectId: "project-1",
        takeoverId: "takeover-1"
      }
    });
    expect(prisma.contractTakeover.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.contractTakeover.findUnique).toHaveBeenCalledWith({
      where: { contractVersionId: "version-1" },
      select: { id: true, contractId: true, projectId: true }
    });
  });

  it.each([
    ["contract", { contractId: "contract-other", projectId: "project-1" }],
    ["project", { contractId: "contract-1", projectId: "project-other" }]
  ] as const)(
    "does not disclose takeover coordinates when the legacy GET relation drifts by %s",
    async (_coordinate, drift) => {
      const prisma = {
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            ownerUserId: "owner-1",
            voidedAt: null
          })
        },
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue({
            id: "takeover-drift",
            ...drift
          })
        }
      } as unknown as PrismaService;
      const service = new ContractWorkbenchService(prisma, audit as never);

      await expect(service.getDraftFromExactVersion({
        id: "version-1",
        contractId: "contract-1",
        status: "draft",
        changeType: "historical_takeover"
      } as never, "owner-1")).rejects.toMatchObject({
        response: {
          code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
          projectId: null,
          takeoverId: null
        }
      });
    }
  );

  it("checks legacy GET view authorization before looking up takeover coordinates", async () => {
    const relation = {
      findUnique: jest.fn().mockResolvedValue({
        id: "takeover-1",
        contractId: "contract-1",
        projectId: "project-1"
      })
    };
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      contractTakeover: relation,
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    } as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    await expect(service.getDraftFromExactVersion({
      id: "version-1",
      contractId: "contract-1",
      status: "draft",
      changeType: "historical_takeover"
    } as never, "other-user")).rejects.toBeInstanceOf(ForbiddenException);
    expect(relation.findUnique).not.toHaveBeenCalled();
  });

  it("returns the authorized contract project without inventing a marker-only takeover id", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue(null)
      }
    } as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    await expect(service.getDraftFromExactVersion({
      id: "version-1",
      contractId: "contract-1",
      status: "draft",
      changeType: "historical_takeover"
    } as never, "owner-1")).rejects.toMatchObject({
      response: {
        code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
        projectId: "project-1",
        takeoverId: null
      }
    });
  });

  it("keeps a later ordinary change of a historical-source contract in the generic workbench", async () => {
    const version = {
      id: "version-change",
      contractId: "contract-1",
      versionNo: 2,
      changeType: "change",
      status: "draft",
      draftRevision: 3,
      firstSubmittedAt: null,
      contractGovernanceVersion: 0,
      amountCents: 0n,
      amountLimitType: "capped",
      draftData: {},
      templateSnapshot: TEMPLATE_SNAPSHOT,
      clauseSnapshot: []
    };
    const relation = { findUnique: jest.fn().mockResolvedValue(null) };
    const prisma = withEmptyDraftLifecycleModels({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          source: "historical_takeover",
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      contractTakeover: relation,
      contractBill: { findMany: jest.fn().mockResolvedValue([]) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) }
    }) as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    await expect(service.getDraftFromExactVersion(version as never, "owner-1"))
      .resolves.toEqual(expect.objectContaining({
        version: expect.objectContaining({
          id: "version-change",
          changeType: "change"
        })
      }));
    expect(relation.findUnique).toHaveBeenCalledTimes(1);
  });

  it("checks preview ownership before looking up a historical relation", async () => {
    const relation = { findUnique: jest.fn() };
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          changeType: "historical_takeover"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      contractTakeover: relation
    };

    await expect(
      makeService(tx).previewTypeChange("version-1", "other-user", {
        expectedRevision: 4,
        targetBusinessTemplateVersionId: "template-version-2"
      })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(relation.findUnique).not.toHaveBeenCalled();
  });

  it("blocks relation drift through both preview and locked legacy mutation loaders", async () => {
    const relation = {
      findUnique: jest.fn().mockResolvedValue({
        id: "takeover-1",
        projectId: "project-1"
      })
    };
    const previewTx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          changeType: "original"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      contractTakeover: relation
    };
    await expect(
      makeService(previewTx).previewTypeChange("version-1", "owner-1", {
        expectedRevision: 4,
        targetBusinessTemplateVersionId: "template-version-2"
      })
    ).rejects.toMatchObject({
      response: { code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED" }
    });

    const lockedTx = ownedVersionTx({
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = query.strings?.join(" ") ?? "";
        if (sql.includes("FOR UPDATE OF cv")) {
          return [{
            id: "version-1",
            contractId: "contract-1",
            changeType: "original",
            hasHistoricalTakeoverRelation: true
          }];
        }
        if (sql.includes("FOR UPDATE OF c")) {
          return [{ id: "contract-1", contractId: "contract-1" }];
        }
        return [];
      })
    });
    await expect(
      makeService(lockedTx).saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: { project_name: "新名称" },
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000",
        taxFacts: VALID_TAX_FACTS
      })
    ).rejects.toMatchObject({
      response: {
        code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
        projectId: null,
        takeoverId: null
      }
    });
    expect(lockedTx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(relation.findUnique).toHaveBeenCalledTimes(1);
  });

  it("blocks legacy readiness before delegating when an exact takeover relation exists", async () => {
    const readiness = { checkAndStore: jest.fn() };
    const prisma = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          changeType: "original"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "owner-1"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          projectId: "project-1"
        })
      }
    } as unknown as PrismaService;
    const service = new ContractWorkbenchService(
      prisma,
      audit as never,
      readiness as never
    );

    await expect(service.checkReadiness("version-1", "owner-1")).rejects.toMatchObject({
      response: { code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED" }
    });
    expect(readiness.checkAndStore).not.toHaveBeenCalled();
  });

  it("allows a contract director to view another owner's draft", async () => {
    const prisma = withEmptyDraftLifecycleModels({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1"
        })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          versionNo: 1,
          changeType: "original",
          status: "draft",
          draftRevision: 3,
          firstSubmittedAt: null,
          contractGovernanceVersion: 0,
          amountCents: 0n,
          amountLimitType: "capped",
          draftData: {},
          templateSnapshot: TEMPLATE_SNAPSHOT,
          clauseSnapshot: []
        })
      },
      contractBill: { findMany: jest.fn().mockResolvedValue([]) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-director", key: "contract_director" }
        ])
      }
    }) as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    const result = await service.getDraft("contract-1", "director-1");

    expect(result).toEqual(
      expect.objectContaining({ contract: expect.objectContaining({ id: "contract-1" }) })
    );
    expect(result.availableActions).toEqual([
      expect.objectContaining({
        key: "delete_pristine_draft",
        enabled: true,
        disabledReason: null,
        requiresComment: false,
        requiresPassword: false
      })
    ]);
  });

  it.each([
    [
      "approval evidence",
      null,
      [{ id: "approval-1" }],
      1,
      "存在审批记录",
      [],
      []
    ],
    [
      "firstSubmittedAt",
      new Date("2026-07-30T01:00:00.000Z"),
      [],
      0,
      "合同曾进入审批",
      [],
      []
    ],
    [
      "an invalidated signed final and cancelled seal task",
      new Date("2026-07-30T01:00:00.000Z"),
      [{ id: "approval-1" }],
      1,
      "存在正式合同文件",
      [{ purpose: "mutually_signed_final", status: "invalidated" }],
      [{ status: "cancelled" }]
    ]
  ] as const)(
    "advertises abandon_application when an otherwise draft version has %s",
    async (
      _evidence,
      firstSubmittedAt,
      approvalInstances,
      approvalActionCount,
      blocker,
      formalFiles,
      sealTasks
    ) => {
    const version = {
      id: "version-1",
      contractId: "contract-1",
      versionNo: 1,
      changeType: "original",
      status: "draft",
      draftRevision: 3,
      firstSubmittedAt,
      contractGovernanceVersion: 0,
      amountCents: 0n,
      amountLimitType: "capped",
      draftData: {},
      templateSnapshot: TEMPLATE_SNAPSHOT,
      clauseSnapshot: []
    };
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractBill: { findMany: jest.fn().mockResolvedValue([]) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue(approvalInstances)
      },
      approvalActionLog: {
        count: jest.fn().mockResolvedValue(approvalActionCount)
      },
      contractFormalFile: { findMany: jest.fn().mockResolvedValue(formalFiles) },
      contractAuthorization: { count: jest.fn().mockResolvedValue(0) },
      contractVersionAuthorizationLink: { count: jest.fn().mockResolvedValue(0) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue(sealTasks) },
      contractArchiveFile: { count: jest.fn().mockResolvedValue(0) },
      settlement: { count: jest.fn().mockResolvedValue(0) },
      paymentRequest: { count: jest.fn().mockResolvedValue(0) }
    } as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    const result = await service.getDraftFromExactVersion(version as never, "owner-1");

    expect(result.lifecycleKind).toBe("approval_draft");
    expect(result.lifecycleBlockers).toContain(blocker);
    expect(result.availableActions).toEqual([
      expect.objectContaining({
        key: "abandon_application",
        enabled: true,
        requiresComment: true
      })
    ]);
    }
  );

  it("returns only safe same-contract authorization reuse candidates", async () => {
    const version = {
      id: "version-2",
      contractId: "contract-1",
      status: "draft",
      draftRevision: 3,
      contractGovernanceVersion: 1,
      amountCents: 0n,
      amountLimitType: "capped",
      changeType: "supplement",
      baseVersionId: null,
      originalBaseAmountCents: 0n,
      cumulativeIncreaseCents: 0n,
      cumulativeDecreaseCents: 0n,
      draftData: {},
      templateSnapshot: TEMPLATE_SNAPSHOT,
      clauseSnapshot: []
    };
    const prisma = withEmptyDraftLifecycleModels({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1"
        })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue(version),
        findMany: jest.fn().mockResolvedValue([
          { id: "version-1", versionNo: 1, status: "effective" }
        ])
      },
      contractBill: { findMany: jest.fn().mockResolvedValue([]) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersionAuthorizationLink: {
        findMany: jest.fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            {
              contractVersionId: "version-1",
              side: "first_party",
              required: true,
              authorizationId: "authorization-1"
            },
            {
              contractVersionId: "version-other",
              side: "counterparty",
              required: true,
              authorizationId: "authorization-other"
            }
          ])
      },
      contractAuthorization: {
        findMany: jest.fn()
          .mockResolvedValue([
            {
              id: "authorization-1",
              originContractVersionId: "version-1",
              side: "first_party",
              grantorName: "我方公司",
              agentName: "张三",
              scopeSummary: "签署、履行、变更及补充协议",
              fileId: "file-1",
              contentSha256: "a".repeat(64),
              pageCount: 1,
              status: "active"
            }
          ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-1",
            storageStatus: "active",
            contentSha256: "a".repeat(64)
          }
        ])
      }
    }) as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    const result = await service.getDraft("contract-1", "owner-1");

    expect(result.governance?.authorizationReuseCandidates).toEqual([
      {
        authorizationId: "authorization-1",
        sourceContractVersionId: "version-1",
        sourceVersionNo: 1,
        sourceVersionStatus: "effective",
        side: "first_party",
        grantorName: "我方公司",
        agentName: "张三",
        scopeSummary: "签署、履行、变更及补充协议",
        contentSha256: "a".repeat(64),
        pageCount: 1,
        fileStatus: "active"
      }
    ]);
    expect(result.governance?.authorizationReuseCandidates[0]).not.toHaveProperty("fileId");
    expect(result.governance?.authorizationReuseCandidates[0]).not.toHaveProperty("objectKey");
  });

  it("projects drifted company documents as stale without writing during a workbench GET", async () => {
    const version = {
      id: "version-1",
      contractId: "contract-1",
      status: "draft",
      draftRevision: 3,
      documentContentRevision: 2,
      documentContentFingerprint: "a".repeat(64),
      changeType: "original",
      draftData: {
        companyEntitySelection: {
          id: "entity-1",
          versionId: "entity-version-3",
          versionNo: 3,
          name: "我方公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: null
        }
      },
      amountCents: 1_000_000n,
      amountLimitType: "capped",
      cumulativeIncreaseCents: 0n,
      cumulativeDecreaseCents: 0n,
      templateSnapshot: TEMPLATE_SNAPSHOT,
      clauseSnapshot: []
    };
    const contractGeneratedDocument = {
      updateMany: jest.fn(),
      findMany: jest.fn().mockResolvedValue([{
          id: "document-1",
          purpose: "draft",
          status: "success",
          sourceRevision: 3,
          inputSnapshot: {
            documentContentRevision: 2,
            documentContentFingerprint: "a".repeat(64)
          },
          docxFileId: "docx-1",
          pdfFileId: "pdf-1",
          createdAt: new Date("2026-07-17T01:00:00.000Z"),
          completedAt: new Date("2026-07-17T01:01:00.000Z")
        }])
    };
    const prisma = withEmptyDraftLifecycleModels({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1"
        })
      },
      contractVersion: { findFirst: jest.fn().mockResolvedValue(version) },
      contractBill: { findMany: jest.fn().mockResolvedValue([]) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument,
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-1",
          isActive: true,
          dataStatus: "complete",
          currentVersionNo: 4
        })
      },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn()
    }) as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    const result = await service.getDraft("contract-1", "owner-1");

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(contractGeneratedDocument.updateMany).not.toHaveBeenCalled();
    expect(result.documents).toEqual([
      expect.objectContaining({
        id: "document-1",
        status: "stale",
        documentContentRevision: 2,
        documentContentFingerprint: "a".repeat(64)
      })
    ]);
    expect(result.documents[0]).not.toHaveProperty("inputSnapshot");
    expect(result.documents).not.toEqual([
      expect.objectContaining({ status: "success" })
    ]);
  });

  it.each([
    [
      "hard formal evidence",
      "original",
      [{ purpose: "mutually_signed_final", status: "active" }],
      "合同版本当前不可按草稿办理，请刷新后重试"
    ],
    [
      "a historical takeover",
      "historical_takeover",
      [],
      "历史接管草稿必须在历史接管工作台办理"
    ]
  ] as const)(
    "rejects a workbench GET with %s before document drift can write",
    async (_reason, changeType, formalFiles, expectedMessage) => {
      const version = {
        id: "version-1",
        contractId: "contract-1",
        versionNo: 1,
        status: "draft",
        draftRevision: 3,
        changeType,
        firstSubmittedAt: null,
        contractGovernanceVersion: 0,
        draftData: {
          companyEntitySelection: {
            id: "entity-1",
            versionId: "entity-version-3",
            versionNo: 3,
            name: "我方公司",
            unifiedSocialCreditCode: "91350211M000100Y46",
            registeredAddress: null
          }
        },
        amountCents: 1_000_000n,
        amountLimitType: "capped",
        cumulativeIncreaseCents: 0n,
        cumulativeDecreaseCents: 0n,
        templateSnapshot: TEMPLATE_SNAPSHOT,
        clauseSnapshot: []
      };
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
        contractVersion: { findUnique: jest.fn().mockResolvedValue(version) },
        companyEntity: {
          findUnique: jest.fn().mockResolvedValue({
            id: "entity-1",
            isActive: true,
            dataStatus: "complete",
            currentVersionNo: 4
          })
        },
        contractGeneratedDocument: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findMany: jest.fn().mockResolvedValue([])
        }
      };
      const prisma = withEmptyDraftLifecycleModels({
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            ownerUserId: "owner-1"
          })
        },
        contractVersion: { findFirst: jest.fn().mockResolvedValue(version) },
        contractBill: { findMany: jest.fn().mockResolvedValue([]) },
        contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
        contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
        paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        contractFormalFile: {
          findMany: jest.fn().mockResolvedValue(formalFiles)
        },
        $transaction: jest.fn(
          async (callback: (client: typeof tx) => unknown) => callback(tx)
        )
      }) as unknown as PrismaService;
      const service = new ContractWorkbenchService(prisma, audit as never);

      await expect(
        service.getDraft("contract-1", "owner-1")
      ).rejects.toThrow(expectedMessage);

      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(tx.contractGeneratedDocument.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it("exposes the single contract change route without threshold enhancement or budget approval", async () => {
    const prisma = withEmptyDraftLifecycleModels({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1"
        })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "version-2",
          contractId: "contract-1",
          status: "draft",
          draftRevision: 1,
          amountCents: 1_200_000n,
          changeType: "change",
          baseVersionId: "version-1",
          amountLimitType: "capped",
          changeAmountCents: 200_000n,
          originalBaseAmountCents: 1_000_000n,
          cumulativeIncreaseCents: 200_000n,
          cumulativeDecreaseCents: 0n,
          templateSnapshot: TEMPLATE_SNAPSHOT,
          clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          versionNo: 1,
          status: "effective",
          amountCents: 1_000_000n
        })
      },
      contractBill: { findMany: jest.fn().mockResolvedValue([]) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) }
    }) as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    const result = await service.getDraft("contract-1", "owner-1");

    expect(result.change.approvalRoute).toEqual([
      "contract_director",
      "project_manager",
      "finance_director",
      "deputy_general_manager",
      "chairman_or_general_manager"
    ]);
    expect(result.change.approvalRoute).not.toContain("budget_director");
    expect(result.change.approvalRouteLabel).toBe("合同变更");
    expect(result.change.enhancedApproval).toBe(false);
    expect(result.change.enhancedApprovalReasons).toEqual([]);
  });

  it("marks an unfrozen historical supplement route explicitly instead of returning an ambiguous empty route", async () => {
    const prisma = withEmptyDraftLifecycleModels({
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "contract-1", ownerUserId: "owner-1" }) },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "version-2", contractId: "contract-1", status: "draft", draftRevision: 1,
          amountCents: 1_100_000n, changeType: "supplement", baseVersionId: "version-1",
          amountLimitType: "capped", changeAmountCents: 100_000n,
          originalBaseAmountCents: 1_000_000n, cumulativeIncreaseCents: 100_000n,
          cumulativeDecreaseCents: 0n, templateSnapshot: TEMPLATE_SNAPSHOT,
          clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1", versionNo: 1, status: "effective", amountCents: 1_000_000n
        })
      },
      contractBill: { findMany: jest.fn().mockResolvedValue([]) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) }
    }) as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    const result = await service.getDraft("contract-1", "owner-1");

    expect(result.change.approvalRoute).toEqual([]);
    expect(result.change.approvalRouteLabel).toBe("历史路线未冻结");
  });

  it("returns a JSON-safe detail read model with string money and string decimals", async () => {
    const prisma = withEmptyDraftLifecycleModels({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          temporaryCode: "草稿-1"
        })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "version-1",
            contractId: "contract-1",
            status: "draft",
            amountCents: 1_234_500n,
            draftRevision: 2,
            invoiceType: "vat_general",
            taxMode: "single_rate",
            defaultTaxRatePercent: new Prisma.Decimal("9"),
            taxFactStatus: "draft",
            taxFactSource: "contract_document",
            taxFactRevision: 3,
            taxFactsFrozenAt: new Date("2026-07-17T01:00:00.000Z"),
            readinessSnapshot: {
              blocking: [
                {
                  key: "field.projectName",
                  section: "fields",
                  message: "工程名称不能为空",
                  location: {
                    sectionId: "professional",
                    fieldKey: "projectName"
                  }
                }
              ],
              warnings: [
                {
                  key: "clause.payment",
                  section: "clauses",
                  message: "付款条款建议复核"
                }
              ],
              checkedRevision: 2,
              checkedDocumentContentRevision: 5,
              checkedDocumentContentFingerprint: "e".repeat(64)
            }
          })
      },
      contractBill: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bill-1",
            contractVersionId: "version-1",
            taxInclusiveAmountCents: 1_234_500n,
            taxExclusiveAmountCents: 1_092_478n,
            taxAmountCents: 142_022n
          }
        ])
      },
      contractBillRow: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "row-1",
            contractBillId: "bill-1",
            quantity: new Prisma.Decimal("2.500000"),
            unitPrice: new Prisma.Decimal("4938.123456"),
            taxRate: new Prisma.Decimal("13"),
            taxInclusiveAmountCents: 1_234_500n,
            taxExclusiveAmountCents: 1_092_478n,
            taxAmountCents: 142_022n
          }
        ])
      },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-1",
          originalText: "结算归档后30天内付款80%。"
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-1",
            name: "当期结算款",
            basis: "current_settlement",
            ratioBps: 8000,
            triggerEvent: "结算归档确认生效",
            dueDays: 30,
            requiresInvoice: true,
            allowsEarlyPayment: true,
            allowsInstallments: true,
            originalText: "结算归档后30天内付款80%。"
          }
        ])
      }
    }) as unknown as PrismaService;
    const service = new ContractWorkbenchService(prisma, audit as never);

    const result = await service.getDraft("contract-1", "owner-1");

    expect(() => JSON.stringify(result)).not.toThrow();
    expect(result.version.amountCents).toBe("1234500");
    expect(result.version.taxFacts).toEqual({
      invoiceType: "vat_general",
      taxMode: "single_rate",
      defaultTaxRatePercent: "9",
      status: "draft",
      source: "contract_document",
      revision: 3,
      frozenAt: "2026-07-17T01:00:00.000Z"
    });
    expect(result.bills[0]?.taxInclusiveAmountCents).toBe("1234500");
    expect(result.bills[0]?.rows[0]?.quantity).toBe("2.5");
    expect(result.paymentTerms).toEqual({
      originalText: "结算归档后30天内付款80%。",
      stages: [
        expect.objectContaining({
          name: "当期结算款",
          basis: "current_settlement",
          ratioBps: 8000,
          dueDays: 30,
          requiresInvoice: true,
          allowsEarlyPayment: true
        })
      ]
    });
    expect(prisma.paymentTermsStage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          allowsEarlyPayment: true
        })
      })
    );
    const row = result.bills[0]?.rows[0] as Record<string, unknown> | undefined;
    expect(row?.unitPrice).toBe("4938.123456");
    expect(row?.taxRatePercent).toBe("13");
    expect(result.readiness).toEqual({
      ready: false,
      blockingMessages: ["工程名称不能为空"],
      warningMessages: ["付款条款建议复核"],
      blocking: [
        {
          key: "field.projectName",
          section: "fields",
          message: "工程名称不能为空",
          location: {
            sectionId: "professional",
            fieldKey: "projectName"
          }
        }
      ],
      warnings: [
        {
          key: "clause.payment",
          section: "clauses",
          message: "付款条款建议复核"
        }
      ],
      checkedRevision: 2,
      checkedDocumentContentRevision: 5,
      checkedDocumentContentFingerprint: "e".repeat(64)
    });
  });

  it.each([1, 2])("projects remainder-cancellation capability from one batched lineage lookup for protocol %s", async (numericProtocolVersion) => {
    const version = {
      id: "version-2",
      contractId: "contract-1",
      status: "draft",
      draftRevision: 9,
      firstSubmittedAt: null,
      changeType: "change",
      baseVersionId: "version-1",
      contractGovernanceVersion: 0,
      amountCents: 200_000n,
      amountLimitType: "capped",
      originalBaseAmountCents: 100_000n,
      cumulativeIncreaseCents: 100_000n,
      cumulativeDecreaseCents: 0n,
      templateSnapshot: TEMPLATE_SNAPSHOT,
      clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema,
      draftData: {}
    };
    const rows = [
      {
        id: "row-occupied",
        contractBillId: "bill-1",
        rowKey: "occupied",
        sortOrder: 0,
        unit: "m3",
        quantity: new Prisma.Decimal("10"),
        unitPrice: new Prisma.Decimal("100"),
        taxRate: new Prisma.Decimal("0"),
        taxInclusiveAmountCents: 100_000n,
        taxExclusiveAmountCents: 100_000n,
        taxAmountCents: 0n
      },
      {
        id: "row-new",
        contractBillId: "bill-1",
        rowKey: "new",
        sortOrder: 1,
        unit: "m3",
        quantity: new Prisma.Decimal("1"),
        unitPrice: new Prisma.Decimal("100"),
        taxRate: new Prisma.Decimal("0"),
        taxInclusiveAmountCents: 10_000n,
        taxExclusiveAmountCents: 10_000n,
        taxAmountCents: 0n
      },
      {
        id: "row-no-remainder",
        contractBillId: "bill-1",
        rowKey: "no-remainder",
        sortOrder: 2,
        unit: "m3",
        quantity: new Prisma.Decimal("2"),
        unitPrice: new Prisma.Decimal("100"),
        taxRate: new Prisma.Decimal("0"),
        taxInclusiveAmountCents: 20_000n,
        taxExclusiveAmountCents: 20_000n,
        taxAmountCents: 0n
      },
      {
        id: "row-incomplete",
        contractBillId: "bill-1",
        rowKey: "incomplete",
        sortOrder: 3,
        unit: "m3",
        quantity: new Prisma.Decimal("2"),
        unitPrice: new Prisma.Decimal("100"),
        taxRate: new Prisma.Decimal("0"),
        taxInclusiveAmountCents: 20_000n,
        taxExclusiveAmountCents: 20_000n,
        taxAmountCents: 0n
      }
    ];
    const prisma = withEmptyDraftLifecycleModels({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue(version),
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          versionNo: 1,
          status: "effective",
          amountCents: 100_000n
        })
      },
      contractBill: {
        findMany: jest.fn().mockResolvedValue([{
          id: "bill-1",
          contractVersionId: "version-2",
          revision: 7,
          taxInclusiveAmountCents: 110_000n,
          taxExclusiveAmountCents: 110_000n,
          taxAmountCents: 0n
        }])
      },
      contractBillRow: { findMany: jest.fn().mockResolvedValue(rows) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) }
    }) as unknown as PrismaService;
    const remainderCancellationFacts = jest.fn().mockResolvedValue(new Map([
      ["row-occupied", {
        hasHistoricalOccupancy: true,
        canCancel: true,
        historicalQuantity: new Prisma.Decimal("3.5"),
        historicalAmountCents: 35_000n,
        disabledReason: null,
        expectedOccupancyToken: "occupancy-token-1"
      }],
      ["row-new", {
        hasHistoricalOccupancy: false,
        canCancel: false,
        historicalQuantity: null,
        historicalAmountCents: 0n,
        disabledReason: null,
        expectedOccupancyToken: null
      }],
      ["row-no-remainder", {
        hasHistoricalOccupancy: true,
        canCancel: false,
        historicalQuantity: new Prisma.Decimal("2"),
        historicalAmountCents: 20_000n,
        disabledReason: "新版清单数量已收敛到历史累计数量",
        expectedOccupancyToken: "occupancy-token-3"
      }],
      ["row-incomplete", {
        hasHistoricalOccupancy: true,
        canCancel: true,
        historicalQuantity: null,
        historicalAmountCents: 20_000n,
        disabledReason: null,
        expectedOccupancyToken: null
      }]
    ]));
    if (numericProtocolVersion === 2) {
      Object.assign((await prisma.contractVersion.findFirst())!, { numericProtocolVersion: 2, amountYuan: null });
      for (const bill of await prisma.contractBill.findMany()) Object.assign(bill, { numericProtocolVersion: 2 });
    }
    const service = new ContractWorkbenchService(
      prisma,
      audit as never,
      undefined,
      { remainderCancellationFacts } as never
    );

    const result = await service.getDraft("contract-1", "owner-1", numericProtocolVersion === 2 ? "2" : undefined);
    if (numericProtocolVersion === 2) {
      expect(result.availableActions).toContainEqual(expect.objectContaining({ key: "contract-bill.remainder-cancellation", enabled: false, disabledReason: expect.stringContaining("核对") }));
      expect(result.bills[0]?.rows[0]).toMatchObject({ availableActions: [expect.objectContaining({ enabled: false, disabledReason: expect.stringContaining("核对") })] });
      return;
    }

    expect(remainderCancellationFacts).toHaveBeenCalledTimes(1);
    expect(remainderCancellationFacts).toHaveBeenCalledWith(
      prisma,
      { id: "version-2", baseVersionId: "version-1" },
      rows
    );
    expect(result.availableActions).toEqual(expect.arrayContaining([{
      key: "contract-bill.remainder-cancellation",
      label: "取消未实施余量",
      kind: "danger",
      enabled: true,
      disabledReason: null,
      requiresComment: true,
      requiresPassword: false
    }]));
    expect(result.bills[0]?.rows[0]).toEqual(expect.objectContaining({
      availableActions: [{
        key: "contract-bill.remainder-cancellation",
        label: "取消未实施余量",
        kind: "danger",
        enabled: true,
        disabledReason: null,
        requiresComment: true,
        requiresPassword: false
      }],
      remainderCancellation: {
        expectedBillRevision: 7,
        expectedDraftRevision: 9,
        expectedOccupancyToken: "occupancy-token-1",
        historicalQuantity: "3.5",
        historicalAmountCents: "35000"
      }
    }));
    expect(result.bills[0]?.rows[1]).not.toHaveProperty("availableActions");
    expect(result.bills[0]?.rows[1]).not.toHaveProperty("remainderCancellation");
    expect(result.bills[0]?.rows[2]).toEqual(expect.objectContaining({
      availableActions: [expect.objectContaining({
        enabled: false,
        disabledReason: "新版清单数量已收敛到历史累计数量"
      })]
    }));
    expect(result.bills[0]?.rows[3]).toEqual(expect.objectContaining({
      availableActions: [expect.objectContaining({
        enabled: false,
        disabledReason: "历史结算占用事实不完整，请刷新后重试"
      })],
      remainderCancellation: expect.objectContaining({
        expectedOccupancyToken: null,
        historicalQuantity: null
      })
    }));
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it("keeps a visible remainder-cancellation action disabled for a non-owner viewer", async () => {
    const version = {
      id: "version-2",
      contractId: "contract-1",
      status: "draft",
      draftRevision: 4,
      firstSubmittedAt: new Date("2026-08-01T01:00:00.000Z"),
      changeType: "change",
      baseVersionId: "version-1",
      contractGovernanceVersion: 0,
      amountCents: 100_000n,
      amountLimitType: "capped",
      originalBaseAmountCents: 100_000n,
      cumulativeIncreaseCents: 0n,
      cumulativeDecreaseCents: 0n,
      templateSnapshot: TEMPLATE_SNAPSHOT,
      clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema,
      draftData: {}
    };
    const row = {
      id: "row-occupied",
      contractBillId: "bill-1",
      rowKey: "occupied",
      sortOrder: 0,
      unit: "m3",
      quantity: new Prisma.Decimal("10"),
      unitPrice: new Prisma.Decimal("100"),
      taxRate: new Prisma.Decimal("0"),
      taxInclusiveAmountCents: 100_000n,
      taxExclusiveAmountCents: 100_000n,
      taxAmountCents: 0n
    };
    const prisma = withEmptyDraftLifecycleModels({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue(version),
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          versionNo: 1,
          status: "effective",
          amountCents: 100_000n
        })
      },
      contractBill: {
        findMany: jest.fn().mockResolvedValue([{
          id: "bill-1",
          contractVersionId: "version-2",
          revision: 2,
          taxInclusiveAmountCents: 100_000n,
          taxExclusiveAmountCents: 100_000n,
          taxAmountCents: 0n
        }])
      },
      contractBillRow: { findMany: jest.fn().mockResolvedValue([row]) },
      contractDraftCheckpoint: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "contract-director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "contract-director", key: "contract_director" }])
      }
    }) as unknown as PrismaService;
    const remainderCancellationFacts = jest.fn().mockResolvedValue(new Map([
      ["row-occupied", {
        hasHistoricalOccupancy: true,
        canCancel: true,
        historicalQuantity: new Prisma.Decimal("3.5"),
        historicalAmountCents: 35_000n,
        disabledReason: null,
        expectedOccupancyToken: "occupancy-token-2"
      }]
    ]));
    const service = new ContractWorkbenchService(
      prisma,
      audit as never,
      undefined,
      { remainderCancellationFacts } as never
    );

    const result = await service.getDraft("contract-1", "director-1");

    const projectedRow = result.bills[0]?.rows[0] as Record<string, unknown> | undefined;
    expect(result.availableActions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        key: "contract-bill.remainder-cancellation",
        enabled: false,
        disabledReason: "只有当前合同经办人可以取消未实施余量"
      })
    ]));
    expect(projectedRow?.availableActions).toEqual([
      expect.objectContaining({
        key: "contract-bill.remainder-cancellation",
        enabled: false,
        disabledReason: "只有当前合同经办人可以取消未实施余量"
      })
    ]);
  });

  it("creates a manual checkpoint snapshot", async () => {
    const checkpoints = {
      findMany: jest.fn().mockResolvedValue([{ sequenceNo: 2 }, { sequenceNo: 1 }]),
      create: jest.fn().mockResolvedValue({ id: "ckpt-3", sequenceNo: 3 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 })
    };
    const tx = ownedVersionTx({
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          draftRevision: 4,
          amountCents: 0n,
          estimatedAmountCents: 1_500_000n,
          amountLimitType: "unlimited",
          pricingNature: "framework",
          amountSource: "bill_sum",
          amountAdjustmentReason: "暂定金额",
          layoutTemplateVersionId: "layout-1",
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: new Prisma.Decimal("13"),
          taxFactStatus: "draft",
          taxFactSource: "contract_document",
          taxFactRevision: 2,
          taxFactsFrozenAt: null,
          draftData: { project_name: "检查点项目" },
          templateSnapshot: TEMPLATE_SNAPSHOT,
          clauseSnapshot: [
            {
              key: "clause_1",
              title: "第一条",
              numberingMode: "automatic",
              content: { text: "检查点条款" }
            }
          ],
          businessTemplateVersionId: "template-version-1"
        })
      },
      contractDraftCheckpoint: checkpoints,
      contractBillRow: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractBillId: "bill-1",
            rowKey: "row-1",
            sortOrder: 1,
            itemCode: "A-1",
            itemName: "钢材",
            specification: "HRB400",
            unit: "吨",
            quantity: "10.500000",
            unitPrice: "5000.00",
            taxRate: "13",
            taxInclusiveAmountCents: 5_250_000n,
            taxExclusiveAmountCents: 4_646_018n,
            taxAmountCents: 603_982n,
            isProvisional: false,
            settlementBasis: null,
            customData: { batch: "A" }
          }
        ]),
        createMany: jest.fn(),
        deleteMany: jest.fn()
      }
    });
    const service = makeService(tx);

    await service.createCheckpoint("version-1", "owner-1", { name: "保存点" });

    const snapshot = checkpoints.create.mock.calls[0][0].data.snapshot;
    expect(snapshot).toEqual(
      expect.objectContaining({
        draftData: { project_name: "检查点项目" },
        clauseSnapshot: [
          expect.objectContaining({ key: "clause_1", content: { text: "检查点条款" } })
        ],
        pricingNature: "framework",
        amountSource: "bill_sum",
        amountCents: "0",
        estimatedAmountCents: "1500000",
        amountAdjustmentReason: "暂定金额",
        layoutTemplateVersionId: "layout-1",
        taxFacts: {
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: "13",
          status: "draft",
          source: "contract_document"
        },
        bills: [
          expect.objectContaining({
            billKey: "main_bill",
            taxInclusiveAmountCents: "1000000",
            rows: [
              expect.objectContaining({
                rowKey: "row-1",
                itemName: "钢材",
                quantity: "10.500000",
                taxInclusiveAmountCents: "5250000"
              })
            ]
          })
        ]
      })
    );
  });

  it("uses a serializable transaction and retries a checkpoint serialization conflict", async () => {
    const tx = ownedVersionTx({
      contractDraftCheckpoint: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: "ckpt-1", sequenceNo: 1 }),
        deleteMany: jest.fn()
      }
    });
    const transaction = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("serialization"), { code: "P2034" }))
      .mockImplementationOnce(
        (
          callback: (transactionClient: typeof tx) => unknown,
          options: { isolationLevel: string }
        ) => {
          expect(options.isolationLevel).toBe("Serializable");
          return callback(tx);
        }
      );
    const service = new ContractWorkbenchService(
      { $transaction: transaction } as unknown as PrismaService,
      audit as never
    );

    await service.createCheckpoint("version-1", "owner-1", {});

    expect(transaction).toHaveBeenCalledTimes(2);
    expect(transaction).toHaveBeenNthCalledWith(
      2,
      expect.any(Function),
      { isolationLevel: "Serializable" }
    );
  });

  it("keeps only five checkpoints by deleting the oldest", async () => {
    const existing = [5, 4, 3, 2, 1].map((sequenceNo) => ({ id: `c${sequenceNo}`, sequenceNo }));
    const checkpoints = {
      findMany: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockResolvedValue({ id: "c6", sequenceNo: 6 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 })
    };
    const tx = ownedVersionTx({
      contractDraftCheckpoint: checkpoints
    });
    const service = makeService(tx);

    await service.createCheckpoint("version-1", "owner-1", {});

    expect(checkpoints.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          contractVersionId: "version-1",
          sequenceNo: { in: [1] }
        })
      })
    );
  });

  it("restores a checkpoint as a new draft revision", async () => {
    const checkpoints = {
      findUnique: jest.fn().mockResolvedValue({
        id: "ckpt-1",
        contractVersionId: "version-1",
        snapshot: {
          draftData: {
            project_name: "回滚值",
            companyEntitySelection: {
              id: "entity-restored",
              versionId: "entity-version-restored",
              versionNo: 2,
              name: "恢复的我方公司",
              unifiedSocialCreditCode: "91350211M000100Y46",
              registeredAddress: null
            },
            myCompanyEntity: "恢复的我方公司"
          },
          clauseSnapshot: [
            {
              key: "clause_1",
              title: "第一条",
              numberingMode: "automatic",
              content: { text: "回滚条款" }
            }
          ],
          pricingNature: "unit_price",
          amountSource: "manual",
          amountCents: "1000000",
          amountAdjustmentReason: "回滚金额",
          layoutTemplateVersionId: "layout-restored",
          bills: [
            {
              billKey: "restored_bill",
              name: "恢复清单",
              amountRole: "included",
              pricingMode: "tax_inclusive",
              quantityScale: 3,
              unitPriceScale: 2,
              schemaSnapshot: { columns: [{ key: "item", type: "text" }] },
              sourceExcelFileId: "excel-1",
              revision: 3,
              taxInclusiveAmountCents: "1000000",
              taxExclusiveAmountCents: "884956",
              taxAmountCents: "115044",
              rows: [
                {
                  rowKey: "restored-row",
                  sortOrder: 1,
                  itemCode: "R-1",
                  itemName: "恢复项",
                  specification: null,
                  unit: "项",
                  quantity: "2.000000",
                  unitPrice: "5000.00",
                  taxRate: "13",
                  taxInclusiveAmountCents: "1000000",
                  taxExclusiveAmountCents: "884956",
                  taxAmountCents: "115044",
                  isProvisional: false,
                  settlementBasis: null,
                  customData: { restored: true }
                }
              ]
            }
          ]
        }
      }),
      update: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn()
    };
    const tx = ownedVersionTx({
      contractDraftCheckpoint: checkpoints,
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-restored",
          isActive: true,
          dataStatus: "complete",
          currentVersionNo: 2
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-version-restored",
          companyEntityId: "entity-restored",
          versionNo: 2,
          name: "恢复的我方公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: null
        })
      }
    });
    const service = makeService(tx);

    await service.restoreCheckpoint("version-1", "ckpt-1", "owner-1");

    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith({
      where: {
        id: "version-1",
        draftRevision: 4,
        status: { in: ["draft"] }
      },
      data: {
        draftData: expect.objectContaining({
          project_name: "回滚值",
          myCompanyEntity: "恢复的我方公司"
        }),
        clauseSnapshot: [
          expect.objectContaining({ key: "clause_1", content: { text: "回滚条款" } })
        ],
        pricingNature: "unit_price",
        amountSource: "manual",
        amountCents: 1_000_000n,
        amountAdjustmentReason: "回滚金额",
        layoutTemplateVersionId: "layout-restored",
        draftRevision: { increment: 1 },
        readinessSnapshot: Prisma.DbNull
      }
    });
    expect(tx.contract.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        companyEntityId: "entity-restored",
        companyEntityName: "恢复的我方公司"
      })
    }));
    expect(tx.contractBill.deleteMany).toHaveBeenCalledWith({
      where: { contractVersionId: "version-1" }
    });
    expect(tx.contractBill.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contractVersionId: "version-1",
        billKey: "restored_bill",
        revision: 3,
        taxInclusiveAmountCents: 1_000_000n
      })
    });
    expect(tx.contractBillRow.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          contractBillId: "bill-restored",
          rowKey: "restored-row",
          quantity: "2.000000",
          taxInclusiveAmountCents: 1_000_000n,
          customData: { restored: true }
        })
      ]
    });
    expect(tx.contractGeneratedDocument.updateMany).not.toHaveBeenCalled();
    expect(checkpoints.update).not.toHaveBeenCalled();
    expect(checkpoints.delete).not.toHaveBeenCalled();
    expect(checkpoints.deleteMany).not.toHaveBeenCalled();
  });

  it("clears stale parent company facts when restoring an old checkpoint without selection", async () => {
    const tx = ownedVersionTx({
      contractDraftCheckpoint: {
        findUnique: jest.fn().mockResolvedValue({
          id: "legacy-checkpoint",
          contractVersionId: "version-1",
          snapshot: {
            draftData: { contractName: "旧保存点" },
            clauseSnapshot: [],
            pricingNature: "fixed_total",
            amountSource: "manual",
            amountCents: "1000000",
            amountAdjustmentReason: null,
            layoutTemplateVersionId: null,
            bills: []
          }
        })
      }
    });
    const service = makeService(tx);

    await service.restoreCheckpoint("version-1", "legacy-checkpoint", "owner-1");

    expect(tx.contract.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: {
        ownerUserId: "owner-1",
        companyEntityId: null,
        companyEntityName: null
      }
    }));
  });

  it("fails checkpoint restore before revision, bill, row, or audit writes when lineage facts are frozen", async () => {
    const tx = ownedVersionTx({
      contractDraftCheckpoint: {
        findUnique: jest.fn().mockResolvedValue({
          id: "checkpoint-frozen",
          contractVersionId: "version-1",
          snapshot: {
            draftData: {},
            clauseSnapshot: [],
            pricingNature: "fixed_total",
            amountSource: "manual",
            amountCents: "1000000",
            amountAdjustmentReason: null,
            layoutTemplateVersionId: null,
            bills: []
          }
        })
      }
    });
    const lineage = {
      assertVersionRowsReplaceableByCheckpoint: jest.fn().mockRejectedValue(
        new Error("当前合同版本已有历史清单事实")
      )
    };
    const service = makeService(tx, lineage);

    await expect(service.restoreCheckpoint(
      "version-1",
      "checkpoint-frozen",
      "owner-1"
    )).rejects.toThrow("历史清单事实");

    expect(lineage.assertVersionRowsReplaceableByCheckpoint).toHaveBeenCalledTimes(1);
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.contractBillRow.deleteMany).not.toHaveBeenCalled();
    expect(tx.contractBill.deleteMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "主体版本已漂移",
      entity: { id: "entity-1", isActive: true, dataStatus: "complete", currentVersionNo: 4 },
      version: {
        id: "entity-version-4",
        companyEntityId: "entity-1",
        versionNo: 4,
        name: "新公司名称",
        unifiedSocialCreditCode: "91350211M000100Y46",
        registeredAddress: null
      },
      message: "保存点中的我方公司主体版本已变更"
    },
    {
      name: "主体已停用",
      entity: { id: "entity-1", isActive: false, dataStatus: "complete", currentVersionNo: 3 },
      version: null,
      message: "所选我方公司主体已停用"
    }
  ])("拒绝恢复旧保存点：$name", async ({ entity, version, message }) => {
    const tx = ownedVersionTx({
      contractDraftCheckpoint: {
        findUnique: jest.fn().mockResolvedValue({
          id: "checkpoint-1",
          contractVersionId: "version-1",
          snapshot: {
            draftData: {
              companyEntitySelection: {
                id: "entity-1",
                versionId: "entity-version-3",
                versionNo: 3,
                name: "旧公司名称",
                unifiedSocialCreditCode: "91350211M000100Y46",
                registeredAddress: null
              }
            },
            clauseSnapshot: [],
            pricingNature: "fixed_total",
            amountSource: "manual",
            amountCents: "1000000",
            amountAdjustmentReason: null,
            layoutTemplateVersionId: null,
            bills: []
          }
        })
      },
      companyEntity: { findUnique: jest.fn().mockResolvedValue(entity) },
      companyEntityVersion: { findUnique: jest.fn().mockResolvedValue(version) }
    });
    const service = makeService(tx);

    await expect(
      service.restoreCheckpoint("version-1", "checkpoint-1", "owner-1")
    ).rejects.toThrow(message);

    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.contract.updateMany).not.toHaveBeenCalled();
  });

  it("restores nullable historical bill facts without converting unknown values to zero", async () => {
    const tx = ownedVersionTx();
    const service = makeService(tx) as unknown as {
      replaceBillsFromSnapshot(
        transaction: typeof tx,
        contractVersionId: string,
        snapshots: unknown[]
      ): Promise<void>;
    };

    await service.replaceBillsFromSnapshot(tx, "version-1", [{
      billKey: "historical_bill",
      name: "历史清单",
      amountRole: "included",
      pricingMode: "tax_inclusive",
      quantityScale: 2,
      unitPriceScale: 2,
      schemaSnapshot: { columns: [] },
      sourceExcelFileId: null,
      revision: 1,
      taxInclusiveAmountCents: "0",
      taxExclusiveAmountCents: "0",
      taxAmountCents: "0",
      rows: [{
        rowKey: "historical-row",
        sortOrder: 1,
        itemCode: null,
        itemName: "待补录项目",
        specification: null,
        unit: "项",
        quantity: null,
        unitPrice: null,
        taxRate: null,
        taxInclusiveAmountCents: null,
        taxExclusiveAmountCents: null,
        taxAmountCents: null,
        isProvisional: false,
        settlementBasis: null,
        customData: {}
      }]
    }]);

    expect(tx.contractBillRow.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          quantity: null,
          unitPrice: null,
          taxRate: null,
          taxInclusiveAmountCents: null,
          taxExclusiveAmountCents: null,
          taxAmountCents: null,
          pricingFactStatus: "unconfirmed",
          precisionPolicy: "legacy"
        })
      ]
    });
  });

  it.each([
    [
      "void",
      (service: ContractWorkbenchService) =>
        service.voidDraft("contract-1", "owner-1", { reason: "作废" })
    ],
    [
      "restore",
      (service: ContractWorkbenchService) =>
        service.restoreDraft("contract-1", "owner-1")
    ],
    [
      "transfer",
      (service: ContractWorkbenchService) =>
        service.transferDraft("contract-1", "director-1", {
          toUserId: "owner-2"
        })
    ]
  ])(
    "fails closed before contract-level %s when the latest draft has hard formal evidence",
    async (_name, mutate) => {
      const tx = {
        $queryRaw: contractDraftBoundaryQuery(true),
        contractVersion: editableContractVersionModel(),
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            ownerUserId: "owner-1",
            voidedAt: null
          }),
          updateMany: jest.fn()
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { positionId: "pos-director", projectId: null }
          ])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "pos-director", key: "contract_director" }
          ])
        }
      };
      const service = makeService(tx);

      await expect(mutate(service)).rejects.toThrow(
        "合同已存在正式业务事实，不能继续编辑草稿"
      );

      expect(tx.contractVersion.findFirst).toHaveBeenCalledWith({
        where: {
          contractId: "contract-1",
          status: { in: ["draft"] }
        },
        orderBy: { versionNo: "desc" },
        select: { id: true }
      });
      const lockSql = tx.$queryRaw.mock.calls
        .slice(0, 2)
        .map(([query]) => (query as { strings?: readonly string[] }).strings?.join(" ") ?? "");
      expect(lockSql[0]).toContain("FOR UPDATE OF c");
      expect(lockSql[1]).toContain("FOR UPDATE OF cv");
      expect(tx.contract.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      "void",
      (service: ContractWorkbenchService) =>
        service.voidDraft("contract-1", "owner-1", { reason: "作废" })
    ],
    [
      "restore",
      (service: ContractWorkbenchService) =>
        service.restoreDraft("contract-1", "owner-1")
    ],
    [
      "transfer",
      (service: ContractWorkbenchService) =>
        service.transferDraft("contract-1", "director-1", {
          toUserId: "owner-2"
        })
    ]
  ])(
    "routes contract-level %s for a historical takeover draft to its dedicated workbench",
    async (_name, mutate) => {
      const tx = {
        $queryRaw: contractDraftBoundaryQuery(false, "historical_takeover"),
        contractVersion: editableContractVersionModel("historical_takeover"),
        contract: {
          findUnique: jest.fn(),
          updateMany: jest.fn()
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { positionId: "pos-director", projectId: null }
          ])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "pos-director", key: "contract_director" }
          ])
        }
      };
      const service = makeService(tx);

      await expect(mutate(service)).rejects.toThrow(
        "历史接管草稿必须在历史接管工作台办理"
      );

      const lockSql = tx.$queryRaw.mock.calls
        .slice(0, 2)
        .map(([query]) => (query as { strings?: readonly string[] }).strings?.join(" ") ?? "");
      expect(lockSql[0]).toContain("FOR UPDATE OF c");
      expect(lockSql[1]).toContain("FOR UPDATE OF cv");
      expect(tx.contract.findUnique).not.toHaveBeenCalled();
      expect(tx.contract.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it("voids and restores a draft without physical deletion", async () => {
    const tx = {
      $queryRaw: contractDraftBoundaryQuery(),
      contract: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ id: "contract-1", ownerUserId: "owner-1", voidedAt: null })
          .mockResolvedValueOnce({ id: "contract-1", ownerUserId: "owner-1", voidedAt: new Date() })
          .mockResolvedValueOnce({ id: "contract-1", ownerUserId: "owner-1", voidedAt: new Date() })
          .mockResolvedValueOnce({ id: "contract-1", ownerUserId: "owner-1", voidedAt: null }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractVersion: editableContractVersionModel(),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    };
    const service = makeService(tx);

    await service.voidDraft("contract-1", "owner-1", { reason: "重复" });
    await service.restoreDraft("contract-1", "owner-1");

    expect(tx.contractVersion.findFirst).toHaveBeenCalledTimes(2);
    expect(tx.contractVersion.findFirst).toHaveBeenCalledWith({
      where: {
        contractId: "contract-1",
        status: { in: ["draft"] }
      },
      orderBy: { versionNo: "desc" },
      select: { id: true }
    });
    expect(tx.contract.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({ voidedReason: "重复" })
      })
    );
    expect(tx.contract.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: { voidedAt: null, voidedReason: null }
      })
    );
  });

  it("rejects void, restore, and transfer CAS conflicts without auditing", async () => {
    const ownerContract = {
      findUnique: jest.fn().mockResolvedValue({
        id: "contract-1",
        ownerUserId: "owner-1",
        voidedAt: null
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 })
    };
    await expect(
      makeService({
        $queryRaw: contractDraftBoundaryQuery(),
        contract: ownerContract,
        contractVersion: editableContractVersionModel()
      }).voidDraft("contract-1", "owner-1", { reason: "作废" })
    ).rejects.toThrow("合同草稿状态已变化，请刷新后重试");

    await expect(
      makeService({
        $queryRaw: contractDraftBoundaryQuery(),
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            ownerUserId: "owner-1",
            voidedAt: new Date()
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 0 })
        },
        contractVersion: editableContractVersionModel()
      }).restoreDraft("contract-1", "owner-1")
    ).rejects.toThrow("合同草稿状态已变化，请刷新后重试");

    await expect(
      makeService({
        $queryRaw: contractDraftBoundaryQuery(),
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            ownerUserId: "owner-1",
            voidedAt: null
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 0 })
        },
        contractVersion: editableContractVersionModel(),
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "pos-director" }]),
          findFirst: jest.fn().mockResolvedValue({ userId: "owner-2" })
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ key: "contract_director" }])
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "owner-2", isActive: true })
        },
        projectMember: {
          findFirst: jest.fn().mockResolvedValue(null)
        }
      }).transferDraft("contract-1", "director-1", { toUserId: "owner-2" })
    ).rejects.toThrow("合同草稿状态已变化，请刷新后重试");

    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each(["in_approval", "effective"])(
    "rejects void when the contract only has a %s version",
    async (status) => {
      const tx = {
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            ownerUserId: "owner-1",
            voidedAt: null
          }),
          update: jest.fn()
        },
        contractVersion: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([{ status }])
        }
      };
      const service = makeService(tx);

      await expect(
        service.voidDraft("contract-1", "owner-1", { reason: "作废" })
      ).rejects.toThrow("合同没有可编辑的草稿版本，请刷新后重试");
      expect(tx.contract.update).not.toHaveBeenCalled();
    }
  );

  it("rejects restore when the contract has no editable version", async () => {
    const tx = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: new Date()
        }),
        update: jest.fn()
      },
      contractVersion: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const service = makeService(tx);

    await expect(service.restoreDraft("contract-1", "owner-1")).rejects.toThrow(
      "合同没有可编辑的草稿版本，请刷新后重试"
    );
    expect(tx.contract.update).not.toHaveBeenCalled();
  });

  it("rejects transfer when the contract has no editable version", async () => {
    const tx = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1"
        }),
        update: jest.fn()
      },
      contractVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ key: "contract_director" }])
      }
    };
    const service = makeService(tx);

    await expect(
      service.transferDraft("contract-1", "director-1", { toUserId: "owner-2" })
    ).rejects.toThrow("合同没有可编辑的草稿版本，请刷新后重试");
    expect(tx.contract.update).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", null],
    ["inactive", { id: "owner-2", isActive: false }]
  ])("rejects transfer to a %s user", async (_label, targetUser) => {
    const tx = {
      $queryRaw: contractDraftBoundaryQuery(),
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null
        }),
        updateMany: jest.fn()
      },
      contractVersion: editableContractVersionModel(),
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ key: "contract_director" }])
      },
      user: { findUnique: jest.fn().mockResolvedValue(targetUser) }
    };
    const service = makeService(tx);

    await expect(
      service.transferDraft("contract-1", "director-1", { toUserId: "owner-2" })
    ).rejects.toThrow("请选择有效的转交接收人");
    expect(tx.contract.updateMany).not.toHaveBeenCalled();
  });

  it("rejects transfer to a user outside the contract project", async () => {
    const tx = {
      $queryRaw: contractDraftBoundaryQuery(),
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        }),
        updateMany: jest.fn()
      },
      contractVersion: editableContractVersionModel(),
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-director" }]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ key: "contract_director" }])
      },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "owner-2", isActive: true }) },
      projectMember: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const service = makeService(tx);

    await expect(
      service.transferDraft("contract-1", "director-1", { toUserId: "owner-2" })
    ).rejects.toThrow("转交接收人不在合同所属项目中");
    expect(tx.contract.updateMany).not.toHaveBeenCalled();
  });

  it("rejects malformed runtime bodies with BadRequestException", async () => {
    const service = makeService(ownedVersionTx());

    await expect(service.saveDraft("version-1", "owner-1", null)).rejects.toMatchObject({
      name: "BadRequestException"
    });
    await expect(
      service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: {},
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000"
      })
    ).rejects.toThrow("合同税务事实格式不正确");
    await expect(
      service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: {},
        clauses: [{ key: "clause_1" }],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: 1n,
        taxFacts: VALID_TAX_FACTS
      })
    ).rejects.toMatchObject({ name: "BadRequestException" });
    await expect(service.voidDraft("contract-1", "owner-1", null)).rejects.toMatchObject({
      name: "BadRequestException"
    });
    await expect(
      service.transferDraft("contract-1", "owner-1", { toUserId: 7 })
    ).rejects.toMatchObject({ name: "BadRequestException" });
  });

  it("previews a contract-type change without mutating the draft", async () => {
    const tx = ownedVersionTx({
      contractBusinessTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-version-2",
          status: "published",
          fieldSchema: [
            { key: "project_name", label: "项目名称", type: "text" },
            { key: "new_field", label: "新字段", type: "number", defaultValue: 0 }
          ],
          billSchema: [
            {
              key: "settlement_bill",
              name: "结算清单",
              amountRole: "included",
              pricingMode: "tax_inclusive",
              quantityScale: 2,
              unitPriceScale: 2,
              columns: []
            }
          ],
          clauseSchema: [],
          attachmentSchema: [],
          validationSchema: []
        })
      },
      contractBusinessTemplate: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: "template-2", contractTypeKey: "service" })
      }
    });
    const service = makeService(tx);

    const preview = await service.previewTypeChange("version-1", "owner-1", {
      targetBusinessTemplateVersionId: "template-version-2",
      expectedRevision: 4
    });

    expect(preview.retainedFields).toContain("project_name");
    expect(preview.removedFields).toContain("amount_note");
    expect(preview.addedFields).toContain("new_field");
    expect(preview.removedBills).toContain("main_bill");
    expect(preview.addedBills).toContain("settlement_bill");
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("keeps compatible data and audits all data removed by a type change", async () => {
    const currentTemplate = {
      fieldSchema: [
        { key: "project_name", label: "项目名称", type: "text" },
        { key: "changed_type", label: "类型变化", type: "long_text" },
        { key: "removed_field", label: "移除字段", type: "text" }
      ],
      billSchema: [
        {
          key: "compatible_bill",
          name: "兼容清单",
          amountRole: "included",
          pricingMode: "tax_inclusive",
          quantityScale: 2,
          unitPriceScale: 2,
          columns: [{ key: "item", label: "项目", type: "text" }]
        },
        {
          key: "changed_bill",
          name: "变化清单",
          amountRole: "included",
          pricingMode: "tax_inclusive",
          quantityScale: 2,
          unitPriceScale: 2,
          columns: [{ key: "old", label: "旧列", type: "text" }]
        },
        {
          key: "removed_bill",
          name: "移除清单",
          amountRole: "reference",
          pricingMode: "tax_inclusive",
          quantityScale: 2,
          unitPriceScale: 2,
          columns: []
        }
      ],
      clauseSchema: [
        {
          key: "kept_clause",
          title: "保留条款",
          numberingMode: "automatic",
          content: { text: "模板旧默认" }
        },
        {
          key: "changed_clause",
          title: "变化条款",
          numberingMode: "fixed",
          content: { text: "旧定义" }
        },
        {
          key: "removed_clause",
          title: "移除条款",
          numberingMode: "automatic",
          content: { text: "将移除" }
        }
      ],
      attachmentSchema: [],
      validationSchema: []
    };
    const currentClauses = [
      {
        key: "kept_clause",
        title: "保留条款",
        numberingMode: "automatic",
        content: { text: "用户编辑内容" }
      },
      {
        key: "changed_clause",
        title: "变化条款",
        numberingMode: "fixed",
        content: { text: "不兼容旧内容" }
      },
      {
        key: "removed_clause",
        title: "移除条款",
        numberingMode: "automatic",
        content: { text: "被移除内容" }
      }
    ];
    const targetTemplate = {
      id: "template-version-2",
      templateId: "template-2",
      status: "published",
      fieldSchema: [
        { key: "project_name", label: "项目名称", type: "text" },
        { key: "changed_type", label: "类型变化", type: "number", defaultValue: 7 },
        { key: "new_field", label: "新增字段", type: "text", defaultValue: "默认值" }
      ],
      billSchema: [
        {
          key: "compatible_bill",
          name: "兼容清单新名称",
          amountRole: "included",
          pricingMode: "tax_inclusive",
          quantityScale: 2,
          unitPriceScale: 2,
          columns: [{ key: "item", label: "项目", type: "text" }]
        },
        {
          key: "changed_bill",
          name: "变化清单新定义",
          amountRole: "included",
          pricingMode: "tax_inclusive",
          quantityScale: 2,
          unitPriceScale: 2,
          columns: [{ key: "new", label: "新列", type: "text" }]
        },
        {
          key: "added_bill",
          name: "新增清单",
          amountRole: "provisional",
          pricingMode: "tax_inclusive",
          quantityScale: 2,
          unitPriceScale: 2,
          columns: []
        }
      ],
      clauseSchema: [
        {
          key: "kept_clause",
          title: "保留条款新标题",
          numberingMode: "automatic",
          content: { text: "目标默认不应覆盖用户内容" }
        },
        {
          key: "changed_clause",
          title: "变化条款",
          numberingMode: "automatic",
          content: { text: "不兼容后使用目标默认" }
        },
        {
          key: "added_clause",
          title: "新增条款",
          numberingMode: "automatic",
          content: { text: "新增默认" }
        }
      ],
      attachmentSchema: [],
      validationSchema: []
    };
    const bills = [
      {
        id: "bill-compatible",
        contractVersionId: "version-1",
        billKey: "compatible_bill",
        name: "兼容清单",
        amountRole: "included",
        pricingMode: "tax_inclusive",
        quantityScale: 2,
        unitPriceScale: 2,
        schemaSnapshot: { columns: [{ key: "item", label: "项目", type: "text" }] },
        sourceExcelFileId: null,
        revision: 2,
        taxInclusiveAmountCents: 300n,
        taxExclusiveAmountCents: 265n,
        taxAmountCents: 35n
      },
      {
        id: "bill-changed",
        contractVersionId: "version-1",
        billKey: "changed_bill",
        name: "变化清单",
        amountRole: "included",
        pricingMode: "tax_inclusive",
        quantityScale: 2,
        unitPriceScale: 2,
        schemaSnapshot: { columns: [{ key: "old", label: "旧列", type: "text" }] },
        sourceExcelFileId: "old.xlsx",
        revision: 4,
        taxInclusiveAmountCents: 200n,
        taxExclusiveAmountCents: 177n,
        taxAmountCents: 23n
      },
      {
        id: "bill-removed",
        contractVersionId: "version-1",
        billKey: "removed_bill",
        name: "移除清单",
        amountRole: "reference",
        pricingMode: "tax_inclusive",
        quantityScale: 2,
        unitPriceScale: 2,
        schemaSnapshot: { columns: [] },
        sourceExcelFileId: null,
        revision: 1,
        taxInclusiveAmountCents: 100n,
        taxExclusiveAmountCents: 88n,
        taxAmountCents: 12n
      }
    ];
    const tx = ownedVersionTx({
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          draftRevision: 4,
          amountCents: 0n,
          pricingNature: "fixed_total",
          amountSource: "bill_sum",
          amountAdjustmentReason: null,
          layoutTemplateVersionId: null,
          draftData: {
            project_name: "保留",
            changed_type: "旧文本",
            removed_field: "被删除",
            companyEntitySelection: {
              id: "entity-1",
              versionId: "entity-version-1",
              versionNo: 1,
              name: "我方公司",
              unifiedSocialCreditCode: "91350211M000100Y46",
              registeredAddress: null
            },
            myCompanyEntity: "我方公司"
          },
          templateSnapshot: currentTemplate,
          clauseSnapshot: currentClauses,
          businessTemplateVersionId: "template-version-1"
        }),
        update: jest.fn().mockResolvedValue({ id: "version-1" }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractBusinessTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(targetTemplate)
      },
      contractBusinessTemplate: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: "template-2", contractTypeKey: "service" })
      },
      contractBill: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce(bills)
          .mockResolvedValueOnce([
            bills[0],
            {
              id: "bill-changed-new",
              billKey: "changed_bill",
              name: "变化清单新定义",
              amountRole: "included",
              pricingMode: "tax_inclusive",
              quantityScale: 2,
              unitPriceScale: 2,
              schemaSnapshot: { columns: [{ key: "new", label: "新列", type: "text" }] },
              sourceExcelFileId: null,
              taxInclusiveAmountCents: 0n,
              taxExclusiveAmountCents: 0n,
              taxAmountCents: 0n
            },
            {
              id: "bill-added",
              billKey: "added_bill",
              name: "新增清单",
              amountRole: "provisional",
              pricingMode: "tax_inclusive",
              quantityScale: 2,
              unitPriceScale: 2,
              schemaSnapshot: { columns: [] },
              sourceExcelFileId: null,
              taxInclusiveAmountCents: 0n,
              taxExclusiveAmountCents: 0n,
              taxAmountCents: 0n
            }
          ]),
        deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractBillRow: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "row-changed",
            contractBillId: "bill-changed",
            rowKey: "changed-row",
            sortOrder: 1,
            itemCode: null,
            itemName: "变化项",
            specification: null,
            unit: "项",
            quantity: "1.000000",
            unitPrice: "2.000000",
            taxRate: "13",
            taxInclusiveAmountCents: 200n,
            taxExclusiveAmountCents: 177n,
            taxAmountCents: 23n,
            isProvisional: false,
            settlementBasis: null,
            customData: { old: true }
          },
          {
            id: "row-removed",
            contractBillId: "bill-removed",
            rowKey: "removed-row",
            sortOrder: 1,
            itemCode: null,
            itemName: "移除项",
            specification: null,
            unit: "项",
            quantity: "1.000000",
            unitPrice: "1.000000",
            taxRate: "13",
            taxInclusiveAmountCents: 100n,
            taxExclusiveAmountCents: 88n,
            taxAmountCents: 12n,
            isProvisional: false,
            settlementBasis: null,
            customData: {}
          }
        ]),
        deleteMany: jest.fn().mockResolvedValue({ count: 2 })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null,
          contractTypeKey: "material_purchase"
        }),
        update: jest.fn().mockResolvedValue({ id: "contract-1" }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    });
    const service = makeService(tx);

    await service.applyTypeChange("version-1", "owner-1", {
      targetBusinessTemplateVersionId: "template-version-2",
      expectedRevision: 4,
      confirmed: true
    });

    const updateManyCall = tx.contractVersion.updateMany.mock.calls[0][0];
    expect(updateManyCall.data.draftData).toEqual({
      project_name: "保留",
      changed_type: 7,
      new_field: "默认值",
      companyEntitySelection: {
        id: "entity-1",
        versionId: "entity-version-1",
        versionNo: 1,
        name: "我方公司",
        unifiedSocialCreditCode: "91350211M000100Y46",
        registeredAddress: null
      },
      myCompanyEntity: "我方公司"
    });
    expect(updateManyCall.data.clauseSnapshot).toEqual([
      expect.objectContaining({
        key: "kept_clause",
        title: "保留条款新标题",
        content: { text: "用户编辑内容" }
      }),
      expect.objectContaining({
        key: "changed_clause",
        content: { text: "不兼容后使用目标默认" }
      }),
      expect.objectContaining({
        key: "added_clause",
        content: { text: "新增默认" }
      })
    ]);
    expect(tx.contractBillRow.deleteMany).toHaveBeenCalledWith({
      where: { contractBillId: { in: ["bill-changed", "bill-removed"] } }
    });
    expect(tx.contractBill.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["bill-changed", "bill-removed"] } }
    });
    expect(tx.contractBill.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { contractVersionId: "version-1", billKey: "compatible_bill" }
      })
    );
    expect(tx.contractBill.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({ billKey: "changed_bill" }),
          expect.objectContaining({ billKey: "added_bill" })
        ])
      })
    );
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "version-1" },
      data: { amountCents: 300n }
    });
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "version-1" },
      data: expect.objectContaining({
        documentContentRevision: { increment: 1 },
        documentContentFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u)
      })
    });
    expect(tx.contractGeneratedDocument.updateMany).toHaveBeenCalledWith({
      where: {
        contractVersionId: "version-1",
        status: { in: ["queued", "processing", "succeeded", "success"] }
      },
      data: { status: "stale" }
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: expect.objectContaining({
          removedSnapshot: {
            fields: {
              changed_type: "旧文本",
              removed_field: "被删除"
            },
            clauses: [
              expect.objectContaining({
                key: "changed_clause",
                content: { text: "不兼容旧内容" }
              }),
              expect.objectContaining({
                key: "removed_clause",
                content: { text: "被移除内容" }
              })
            ],
            bills: [
              expect.objectContaining({
                id: "bill-changed",
                billKey: "changed_bill",
                rows: [
                  expect.objectContaining({
                    rowKey: "changed-row",
                    itemName: "变化项",
                    taxInclusiveAmountCents: "200"
                  })
                ]
              }),
              expect.objectContaining({
                id: "bill-removed",
                billKey: "removed_bill",
                rows: [
                  expect.objectContaining({
                    rowKey: "removed-row",
                    itemName: "移除项",
                    taxInclusiveAmountCents: "100"
                  })
                ]
              })
            ]
          }
        })
      })
    );
    expect(
      tx.contractBill.deleteMany.mock.calls[0][0].where.id.in
    ).not.toContain("bill-compatible");
  });

  it("throws a draft revision conflict when expectedRevision is stale", async () => {
    const tx = ownedVersionTx({
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          draftRevision: 4,
          amountCents: 0n,
          pricingNature: "fixed_total",
          amountSource: "manual",
          layoutTemplateVersionId: null,
          draftData: {},
          templateSnapshot: TEMPLATE_SNAPSHOT,
          clauseSnapshot: TEMPLATE_SNAPSHOT.clauseSchema,
          businessTemplateVersionId: "template-version-1"
        }),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      }
    });
    const service = makeService(tx);

    await expect(
      service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: { project_name: "本地修改" },
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000",
        taxFacts: VALID_TAX_FACTS
      })
    ).rejects.toThrow("合同草稿已变化，请刷新后重试");
    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "version-1",
          draftRevision: 4,
          status: { in: ["draft"] }
        }
      })
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects checkpoint restore when status changes before the version CAS", async () => {
    const tx = ownedVersionTx({
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          draftRevision: 4,
          amountCents: 0n,
          pricingNature: "fixed_total",
          amountSource: "manual",
          draftData: {},
          templateSnapshot: TEMPLATE_SNAPSHOT,
          clauseSnapshot: [],
          businessTemplateVersionId: "template-version-1"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractDraftCheckpoint: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ckpt-1",
          contractVersionId: "version-1",
          snapshot: {
            draftData: {},
            clauseSnapshot: [],
            pricingNature: "fixed_total",
            amountSource: "manual",
            amountCents: "0",
            amountAdjustmentReason: null,
            layoutTemplateVersionId: null,
            bills: []
          }
        })
      }
    });
    const service = makeService(tx);

    await expect(
      service.restoreCheckpoint("version-1", "ckpt-1", "owner-1")
    ).rejects.toThrow("合同草稿已变化，请刷新后重试");
    expect(tx.contractBill.deleteMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects save when owner or voided state changes before the parent CAS", async () => {
    const tx = ownedVersionTx({
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      }
    });
    const service = makeService(tx);

    await expect(
      service.saveDraft("version-1", "owner-1", {
        expectedRevision: 4,
        draftData: { project_name: "本地修改" },
        clauses: [],
        pricingNature: "fixed_total",
        amountSource: "manual",
        manualAmountCents: "1000000",
        taxFacts: VALID_TAX_FACTS
      })
    ).rejects.toThrow("合同草稿已变化，请刷新后重试");
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects type change when status changes before the version CAS", async () => {
    const tx = ownedVersionTx({
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "draft",
          draftRevision: 4,
          amountCents: 0n,
          pricingNature: "fixed_total",
          amountSource: "manual",
          draftData: {},
          templateSnapshot: TEMPLATE_SNAPSHOT,
          clauseSnapshot: [],
          businessTemplateVersionId: "template-version-1"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractBusinessTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-version-2",
          templateId: "template-2",
          status: "published",
          fieldSchema: [],
          billSchema: [],
          clauseSchema: [],
          attachmentSchema: [],
          validationSchema: []
        })
      },
      contractBill: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
        updateMany: jest.fn()
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "owner-1",
          voidedAt: null,
          contractTypeKey: "material_purchase"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn()
      }
    });
    const service = makeService(tx);

    await expect(
      service.applyTypeChange("version-1", "owner-1", {
        targetBusinessTemplateVersionId: "template-version-2",
        expectedRevision: 4,
        confirmed: true
      })
    ).rejects.toThrow("合同草稿已变化，请刷新后重试");
    expect(audit.record).not.toHaveBeenCalled();
  });
});
