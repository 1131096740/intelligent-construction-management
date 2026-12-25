import { BadRequestException } from "@nestjs/common";
import { Decimal } from "@prisma/client/runtime/library";
import { SettlementWorkbenchService } from "./settlement-workbench.service";

const ACTIVE_STATUSES = [
  "in_approval",
  "approval_pending",
  "pending_generation",
  "approved_pending_archive",
  "archive_pending",
  "pending_archive_confirm",
  "effective",
  "partially_paid",
  "paid"
];

function buildPrisma() {
  const prisma = {
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({
        id: "version-1",
        contractId: "contract-1",
        status: "effective",
        amountCents: 9_007_199_254_740_993n,
        invoiceType: "vat_special",
        defaultTaxRatePercent: new Decimal("13"),
        taxFactStatus: "frozen"
      })
    },
    contract: {
      findUnique: jest.fn().mockResolvedValue({
        id: "contract-1",
        projectId: "project-1",
        contractTypeKey: "material_purchase"
      })
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([
        { userId: "material-1", positionKey: "material_staff" },
        { userId: "inactive-material", positionKey: "material_staff" }
      ])
    },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: "material-1", name: "物资员甲" }
      ])
    },
    contractBill: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "bill-b",
          billKey: "materials",
          name: "材料清单",
          amountRole: "reference",
          pricingMode: "tax_exclusive"
        },
        {
          id: "bill-a",
          billKey: "labor",
          name: "人工清单",
          amountRole: "included",
          pricingMode: "tax_inclusive"
        }
      ])
    },
    contractBillRow: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "row-b",
          contractBillId: "bill-b",
          rowKey: "row-2",
          sortOrder: 2,
          itemCode: "CL-002",
          itemName: "钢筋",
          specification: "HRB400",
          unit: "吨",
          quantity: new Decimal("999999999999999999.123456"),
          unitPrice: new Decimal("3200.125"),
          taxRate: new Decimal("13"),
          taxInclusiveAmountCents: 9_007_199_254_740_995n,
          pricingFactStatus: "confirmed",
          isProvisional: true,
          settlementBasis: "按现场验收量"
        },
        {
          id: "row-a",
          contractBillId: "bill-a",
          rowKey: "row-1",
          sortOrder: 1,
          itemCode: null,
          itemName: "人工费",
          specification: null,
          unit: "工日",
          quantity: new Decimal("12.5"),
          unitPrice: new Decimal("280"),
          taxRate: new Decimal("3"),
          taxInclusiveAmountCents: 350_000n,
          pricingFactStatus: "confirmed",
          isProvisional: false,
          settlementBasis: null
        }
      ])
    },
    settlement: {
      findMany: jest.fn().mockResolvedValue([
        { id: "settlement-1" },
        { id: "settlement-2" }
      ]),
      create: jest.fn()
    },
    settlementLine: {
      findMany: jest.fn().mockResolvedValue([
        {
          contractBillRowId: "row-b",
          quantity: new Decimal("2.25"),
          amountCents: 9_007_199_254_740_000n
        },
        {
          contractBillRowId: "row-b",
          quantity: null,
          amountCents: 1_500n
        },
        {
          contractBillRowId: "row-a",
          quantity: new Decimal("1.5"),
          amountCents: 10_000n
        },
        {
          contractBillRowId: "row-a",
          quantity: new Decimal("2.25"),
          amountCents: 20_000n
        }
      ]),
      create: jest.fn(),
      createMany: jest.fn()
    },
    auditLog: { create: jest.fn() }
  };
  Object.assign(prisma, { $queryRaw: jest.fn(async () => (await prisma.projectMember.findMany()).map((row: { userId: string; positionKey: string }) => ({ projectId: "project-1", userId: row.userId, roleKey: row.positionKey, userIsActive: true }))) });
  return prisma;
}

describe("SettlementWorkbenchService", () => {
  it("returns only active project field-review candidates for the contract route", async () => {
    const prisma = buildPrisma();
    const service = new SettlementWorkbenchService(prisma as never);

    await expect(service.participantOptions("version-1", "contract-staff-1"))
      .resolves.toEqual({
        route: "material_mechanical",
        options: [{
          userId: "material-1",
          name: "物资员甲",
          roleKey: "material_staff",
          roleLabel: "物资员"
        }]
      });

  });

  it("omits an ambiguous labor reviewer who holds both selectable project roles", async () => {
    const prisma = buildPrisma();
    prisma.contract.findUnique.mockResolvedValue({
      id: "contract-1",
      projectId: "project-1",
      contractTypeKey: "labor_subcontract"
    });
    prisma.projectMember.findMany.mockResolvedValue([
      { userId: "ambiguous-1", positionKey: "engineering_foreman" },
      { userId: "ambiguous-1", positionKey: "engineering_tech" },
      { userId: "foreman-1", positionKey: "engineering_foreman" }
    ]);
    prisma.user.findMany.mockResolvedValue([
      { id: "ambiguous-1", name: "多岗位人员" },
      { id: "foreman-1", name: "工长甲" }
    ]);
    const service = new SettlementWorkbenchService(prisma as never);

    await expect(service.participantOptions("version-1", "contract-staff-1"))
      .resolves.toEqual({
        route: "labor_professional",
        options: [{
          userId: "foreman-1",
          name: "工长甲",
          roleKey: "engineering_foreman",
          roleLabel: "施工员"
        }]
      });
  });
  it.each(["generic_contract", null, "unknown"])(
    "fails before reading bills for a non-settleable contract type: %p",
    async (contractTypeKey) => {
      const prisma = buildPrisma();
      prisma.contract.findUnique.mockResolvedValue({
        id: "contract-1",
        projectId: "project-1",
        contractTypeKey
      });
      const service = new SettlementWorkbenchService(prisma as never);

      await expect(service.sourceLines("version-1")).rejects.toThrow(
        contractTypeKey === "generic_contract" ? "直接付款合同按合同约定申请付款" : "合同类型未明确或不支持结算"
      );
      expect(prisma.contractBillRow.findMany).not.toHaveBeenCalled();
      expect(prisma.settlement.findMany).not.toHaveBeenCalled();
    }
  );

  it("returns one effective version source snapshot with stable rows and exact decimal/money text", async () => {
    const prisma = buildPrisma();
    const service = new SettlementWorkbenchService(prisma as never);

    const result = await service.sourceLines("version-1");

    expect(result).toEqual({
      contractVersionId: "version-1",
      contractId: "contract-1",
      projectId: "project-1",
      contractAmountCents: "9007199254740993",
      capacityPolicy: {
        kind: "capped",
        overageExplanationRequired: false
      },
      calculationVersion: 2,
      sourceSnapshotToken: expect.stringMatching(/^[a-f0-9]{64}$/u),
      summary: {
        rowCount: 2,
        exceptionCount: 1,
        contractAmountCents: "9007199255090995",
        settledAmountCents: "9007199254771500",
        remainingAmountCents: "319495"
      },
      rows: [
        expect.objectContaining({
          id: "row-a",
          billId: "bill-a",
          billKey: "labor",
          billName: "人工清单",
          quantity: "12.5",
          unitPrice: "280",
          contractAmountCents: "350000",
          settledQuantity: "3.75",
          previousSettledQuantity: "3.75",
          remainingQuantity: "8.75",
          taxRatePercent: "3",
          taxExclusiveUnitPrice: "271.84",
          pricingFactStatus: "confirmed",
          calculationAvailable: true,
          submissionBlocker: null,
          amountRole: "included",
          pricingMode: "tax_inclusive",
          calculationMode: "normal_auto",
          settledAmountCents: "30000",
          remainingAmountCents: "320000",
          provisional: false,
          settlementBasis: null,
          exception: null
        }),
        expect.objectContaining({
          id: "row-b",
          billId: "bill-b",
          quantity: "999999999999999999.123456",
          unitPrice: "3200.125",
          contractAmountCents: "9007199254740995",
          settledQuantity: null,
          previousSettledQuantity: null,
          remainingQuantity: null,
          taxRatePercent: "13",
          taxExclusiveUnitPrice: "3200.125",
          pricingFactStatus: "confirmed",
          calculationAvailable: true,
          submissionBlocker: null,
          amountRole: "reference",
          pricingMode: "tax_exclusive",
          calculationMode: "manual_amount",
          settledAmountCents: "9007199254741500",
          remainingAmountCents: "-505",
          provisional: true,
          settlementBasis: "按现场验收量",
          exception: {
            code: "unknown_previous_quantity",
            message: "存在未记录数量的历史结算明细，请先完成历史数据核对"
          },
          exceptions: [
            {
              code: "unknown_previous_quantity",
              message: "存在未记录数量的历史结算明细，请先完成历史数据核对"
            },
            {
              code: "negative_remaining_amount",
              message: "累计已占用金额超过合同清单金额 5.05 元"
            }
          ]
        })
      ]
    });
    expect(prisma.contractBill.findMany).toHaveBeenCalledWith({
      where: { contractVersionId: "version-1" },
      orderBy: [{ billKey: "asc" }, { id: "asc" }],
      select: {
        id: true,
        billKey: true,
        name: true,
        amountRole: true,
        pricingMode: true
      }
    });
    expect(prisma.contractBillRow.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { contractBillId: { in: ["bill-a", "bill-b"] } } })
    );
    expect(prisma.settlement.findMany).toHaveBeenCalledWith({
      where: { contractVersionId: "version-1", status: { in: ACTIVE_STATUSES } },
      select: { id: true }
    });
    const occupancyStatuses = prisma.settlement.findMany.mock.calls[0]?.[0]?.where?.status?.in;
    expect(occupancyStatuses).toEqual(ACTIVE_STATUSES);
    for (const inactiveStatus of ["draft", "approval_rejected", "withdrawn", "voided"]) {
      expect(occupancyStatuses).not.toContain(inactiveStatus);
    }
    expect(prisma.settlementLine.findMany).toHaveBeenCalledWith({
      where: {
        settlementId: { in: ["settlement-1", "settlement-2"] },
        contractBillRowId: { in: ["row-a", "row-b"] }
      },
      select: {
        id: true,
        settlementId: true,
        contractBillRowId: true,
        quantity: true,
        amountCents: true
      }
    });
    expect(prisma.settlement.create).not.toHaveBeenCalled();
    expect(prisma.settlementLine.create).not.toHaveBeenCalled();
    expect(prisma.settlementLine.createMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("carries prior-version settled quantity into the current version remaining quantity", async () => {
    const prisma = buildPrisma();
    prisma.contractBillRow.findMany.mockResolvedValue([
      {
        id: "row-v2",
        contractBillId: "bill-a",
        rowKey: "row-1",
        sortOrder: 1,
        itemCode: "CL-001",
        itemName: "跨版本清单项",
        specification: null,
        unit: "项",
        quantity: new Decimal("120"),
        unitPrice: new Decimal("100"),
        taxRate: new Decimal("3"),
        taxInclusiveAmountCents: 1_200_000n,
        pricingFactStatus: "confirmed",
        isProvisional: false,
        settlementBasis: null,
        lineageId: "lineage-1"
      }
    ]);
    prisma.settlement.findMany.mockResolvedValue([]);
    prisma.settlementLine.findMany.mockResolvedValue([]);
    const carryForward = {
      findMany: jest.fn().mockResolvedValue([
        {
          contractBillRowId: "row-v2",
          lineageId: "lineage-1",
          priorSettledQuantity: new Decimal("30"),
          priorSettledAmountCents: 300_000n,
          sourceSnapshotHash: "a".repeat(64),
          updatedAt: new Date("2026-07-27T00:00:00.000Z")
        }
      ])
    };
    Object.assign(prisma, {
      contractBillRowCarryForward: carryForward
    });
    const service = new SettlementWorkbenchService(prisma as never);

    const result = await service.sourceLines("version-1");

    expect(result.rows).toEqual([
      expect.objectContaining({
        id: "row-v2",
        quantity: "120",
        settledQuantity: "30",
        previousSettledQuantity: "30",
        remainingQuantity: "90",
        calculationAvailable: true,
        submissionBlocker: null
      })
    ]);
    expect(carryForward.findMany).toHaveBeenCalledWith({
      where: { contractVersionId: "version-1", contractBillRowId: { in: ["row-v2"] } },
      select: expect.objectContaining({
        contractBillRowId: true,
        lineageId: true,
        priorSettledQuantity: true,
        priorSettledAmountCents: true
      })
    });
  });

  it("keeps the full contract quantity available when activation froze an exact zero carry", async () => {
    const prisma = buildPrisma();
    prisma.contractBillRow.findMany.mockResolvedValue([{
      id: "row-new",
      contractBillId: "bill-a",
      rowKey: "row-new",
      sortOrder: 1,
      itemCode: "CL-NEW",
      itemName: "新增清单项",
      specification: null,
      unit: "项",
      quantity: new Decimal("100"),
      unitPrice: new Decimal("100"),
      taxRate: new Decimal("3"),
      taxInclusiveAmountCents: 1_000_000n,
      pricingFactStatus: "confirmed",
      isProvisional: false,
      settlementBasis: null,
      lineageId: "lineage-new"
    }]);
    prisma.settlement.findMany.mockResolvedValue([]);
    prisma.settlementLine.findMany.mockResolvedValue([]);
    Object.assign(prisma, {
      contractBillRowCarryForward: {
        findMany: jest.fn().mockResolvedValue([{
          contractBillRowId: "row-new",
          lineageId: "lineage-new",
          priorSettledQuantity: new Decimal(0),
          priorSettledAmountCents: 0n,
          sourceSnapshotHash: "a".repeat(64),
          updatedAt: new Date("2026-07-27T00:00:00.000Z")
        }])
      }
    });
    const service = new SettlementWorkbenchService(prisma as never);

    const result = await service.sourceLines("version-1");

    expect(result.rows).toEqual([expect.objectContaining({
      id: "row-new",
      settledQuantity: "0",
      previousSettledQuantity: "0",
      remainingQuantity: "100",
      calculationAvailable: true,
      submissionBlocker: null,
      exception: null
    })]);
  });

  it("blocks a current contract row whose inherited settled quantity already exceeds its new quantity", async () => {
    const prisma = buildPrisma();
    const [existingRow] = await prisma.contractBillRow.findMany();
    prisma.contractBillRow.findMany.mockResolvedValue([
      {
        ...existingRow,
        id: "row-v2",
        quantity: new Decimal("20"),
        lineageId: "lineage-1"
      }
    ]);
    prisma.settlement.findMany.mockResolvedValue([]);
    prisma.settlementLine.findMany.mockResolvedValue([]);
    Object.assign(prisma, {
      contractBillRowCarryForward: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractBillRowId: "row-v2",
            lineageId: "lineage-1",
            priorSettledQuantity: new Decimal("30"),
            priorSettledAmountCents: 3_000n,
            sourceSnapshotHash: "a".repeat(64),
            updatedAt: new Date("2026-07-27T00:00:00.000Z")
          }
        ])
      }
    });
    const service = new SettlementWorkbenchService(prisma as never);

    const result = await service.sourceLines("version-1");

    expect(result.rows).toEqual([
      expect.objectContaining({
        id: "row-v2",
        remainingQuantity: "-10",
        calculationAvailable: false,
        submissionBlocker: {
          code: "over_settled_quantity",
          message: "该清单项历史累计结算数量已超过当前合同数量，不能继续发起正向结算。",
          remedyPath: "/合同工作台/contract-1"
        },
        exception: {
          code: "negative_remaining_quantity",
          message: "累计已结算数量超过合同数量 10"
        }
      })
    ]);
  });

  it.each([
    ["missing", null, "未找到可结算的合同版本"],
    ["draft", { id: "version-1", contractId: "contract-1", status: "draft", amountCents: 1n }, "合同尚未归档生效"],
    ["voided", { id: "version-1", contractId: "contract-1", status: "voided", amountCents: 1n }, "合同尚未归档生效"]
  ])("fails closed for a %s contract version", async (_label, version, message) => {
    const prisma = buildPrisma();
    prisma.contractVersion.findUnique.mockResolvedValue(version);
    const service = new SettlementWorkbenchService(prisma as never);

    await expect(service.sourceLines("version-1")).rejects.toThrow(message);
    expect(prisma.contractBill.findMany).not.toHaveBeenCalled();
    expect(prisma.settlement.findMany).not.toHaveBeenCalled();
  });

  it("returns an empty snapshot without querying unrelated rows or writing", async () => {
    const prisma = buildPrisma();
    prisma.contractBill.findMany.mockResolvedValue([]);
    const service = new SettlementWorkbenchService(prisma as never);

    await expect(service.sourceLines("version-1")).resolves.toMatchObject({
      contractVersionId: "version-1",
      calculationVersion: 2,
      sourceSnapshotToken: null,
      summary: {
        rowCount: 0,
        exceptionCount: 0,
        contractAmountCents: "0",
        settledAmountCents: "0",
        remainingAmountCents: "0"
      },
      rows: []
    });
    expect(prisma.contractBillRow.findMany).not.toHaveBeenCalled();
    expect(prisma.settlement.findMany).not.toHaveBeenCalled();
    expect(prisma.settlementLine.findMany).not.toHaveBeenCalled();
  });

  it("marks a missing invoice type as one contract-level blocker on every row", async () => {
    const prisma = buildPrisma();
    prisma.contractVersion.findUnique.mockResolvedValue({
      id: "version-1",
      contractId: "contract-1",
      status: "effective",
      amountCents: 1n,
      invoiceType: null,
      defaultTaxRatePercent: null,
      taxFactStatus: "unconfirmed"
    });
    const service = new SettlementWorkbenchService(prisma as never);

    const result = await service.sourceLines("version-1");

    expect(result.rows).toHaveLength(2);
    expect(result.rows.map((row) => row.submissionBlocker)).toEqual([
      {
        code: "missing_invoice_type",
        message: "合同发票类型尚未确认，暂不能提交结算审批。请先在合同工作台补录并完成复核。",
        remedyPath: "/合同工作台/contract-1"
      },
      {
        code: "missing_invoice_type",
        message: "合同发票类型尚未确认，暂不能提交结算审批。请先在合同工作台补录并完成复核。",
        remedyPath: "/合同工作台/contract-1"
      }
    ]);
    expect(result.rows.every((row) => row.calculationAvailable === false)).toBe(true);
  });

  it("keeps unknown source facts null and blocks only the row missing its unit price", async () => {
    const prisma = buildPrisma();
    const [missingPrice, complete] = await prisma.contractBillRow.findMany();
    prisma.contractBillRow.findMany.mockResolvedValue([
      {
        ...missingPrice,
        quantity: null,
        unitPrice: null,
        taxInclusiveAmountCents: null,
        pricingFactStatus: "unconfirmed"
      },
      complete
    ]);
    const service = new SettlementWorkbenchService(prisma as never);

    const result = await service.sourceLines("version-1");
    const blocked = result.rows.find((row) => row.id === "row-b");
    const available = result.rows.find((row) => row.id === "row-a");

    expect(blocked).toMatchObject({
      quantity: null,
      unitPrice: null,
      contractAmountCents: null,
      remainingAmountCents: null,
      taxRatePercent: "13",
      taxExclusiveUnitPrice: null,
      pricingFactStatus: "unconfirmed",
      calculationAvailable: false,
      submissionBlocker: {
        code: "missing_unit_price",
        remedyPath: "/合同工作台/contract-1"
      }
    });
    expect(blocked).not.toMatchObject({
      quantity: "0",
      unitPrice: "0",
      taxRatePercent: "0"
    });
    expect(available).toMatchObject({
      calculationAvailable: true,
      submissionBlocker: null
    });
    expect(result.summary).toMatchObject({
      contractAmountCents: null,
      remainingAmountCents: null
    });
  });

  it("blocks sourceLines and participantOptions for upward contracts (V2 upward, #682 Option A, and v2 changed historical upward via takeover root)", async () => {
    const optionAUpwardDraft = {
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
    };

    const cases = [
      {
        version: {
          id: "v-upward-1",
          contractId: "c-upward-1",
          status: "effective",
          amountCents: 100_000n,
          signingSubjectType: "upward",
          settlementMode: "settlement_required",
          draftData: null
        },
        takeovers: [] as Array<{ contractId: string; contractVersionId: string }>,
        rootVersions: [] as Array<{ id: string; draftData: unknown }>
      },
      {
        version: {
          id: "v-opta-1",
          contractId: "c-opta-1",
          status: "effective",
          amountCents: 100_000n,
          signingSubjectType: "our_company",
          settlementMode: "settlement_required",
          draftData: optionAUpwardDraft
        },
        takeovers: [{ contractId: "c-opta-1", contractVersionId: "v-opta-1" }],
        rootVersions: [{ id: "v-opta-1", draftData: optionAUpwardDraft }]
      },
      {
        version: {
          id: "v-hist-v2",
          contractId: "c-hist-v2",
          status: "effective",
          amountCents: 100_000n,
          signingSubjectType: "our_company",
          settlementMode: "settlement_required",
          draftData: { changeReason: "补充工程量" }
        },
        takeovers: [{ contractId: "c-hist-v2", contractVersionId: "v-hist-v1" }],
        rootVersions: [{ id: "v-hist-v1", draftData: optionAUpwardDraft }]
      }
    ];

    for (const item of cases) {
      const prisma = {
        ...buildPrisma(),
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue(item.version),
          findFirst: jest.fn().mockResolvedValue(item.version),
          findMany: jest.fn().mockResolvedValue(item.rootVersions)
        },
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue(item.takeovers)
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: item.version.contractId,
            projectId: "project-1",
            contractTypeKey: "professional_subcontract"
          })
        }
      };
      const service = new SettlementWorkbenchService(prisma as never);

      await expect(service.sourceLines(item.version.id)).rejects.toThrow(
        new BadRequestException("对上合同不从下游结算入口发起")
      );
      await expect(service.participantOptions(item.version.id, "user-1")).rejects.toThrow(
        new BadRequestException("对上合同不从下游结算入口发起")
      );
    }
  });
});
