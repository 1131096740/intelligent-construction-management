import { recordIndependentApproval } from "../approval/independent-approval-evidence";
import { attachApprovalEvidenceFixture } from "../approval/approval-evidence-test-fixture";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ContractTaxFactsService } from "./contract-tax-facts.service";

const version = {
  id: "version-1",
  contractId: "contract-1",
  status: "effective",
  amountSource: "manual",
  pricingNature: "fixed_total",
  amountLimitType: "capped",
  invoiceType: null,
  taxMode: "single_rate",
  defaultTaxRatePercent: null,
  taxFactStatus: "unconfirmed",
  taxFactSource: null,
  taxFactExplanation: null,
  taxFactEvidenceFileId: null,
  taxFactRevision: 0
};

const rows = [
  {
    id: "row-1",
    contractBillId: "bill-1",
    rowKey: "ROW-1",
    itemName: "钢筋",
    specification: "HRB400",
    unit: "吨",
    sortOrder: 1,
    quantity: new Prisma.Decimal("2"),
    unitPrice: new Prisma.Decimal("10"),
    taxRate: null,
    taxRateSource: "version_default",
    pricingFactStatus: "unconfirmed",
    precisionPolicy: "legacy",
    taxInclusiveAmountCents: null,
    taxExclusiveAmountCents: null,
    taxAmountCents: null
  },
  {
    id: "row-2",
    contractBillId: "bill-1",
    rowKey: "ROW-2",
    itemName: "混凝土",
    specification: "C30",
    unit: "立方米",
    sortOrder: 2,
    quantity: new Prisma.Decimal("1"),
    unitPrice: new Prisma.Decimal("5"),
    taxRate: new Prisma.Decimal("9"),
    taxRateSource: "row_override",
    pricingFactStatus: "confirmed",
    precisionPolicy: "legacy",
    taxInclusiveAmountCents: 500n,
    taxExclusiveAmountCents: 459n,
    taxAmountCents: 41n
  }
];

function revision(
  patch: Partial<Record<string, unknown>> = {}
) {
  return {
    id: "revision-1",
    projectId: "project-1",
    contractId: "contract-1",
    contractVersionId: "version-1",
    revisionNo: 1,
    kind: "supplement",
    status: "draft",
    invoiceType: "vat_special",
    taxMode: "single_rate",
    defaultTaxRatePercent: new Prisma.Decimal("13"),
    source: "business_finance_confirmation",
    confirmationExplanation: "合同部与财务部已核对原合同",
    evidenceFileId: null,
    rowFacts: [],
    beforeSnapshot: {},
    createdByUserId: "contract-staff-1",
    submittedByUserId: null,
    submittedAt: null,
    financeReviewedByUserId: null,
    financeReviewedAt: null,
    financeReviewComment: null,
    confirmedByUserId: null,
    confirmedAt: null,
    contractReviewComment: null,
    createdAt: new Date("2026-07-17T00:00:00.000Z"),
    updatedAt: new Date("2026-07-17T00:00:00.000Z"),
    ...patch
  };
}

function createPrisma(overrides: Record<string, unknown> = {}) {
  const tx = {
    $queryRaw: jest.fn().mockImplementation((sql: { strings?: readonly string[] }) => {
      const text = sql?.strings?.join("?") ?? "";
      if (text.includes("registered_payment_voucher_catalog")) {
        return Promise.resolve([{ state: "absent" }]);
      }
      return Promise.resolve([]);
    }),
    contractTakeover: {
      findUnique: jest.fn().mockResolvedValue({
        id: "takeover-1",
        projectId: "project-1",
        contractId: "contract-1",
        contractVersionId: "version-1"
      })
    },
    contract: {
      findUnique: jest.fn().mockResolvedValue({
        id: "contract-1",
        projectId: "project-1"
      })
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue(version),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    contractBill: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "bill-1",
          contractVersionId: "version-1",
          name: "材料清单",
          amountRole: "included",
          taxInclusiveAmountCents: 2500n
        }
      ]),
      update: jest.fn()
    },
    contractBillRow: {
      findMany: jest.fn().mockResolvedValue(rows),
      update: jest.fn()
    },
    contractTaxFactRevision: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    settlement: { findFirst: jest.fn().mockResolvedValue(null) },
    signedContractSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
    paymentRequest: { findFirst: jest.fn().mockResolvedValue(null) },
    fileObject: { findUnique: jest.fn().mockResolvedValue(null) },
    auditLog: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    ...overrides
  };
    attachApprovalEvidenceFixture(tx);
  return {
    tx,
    prisma: {
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx))
    }
  };
}

describe("ContractTaxFactsService", () => {
  it("lists current contract bill row identifiers for the first tax fact supplement", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractTaxFactRevision.findMany.mockResolvedValue([]);
    const service = new ContractTaxFactsService(prisma as never);

    await expect(service.list("project-1", "takeover-1")).resolves.toEqual({
      contractId: "contract-1",
      current: expect.objectContaining({
        invoiceType: null,
        status: "unconfirmed"
      }),
      rows: [
        expect.objectContaining({
          contractBillRowId: "row-1",
          billName: "材料清单",
          itemName: "钢筋",
          specification: "HRB400",
          unit: "吨",
          taxInclusiveUnitPrice: "10",
          taxRatePercent: null,
          pricingFactStatus: "unconfirmed"
        }),
        expect.objectContaining({
          contractBillRowId: "row-2",
          itemName: "混凝土",
          taxInclusiveUnitPrice: "5",
          taxRatePercent: "9",
          taxRateSource: "row_override"
        })
      ],
      revisions: []
    });
  });

  it("returns server-owned lifecycle actions and abandoned facts for tax revisions", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractTaxFactRevision.findMany.mockResolvedValue([
      revision(),
      revision({
        id: "revision-2",
        revisionNo: 2,
        status: "abandoned",
        abandonedAt: new Date("2026-07-20T01:00:00.000Z"),
        abandonedByUserId: "contract-staff-1",
        abandonReason: "不再修订"
      })
    ]);
    const service = new ContractTaxFactsService(prisma as never);

    const result = await service.list("project-1", "takeover-1", "contract-staff-1");
    expect(result.revisions[0]).toEqual(expect.objectContaining({
      lifecycleKind: "pristine_draft",
      availableActions: [expect.objectContaining({ key: "delete_pristine_draft", enabled: true })]
    }));
    expect(result.revisions[1]).toEqual(expect.objectContaining({
      lifecycleKind: "formal_record",
      abandonedByUserId: "contract-staff-1",
      abandonReason: "不再修订",
      availableActions: []
    }));
  });

  it("saves a candidate revision without changing current contract or bill facts", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractTaxFactRevision.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    tx.contractTaxFactRevision.create.mockResolvedValue(revision());
    const service = new ContractTaxFactsService(prisma as never);

    const created = await service.create(
      "project-1",
      "takeover-1",
      {
        kind: "supplement",
        invoiceType: "vat_special",
        taxMode: "single_rate",
        defaultTaxRatePercent: "13",
        source: "business_finance_confirmation",
        confirmationExplanation: "合同部与财务部已核对原合同",
        rowFacts: [
          {
            contractBillRowId: "row-1",
            taxInclusiveUnitPrice: "10.00"
          }
        ]
      },
      "contract-staff-1"
    );

    expect(created.lifecycleBlockers).toEqual([]);
    expect(created.availableActions).toEqual([expect.objectContaining({ key: "delete_pristine_draft", enabled: true })]);
    expect(tx.contractTaxFactRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: "project-1",
        contractVersionId: "version-1",
        status: "draft",
        rowFacts: [
          {
            contractBillRowId: "row-1",
            taxInclusiveUnitPrice: "10.00",
            taxRatePercentOverride: null
          }
        ]
      })
    });
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.contractBillRow.update).not.toHaveBeenCalled();
  });

  it.each([[4, 10], [12, 13], [null, 10]])("keeps tax revision numbers above deleted audit history when latest live number is %s", async (liveNo, expected) => {
    const { prisma, tx } = createPrisma();
    tx.contractTaxFactRevision.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(liveNo === null ? null : { revisionNo: liveNo });
    tx.auditLog.findMany.mockResolvedValue([{ metadata: { revisionNo: 9 } }, { metadata: { revisionNo: 2 } }]);
    tx.contractTaxFactRevision.create.mockImplementation(({ data }) => Promise.resolve(revision(data)));
    const result = await new ContractTaxFactsService(prisma as never).create("project-1", "takeover-1", { kind: "supplement" }, "contract-staff-1");
    expect(result.revisionNo).toBe(expected);
    expect(tx.auditLog.findMany).toHaveBeenCalledWith({
      where: { action: "contract.tax_fact_revision.draft.delete", businessType: "contract_tax_fact_revision", metadata: { path: ["contractVersionId"], equals: "version-1" } },
      select: { metadata: true }
    });
  });

  it.each([0, "9", 2_147_483_647])("refuses invalid or exhausted deleted revision numbers: %s", async deletedNo => {
    const { prisma, tx } = createPrisma();
    tx.contractTaxFactRevision.findFirst.mockResolvedValue(null);
    tx.auditLog.findMany.mockResolvedValue([{ metadata: { revisionNo: deletedNo } }]);
    await expect(new ContractTaxFactsService(prisma as never).create("project-1", "takeover-1", { kind: "supplement" }, "contract-staff-1")).rejects.toThrow(/税务修订.*编号/);
    expect(tx.contractTaxFactRevision.create).not.toHaveBeenCalled();
  });

  it("waits for the parent locks before checking active revisions or allocating a number", async () => {
    const { prisma, tx } = createPrisma();
    let unlock!: () => void;
    const lock = new Promise<void>(resolve => { unlock = resolve; });
    tx.$queryRaw.mockImplementation(() => lock.then(() => []));
    tx.contractTaxFactRevision.findFirst.mockResolvedValue(null);
    tx.contractTaxFactRevision.create.mockResolvedValue(revision());
    const creating = new ContractTaxFactsService(prisma as never).create("project-1", "takeover-1", { kind: "supplement" }, "contract-staff-1");
    await new Promise(resolve => setImmediate(resolve));
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.contractTaxFactRevision.findFirst).not.toHaveBeenCalled();
    expect(tx.contractTaxFactRevision.create).not.toHaveBeenCalled();
    unlock();
    await creating;
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect((tx.$queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0].sql).toContain('FROM "ContractTakeover"');
    expect((tx.$queryRaw.mock.calls[1] as unknown as [Prisma.Sql])[0].sql).toContain('FOR UPDATE OF version');
    expect(tx.contractTaxFactRevision.create).toHaveBeenCalledTimes(1);
  });

  it("returns a Chinese business error for an invalid tax fact rate", async () => {
    const { prisma, tx } = createPrisma();
    const service = new ContractTaxFactsService(prisma as never);

    await expect(
      service.create(
        "project-1",
        "takeover-1",
        {
          kind: "supplement",
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: "101",
          source: "business_finance_confirmation",
          confirmationExplanation: "合同部与财务部已核对原合同"
        },
        "contract-staff-1"
      )
    ).rejects.toThrow("默认税率必须是 0 到 100 之间且最多 6 位小数的数字");
    expect(tx.contractTaxFactRevision.create).not.toHaveBeenCalled();
  });

  it("keeps the draft intact when evidence and confirmation explanation are both absent", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractTaxFactRevision.findUnique.mockResolvedValue(
      revision({ confirmationExplanation: null })
    );
    const service = new ContractTaxFactsService(prisma as never);

    await expect(
      service.submitFinanceReview(
        "project-1",
        "takeover-1",
        "revision-1",
        "contract-staff-1"
      )
    ).rejects.toThrow("未上传依据附件时，必须填写税务事实确认说明");
    expect(tx.contractTaxFactRevision.update).not.toHaveBeenCalled();
    expect(tx.contractTaxFactRevision.updateMany).not.toHaveBeenCalled();
  });

  it("moves an approved finance review to contract confirmation without applying facts", async () => {
    const { prisma, tx } = createPrisma();
    const pending = revision({ status: "pending_finance_review" });
    tx.contractTaxFactRevision.findUnique.mockResolvedValue(pending);
    const service = new ContractTaxFactsService(prisma as never);

    const reviewed = await service.financeReview(
      "project-1",
      "takeover-1",
      "revision-1",
      { decision: "approve" },
      "finance-director-1"
    );

    expect(reviewed.lifecycleBlockers).toEqual(["当前账号不是该税务修订创建人"]);
    expect(reviewed.availableActions).toEqual([expect.objectContaining({ enabled: false })]);
    expect(tx.contractTaxFactRevision.updateMany).toHaveBeenCalledWith({
      where: {
        id: "revision-1",
        status: "pending_finance_review",
        updatedAt: pending.updatedAt
      },
      data: expect.objectContaining({
        status: "pending_contract_confirmation",
        financeReviewedByUserId: "finance-director-1",
        financeReviewedAt: expect.any(Date)
      })
    });
    expect(tx.contractBillRow.update).not.toHaveBeenCalled();
  });

  it("locks and applies the default tax rate to inherited rows while preserving row overrides", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractTaxFactRevision.findUnique.mockResolvedValue(
      revision({
        status: "pending_contract_confirmation",
        taxMode: "multiple_rate"
      })
    );
    tx.contractVersion.update.mockResolvedValue({
      ...version,
      invoiceType: "vat_special",
      defaultTaxRatePercent: new Prisma.Decimal("13"),
      taxFactStatus: "confirmed",
      taxFactRevision: 1
    });
    tx.contractTaxFactRevision.update.mockResolvedValue(
      revision({ status: "confirmed" })
    );
    tx.contractBillRow.findMany
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce([
        {
          ...rows[0],
          taxRate: new Prisma.Decimal("13"),
          pricingFactStatus: "confirmed",
          taxInclusiveAmountCents: 2000n,
          taxExclusiveAmountCents: 1770n,
          taxAmountCents: 230n
        },
        rows[1]
      ]);
    const service = new ContractTaxFactsService(prisma as never);

    await recordIndependentApproval(tx as never, {
      businessType: "contract_tax_fact_revision", businessId: "revision-1", applicantUserId: "contract-staff-1",
      actorUserId: "finance-director-1", roleKey: "finance_director", nodeName: "财务主管", signedAt: new Date("2026-10-20T01:00:00Z"),
      nodes: [{ name: "财务主管", mode: "any", roleKeys: ["finance_director"] }, { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] }],
      form: { title: "历史税务事实审批单", code: "税务修订 1", projectId: "project-1", companyName: "", summary: [] }
    });
    tx.$queryRaw.mockClear();
    await service.contractConfirmation(
      "project-1",
      "takeover-1",
      "revision-1",
      { decision: "approve" },
      "contract-director-1"
    );

    const lockQueries = tx.$queryRaw.mock.calls
      .map(([sql]) => sql.strings.join("?"))
      .filter((sql) => !/FROM "(User|HandwrittenSignatureVersion|FileObject)"/.test(sql));
    expect(lockQueries).toHaveLength(3);
    expect(lockQueries[0]).toContain('FROM "ContractVersion"');
    expect(lockQueries[1]).toContain('FROM "ContractTaxFactRevision"');
    expect(lockQueries[2]).toContain('FROM "ContractBillRow"');
    expect(tx.contractBillRow.update).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: "row-1" },
        data: expect.objectContaining({
          taxRate: "13",
          taxRateSource: "version_default",
          taxInclusiveAmountCents: 2000n
        })
      })
    );
    expect(tx.contractBillRow.update).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { id: "row-2" },
        data: expect.objectContaining({
          taxRate: "9",
          taxRateSource: "row_override",
          taxInclusiveAmountCents: 500n
        })
      })
    );
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "version-1" },
      data: expect.objectContaining({
        invoiceType: "vat_special",
        taxFactStatus: "confirmed",
        taxFactRevision: 1
      })
    });
  });

  it("requires a reason before creating a correction of confirmed facts", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractVersion.findUnique.mockResolvedValue({
      ...version,
      taxFactStatus: "confirmed"
    });
    const service = new ContractTaxFactsService(prisma as never);

    await expect(
      service.create(
        "project-1",
        "takeover-1",
        {
          kind: "correction",
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: "13",
          source: "business_finance_confirmation",
          confirmationExplanation: "复核原始资料"
        },
        "contract-staff-1"
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.contractTaxFactRevision.create).not.toHaveBeenCalled();
  });

  it("rejects a takeover that does not belong to the route project", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractTakeover.findUnique.mockResolvedValue({
      id: "takeover-1",
      projectId: "project-other",
      contractId: "contract-1",
      contractVersionId: "version-1"
    });
    const service = new ContractTaxFactsService(prisma as never);

    await expect(service.list("project-1", "takeover-1")).rejects.toThrow(
      "未找到当前项目的历史合同接管记录"
    );
  });

  it("deletes a never-submitted tax revision draft without changing current contract facts", async () => {
    const current = revision();
    const { prisma, tx } = createPrisma({
      $queryRaw: jest.fn().mockResolvedValueOnce([current]).mockResolvedValueOnce([{ deleted: true }]),
      contractTaxFactRevision: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    });
    const audit = { record: jest.fn() };
    const service = new ContractTaxFactsService(prisma as never, audit as never);

    const result = await service.abandon(
      "project-1",
      "takeover-1",
      "revision-1",
      {
        expectedUpdatedAt: current.updatedAt.toISOString(),
        action: "delete_pristine_draft"
      },
      "contract-staff-1"
    );

    expect(result).toMatchObject({ status: "deleted", deleted: true });
    expect((tx.contractTaxFactRevision as unknown as { updateMany: jest.Mock }).updateMany).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.contractBill.update).not.toHaveBeenCalled();
    expect(tx.contractBillRow.update).not.toHaveBeenCalled();
  });

  it("requires an abandonment reason after finance review submission", async () => {
    const current = revision({
      status: "pending_finance_review",
      submittedAt: new Date("2026-07-17T01:00:00.000Z")
    });
    const { prisma, tx } = createPrisma({
      $queryRaw: jest.fn().mockResolvedValue([current]),
      contractTaxFactRevision: {
        findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(),
        create: jest.fn(), update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    });
    const service = new ContractTaxFactsService(prisma as never);

    await expect(service.abandon(
      "project-1", "takeover-1", "revision-1",
      {
        expectedUpdatedAt: current.updatedAt.toISOString(),
        action: "delete_pristine_draft"
      },
      "contract-staff-1"
    )).rejects.toThrow("只能放弃修订");
    await expect(service.abandon(
      "project-1", "takeover-1", "revision-1",
      {
        expectedUpdatedAt: current.updatedAt.toISOString(),
        action: "abandon_application",
        reason: " "
      },
      "contract-staff-1"
    )).rejects.toThrow("必须填写原因");
    expect((tx.contractTaxFactRevision as unknown as { updateMany: jest.Mock }).updateMany)
      .not.toHaveBeenCalled();
  });

  it("blocks modifying unitPrice or filling missing unitPrice on effective contracts", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractBillRow.findMany.mockResolvedValue([
      rows[0],
      { ...rows[1], unitPrice: null }
    ]);
    const service = new ContractTaxFactsService(prisma as never);

    await expect(
      service.create(
        "project-1",
        "takeover-1",
        {
          kind: "supplement",
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: "13",
          source: "contract_document",
          confirmationExplanation: "尝试改价",
          rowFacts: [
            { contractBillRowId: "row-1", taxInclusiveUnitPrice: "99.00" }
          ]
        },
        "contract-staff-1"
      )
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.create(
        "project-1",
        "takeover-1",
        {
          kind: "supplement",
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: "13",
          source: "contract_document",
          confirmationExplanation: "尝试补填单价",
          rowFacts: [
            { contractBillRowId: "row-2", taxInclusiveUnitPrice: "20.00" }
          ]
        },
        "contract-staff-1"
      )
    ).rejects.toThrow(/不可补填或修改清单单价/);
    expect(tx.contractTaxFactRevision.create).not.toHaveBeenCalled();
  });

  it("blocks price modification when downstream settlements exist even if version is draft, and prevents bill_sum total mutation on effective confirmation", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractVersion.findUnique.mockResolvedValue({
      ...version,
      status: "draft",
      amountSource: "bill_sum"
    });
    tx.settlement.findFirst.mockResolvedValue({ id: "settlement-1" });
    const service = new ContractTaxFactsService(prisma as never);

    await expect(
      service.create(
        "project-1",
        "takeover-1",
        {
          kind: "supplement",
          rowFacts: [
            { contractBillRowId: "row-1", taxInclusiveUnitPrice: "12.00" }
          ]
        },
        "contract-staff-1"
      )
    ).rejects.toThrow(/下游结算或付款业务/);

    // Effective bill_sum confirmation only updates tax split and passes updateContractVersionAmount: false
    const confirmedEffective = {
      ...version,
      status: "effective",
      amountSource: "bill_sum",
      amountCents: 2500n
    };
    tx.settlement.findFirst.mockResolvedValue(null);
    tx.contractVersion.findUnique.mockResolvedValue(confirmedEffective);
    tx.contractVersion.update.mockResolvedValue({
      ...confirmedEffective,
      invoiceType: "vat_special",
      taxFactStatus: "confirmed",
      taxFactRevision: 1
    });
    tx.contractTaxFactRevision.findUnique.mockResolvedValue(
      revision({ status: "pending_contract_confirmation", rowFacts: [] })
    );
    tx.contractBillRow.findMany.mockResolvedValue([rows[0], rows[1]]);
    await recordIndependentApproval(tx as never, {
      businessType: "contract_tax_fact_revision",
      businessId: "revision-1",
      applicantUserId: "contract-staff-1",
      actorUserId: "finance-director-1",
      roleKey: "finance_director",
      nodeName: "财务主管",
      signedAt: new Date("2026-10-20T01:00:00Z"),
      nodes: [
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
        { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] }
      ],
      form: {
        title: "历史税务事实审批单",
        code: "税务修订 1",
        projectId: "project-1",
        companyName: "",
        summary: []
      }
    });

    await service.contractConfirmation(
      "project-1",
      "takeover-1",
      "revision-1",
      { decision: "approve" },
      "contract-director-1"
    );

    expect(tx.contractVersion.update).toHaveBeenCalledTimes(1);
    expect(tx.contractVersion.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amountCents: expect.anything() })
      })
    );
  });

  it("enforces row locks and CAS conflict detection on update and submitFinanceReview", async () => {
    const { prisma, tx } = createPrisma();
    const draft = revision({ status: "draft" });
    tx.contractTaxFactRevision.findUnique.mockResolvedValue(draft);
    tx.contractTaxFactRevision.updateMany.mockResolvedValue({ count: 0 });
    const service = new ContractTaxFactsService(prisma as never);

    await expect(
      service.update(
        "project-1",
        "takeover-1",
        "revision-1",
        {
          kind: "supplement",
          confirmationExplanation: "更新说明"
        },
        "contract-staff-1"
      )
    ).rejects.toThrow(ConflictException);

    const lockSqls = tx.$queryRaw.mock.calls.map(([sql]) =>
      sql.strings.join("?")
    );
    expect(lockSqls.some((s) => s.includes('FROM "ContractVersion"'))).toBe(true);
    expect(lockSqls.some((s) => s.includes('FROM "ContractTaxFactRevision"'))).toBe(true);

    tx.$queryRaw.mockClear();
    await expect(
      service.submitFinanceReview(
        "project-1",
        "takeover-1",
        "revision-1",
        "contract-staff-1"
      )
    ).rejects.toThrow(ConflictException);
    const submitLockSqls = tx.$queryRaw.mock.calls.map(([sql]) =>
      sql.strings.join("?")
    );
    expect(submitLockSqls.some((s) => s.includes('FROM "ContractVersion"'))).toBe(true);
    expect(submitLockSqls.some((s) => s.includes('FROM "ContractTaxFactRevision"'))).toBe(true);
  });

  it("enforces SoD across creator/submitter, finance reviewer, and contract director", async () => {
    const { prisma, tx } = createPrisma();
    tx.contractTaxFactRevision.findUnique.mockResolvedValue(
      revision({
        status: "pending_finance_review",
        createdByUserId: "contract-staff-1",
        submittedByUserId: "contract-staff-1"
      })
    );
    const service = new ContractTaxFactsService(prisma as never);

    await expect(
      service.financeReview(
        "project-1",
        "takeover-1",
        "revision-1",
        { decision: "approve" },
        "contract-staff-1"
      )
    ).rejects.toThrow(ForbiddenException);

    tx.contractTaxFactRevision.findUnique.mockResolvedValue(
      revision({
        status: "pending_contract_confirmation",
        createdByUserId: "contract-staff-1",
        submittedByUserId: "contract-staff-1",
        financeReviewedByUserId: "finance-director-1"
      })
    );

    await expect(
      service.contractConfirmation(
        "project-1",
        "takeover-1",
        "revision-1",
        { decision: "approve" },
        "contract-staff-1"
      )
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.contractConfirmation(
        "project-1",
        "takeover-1",
        "revision-1",
        { decision: "approve" },
        "finance-director-1"
      )
    ).rejects.toThrow(ForbiddenException);
  });

  it("validates evidenceFileId ownership/exclusivity on save/submit and detects SHA-256 tampering on confirmation", async () => {
    const shaA = "a".repeat(64);
    const shaB = "b".repeat(64);
    const { prisma, tx } = createPrisma();
    const service = new ContractTaxFactsService(prisma as never);

    // 1. Inactive file rejected on create
    tx.fileObject.findUnique.mockResolvedValue({
      id: "file-1",
      uploadedByUserId: "contract-staff-1",
      storageStatus: "deleted",
      purgeReceiptId: null,
      contentSha256: shaA
    });
    await expect(
      service.create(
        "project-1",
        "takeover-1",
        {
          kind: "supplement",
          invoiceType: "vat_special",
          defaultTaxRatePercent: "13",
          source: "contract_document",
          evidenceFileId: "file-1"
        },
        "contract-staff-1"
      )
    ).rejects.toThrow(BadRequestException);

    // 2. Unbound file belonging to another uploader rejected
    tx.fileObject.findUnique.mockResolvedValue({
      id: "file-1",
      uploadedByUserId: "other-user",
      storageStatus: "active",
      purgeReceiptId: null,
      contentSha256: shaA
    });
    await expect(
      service.create(
        "project-1",
        "takeover-1",
        {
          kind: "supplement",
          invoiceType: "vat_special",
          defaultTaxRatePercent: "13",
          source: "contract_document",
          evidenceFileId: "file-1"
        },
        "contract-staff-1"
      )
    ).rejects.toThrow(ForbiddenException);

    // 3. Cross-project / cross-contract bound file rejected
    tx.fileObject.findUnique.mockResolvedValue({
      id: "file-1",
      uploadedByUserId: "contract-staff-1",
      storageStatus: "active",
      purgeReceiptId: null,
      contentSha256: shaA
    });
    tx.contractVersion.findFirst.mockResolvedValueOnce({ id: "other-version" });
    await expect(
      service.create(
        "project-1",
        "takeover-1",
        {
          kind: "supplement",
          invoiceType: "vat_special",
          defaultTaxRatePercent: "13",
          source: "contract_document",
          evidenceFileId: "file-1"
        },
        "contract-staff-1"
      )
    ).rejects.toThrow(ConflictException);

    // 4. Valid file freezes evidenceFileSha256 at submit, rejects if SHA-256 changes before confirmation
    tx.contractTaxFactRevision.create.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) => ({
        ...revision(),
        ...data,
        id: "revision-1"
      })
    );
    const created = await service.create(
      "project-1",
      "takeover-1",
      {
        kind: "supplement",
        invoiceType: "vat_special",
        defaultTaxRatePercent: "13",
        source: "contract_document",
        evidenceFileId: "file-1"
      },
      "contract-staff-1"
    );
    expect(
      (created.beforeSnapshot as Record<string, unknown>)["evidenceFileSha256"]
    ).toBe(shaA);

    tx.contractTaxFactRevision.findUnique.mockResolvedValue(
      revision({
        status: "pending_contract_confirmation",
        evidenceFileId: "file-1",
        confirmationExplanation: null,
        beforeSnapshot: { evidenceFileSha256: shaA, rows: [] },
        financeReviewedByUserId: "finance-director-1"
      })
    );
    tx.fileObject.findUnique.mockResolvedValue({
      id: "file-1",
      uploadedByUserId: "contract-staff-1",
      storageStatus: "active",
      purgeReceiptId: null,
      contentSha256: shaB
    });

    await expect(
      service.contractConfirmation(
        "project-1",
        "takeover-1",
        "revision-1",
        { decision: "approve" },
        "contract-director-1"
      )
    ).rejects.toThrow(/内容哈希已发生变化/);
  });

  it("passes bill pricingMode (tax_exclusive) and numericProtocolVersion during contractConfirmation recalculation", async () => {
    const { prisma, tx } = createPrisma();
    const draftVersion = {
      ...version,
      status: "draft",
      amountSource: "bill_sum",
      pricingNature: "fixed_total",
      amountLimitType: "capped",
      invoiceType: "vat_special",
      taxMode: "single_rate",
      defaultTaxRatePercent: null
    };
    tx.contractVersion.findUnique.mockResolvedValue(draftVersion);
    tx.contractVersion.update.mockResolvedValue(draftVersion);
    tx.contractBill.findMany.mockResolvedValue([
      {
        id: "bill-excl",
        contractVersionId: "version-1",
        billKey: "main",
        name: "不含税清单",
        amountRole: "included",
        pricingMode: "tax_exclusive",
        numericProtocolVersion: 2,
        taxInclusiveAmountCents: 0n,
        taxExclusiveAmountCents: 0n,
        taxAmountCents: 0n
      }
    ]);
    tx.contractBillRow.findMany.mockResolvedValue([
      {
        id: "row-1",
        contractBillId: "bill-excl",
        rowKey: "r1",
        sortOrder: 1,
        itemName: "钢材",
        quantity: new Prisma.Decimal("10"),
        unitPrice: new Prisma.Decimal("100"),
        taxRate: null,
        taxRateSource: "version_default",
        pricingFactStatus: "unconfirmed",
        precisionPolicy: "two_decimal",
        taxInclusiveAmountCents: null,
        taxExclusiveAmountCents: null,
        taxAmountCents: null,
        taxExclusiveUnitPrice: null
      }
    ]);
    tx.contractTaxFactRevision.findUnique.mockResolvedValue(
      revision({
        status: "pending_contract_confirmation",
        invoiceType: "vat_special",
        taxMode: "single_rate",
        defaultTaxRatePercent: new Prisma.Decimal("13"),
        evidenceFileId: null,
        confirmationExplanation: "核对不含税合同税率",
        financeReviewedByUserId: "finance-director-1"
      })
    );
    await recordIndependentApproval(tx as never, {
      businessType: "contract_tax_fact_revision",
      businessId: "revision-1",
      applicantUserId: "contract-staff-1",
      actorUserId: "finance-director-1",
      roleKey: "finance_director",
      nodeName: "财务主管",
      signedAt: new Date("2026-10-20T01:00:00Z"),
      nodes: [
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
        { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] }
      ],
      form: { title: "历史税务事实审批单", code: "税务修订 1", projectId: "project-1", companyName: "", summary: [] }
    });
    const taxService = new ContractTaxFactsService(prisma as never);
    await taxService.contractConfirmation(
      "project-1",
      "takeover-1",
      "revision-1",
      { decision: "approve" },
      "contract-director-1"
    );

    // 10 * 100 = 1000 excl (100_000 cents), 13% tax = 130 (13_000 cents), incl = 1130 (113_000 cents)
    expect(tx.contractBillRow.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "row-1" },
        data: expect.objectContaining({
          taxExclusiveAmountCents: 100_000n,
          taxAmountCents: 13_000n,
          taxInclusiveAmountCents: 113_000n
        })
      })
    );
    expect(tx.contractBill.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "bill-excl" },
        data: expect.objectContaining({ numericProtocolVersion: 2 })
      })
    );
  });

  it("self-heals leaked formal approval evidence when abandoning a rejected tax fact revision", async () => {
    const current = revision({
      status: "rejected",
      submittedAt: new Date("2026-07-17T01:00:00.000Z"),
      updatedAt: new Date("2026-07-18T00:00:00.000Z")
    });
    const { prisma, tx } = createPrisma({
      $queryRaw: jest.fn().mockResolvedValue([current])
    });
    await recordIndependentApproval(tx as never, {
      businessType: "contract_tax_fact_revision",
      businessId: "revision-1",
      applicantUserId: "contract-staff-1",
      actorUserId: "finance-director-1",
      roleKey: "finance_director",
      nodeName: "财务主管",
      signedAt: new Date("2026-07-17T02:00:00.000Z"),
      nodes: [
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
        { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] }
      ],
      form: { title: "历史税务事实审批单", code: "税务修订 1", projectId: "project-1", companyName: "", summary: [] }
    });
    const service = new ContractTaxFactsService(prisma as never);
    const result = await service.abandon(
      "project-1",
      "takeover-1",
      "revision-1",
      {
        expectedUpdatedAt: current.updatedAt.toISOString(),
        action: "abandon_application",
        reason: "退回后不再修订"
      },
      "contract-staff-1"
    );

    expect(result).toMatchObject({ status: "abandoned", action: "abandon_application" });
    const evidenceInstance = await (tx as unknown as {
      approvalInstance: { findFirst: (args: unknown) => Promise<{ status: string } | null> };
    }).approvalInstance.findFirst({
      where: {
        businessType: "contract_tax_fact_revision",
        businessId: "revision-1",
        flowType: "formal_approval_evidence"
      }
    });
    expect(evidenceInstance?.status).toBe("terminated");
  });

  it("P1-9: resets ContractVersion.taxFactStatus to unconfirmed when abandoning pending_finance_review or pending_contract_confirmation initial revisions, but preserves confirmed status for correction revisions", async () => {
    for (const status of ["pending_finance_review", "pending_contract_confirmation"] as const) {
      const current = revision({
        kind: "supplement",
        status,
        submittedAt: new Date("2026-07-17T01:00:00.000Z"),
        updatedAt: new Date("2026-07-18T00:00:00.000Z")
      });
      const { prisma, tx } = createPrisma({
        $queryRaw: jest.fn().mockResolvedValue([current])
      });
      const service = new ContractTaxFactsService(prisma as never);
      const result = await service.abandon(
        "project-1",
        "takeover-1",
        "revision-1",
        {
          expectedUpdatedAt: current.updatedAt.toISOString(),
          action: "abandon_application",
          reason: "取消本次首次税务补录"
        },
        "contract-staff-1"
      );

      expect(result).toMatchObject({ status: "abandoned", action: "abandon_application" });
      expect(tx.contractVersion.updateMany).toHaveBeenCalledWith({
        where: {
          id: "version-1",
          taxFactRevision: 0
        },
        data: { taxFactStatus: "unconfirmed" }
      });
    }

    // Correction revision must NOT reset already-confirmed ContractVersion.taxFactStatus
    const correctionRev = revision({
      kind: "correction",
      status: "pending_finance_review",
      submittedAt: new Date("2026-07-17T01:00:00.000Z"),
      updatedAt: new Date("2026-07-18T00:00:00.000Z")
    });
    const corrCtx = createPrisma({
      $queryRaw: jest.fn().mockResolvedValue([correctionRev])
    });
    const corrService = new ContractTaxFactsService(corrCtx.prisma as never);
    await corrService.abandon(
      "project-1",
      "takeover-1",
      "revision-1",
      {
        expectedUpdatedAt: correctionRev.updatedAt.toISOString(),
        action: "abandon_application",
        reason: "取消本次更正修订"
      },
      "contract-staff-1"
    );
    expect(corrCtx.tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });
});
