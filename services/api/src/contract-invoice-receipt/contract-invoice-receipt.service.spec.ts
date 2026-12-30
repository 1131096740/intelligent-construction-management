import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ContractInvoiceReceiptService } from "./contract-invoice-receipt.service";
import {
  summarizeCompanyEntityInvoiceReceipts,
  summarizeContractInvoiceReceiptsByContractIds
} from "./contract-invoice-receipt.summary";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const CONTRACT_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const COMPANY_ID = "44444444-4444-4444-8444-444444444444";
const TAKEOVER_ID = "55555555-5555-4555-8555-555555555555";
const RECEIPT_ID_1 = "66666666-6666-4666-8666-666666666666";
const RECEIPT_ID_2 = "77777777-7777-4777-8777-777777777777";
const USER_ACCOUNTANT = "88888888-8888-4888-8888-888888888881";
const USER_DIRECTOR = "88888888-8888-4888-8888-888888888882";
const USER_CASHIER = "88888888-8888-4888-8888-888888888883";
const USER_EMPLOYEE = "88888888-8888-4888-8888-888888888884";
const USER_SUPER_ADMIN = "88888888-8888-4888-8888-888888888885";

function createHarness(overrides: {
  contract?: Record<string, unknown> | null;
  effectiveVersion?: Record<string, unknown> | null;
  takeovers?: Array<Record<string, unknown>>;
  receipts?: Array<Record<string, unknown>>;
  legacyInvoices?: Array<Record<string, unknown>>;
  signedChanges?: Array<Record<string, unknown>>;
  roleMap?: Record<string, { visible: boolean; global: string[]; project: string[]; superAdmin?: boolean }>;
} = {}) {
  const contract =
    overrides.contract !== undefined
      ? overrides.contract
      : {
          id: CONTRACT_ID,
          projectId: PROJECT_ID,
          code: "HT-2026-001",
          temporaryCode: null,
          name: "测试钢筋采购合同",
          counterparty: "华东钢材有限公司",
          companyEntityId: COMPANY_ID,
          voidedAt: null
        };
  const effectiveVersion =
    overrides.effectiveVersion !== undefined
      ? overrides.effectiveVersion
      : {
          id: VERSION_ID,
          contractId: CONTRACT_ID,
          versionNo: 1,
          status: "effective",
          amountCents: 100000n, // ¥1,000.00
          amountLimitType: "capped",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: COMPANY_ID,
          draftData: {}
        };

  const receiptsStore = [...(overrides.receipts ?? [])];
  const auditLogs: Array<Record<string, unknown>> = [];
  const lockCalls: unknown[] = [];

  const defaultRoles: Record<
    string,
    { visible: boolean; global: string[]; project: string[]; superAdmin?: boolean }
  > = {
    [USER_ACCOUNTANT]: { visible: true, global: ["finance_accountant"], project: [] },
    [USER_DIRECTOR]: { visible: true, global: ["finance_director"], project: [] },
    [USER_CASHIER]: { visible: true, global: ["finance_staff"], project: [] },
    [USER_EMPLOYEE]: { visible: true, global: [], project: ["employee"] },
    [USER_SUPER_ADMIN]: { visible: true, global: ["super_admin"], project: [], superAdmin: true }
  };
  const rolesByUser = { ...defaultRoles, ...(overrides.roleMap ?? {}) };

  const tx: Record<string, unknown> = {
    $queryRaw: jest.fn(async (sql: unknown) => {
      lockCalls.push(sql);
      return [{ lockResult: "" }];
    }),
    contract: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        contract && contract.id === where.id ? contract : null
      ),
      findMany: jest.fn(async () => (contract ? [contract] : []))
    },
    contractVersion: {
      findFirst: jest.fn(async () => effectiveVersion),
      findMany: jest.fn(async () => (effectiveVersion ? [effectiveVersion] : []))
    },
    contractSignedChange: {
      findMany: jest.fn(
        async ({
          where
        }: { where?: { contractId?: string; baseVersionId?: string; status?: string } } = {}) => {
          const rows = (overrides.signedChanges ?? []).filter((row) => {
            if (where?.contractId && row.contractId !== undefined && row.contractId !== where.contractId) {
              return false;
            }
            if (
              where?.baseVersionId &&
              row.baseVersionId !== undefined &&
              row.baseVersionId !== where.baseVersionId
            ) {
              return false;
            }
            if (where?.status && row.status !== undefined && row.status !== where.status) {
              return false;
            }
            return true;
          });
          return [...rows].sort(
            (a, b) => Number(a.sequenceNo ?? 0) - Number(b.sequenceNo ?? 0)
          );
        }
      )
    },
    contractTakeover: {
      findMany: jest.fn(async () => overrides.takeovers ?? [])
    },
    settlement: {
      findMany: jest.fn(async () => [])
    },
    paymentRequest: {
      findMany: jest.fn(async () => [])
    },
    paymentExecution: {
      findMany: jest.fn(async () => [])
    },
    invoiceRecord: {
      findMany: jest.fn(async () => overrides.legacyInvoices ?? [])
    },
    contractInvoiceReceipt: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => {
        return receiptsStore.filter((row) => {
          if (where?.contractId && typeof where.contractId === "string" && row.contractId !== where.contractId) {
            return false;
          }
          if (
            where?.contractId &&
            typeof where.contractId === "object" &&
            "in" in where.contractId &&
            !(where.contractId as { in: string[] }).in.includes(row.contractId as string)
          ) {
            return false;
          }
          if (where?.status && row.status !== where.status) return false;
          if (where?.reversesReceiptId && row.reversesReceiptId !== where.reversesReceiptId) return false;
          if (where?.entryKind && row.entryKind !== where.entryKind) return false;
          return true;
        });
      }),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        receiptsStore.find((row) => row.id === where.id) ?? null
      ),
      findFirst: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => {
        return (
          receiptsStore.find((row) => {
            if (where?.contractId && row.contractId !== where.contractId) return false;
            if (where?.status && row.status !== where.status) return false;
            if (where?.invoiceNumber && typeof where.invoiceNumber === "object" && "equals" in where.invoiceNumber) {
              const target = String((where.invoiceNumber as { equals: string }).equals).toLowerCase();
              return String(row.invoiceNumber ?? "").toLowerCase() === target;
            }
            return true;
          }) ?? null
        );
      }),
      count: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => {
        return receiptsStore.filter((row) => {
          if (where?.contractId && row.contractId !== where.contractId) return false;
          if (where?.reversesReceiptId && row.reversesReceiptId !== where.reversesReceiptId) return false;
          if (where?.status && row.status !== where.status) return false;
          return true;
        }).length;
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const now = new Date("2026-12-24T08:00:00.000Z");
        const created = {
          id: `99999999-9999-4999-8999-00000000000${receiptsStore.length + 1}`,
          ...data,
          voidedAt: null,
          voidedByUserId: null,
          voidReason: null,
          createdAt: now,
          updatedAt: now
        };
        receiptsStore.push(created);
        return created;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const idx = receiptsStore.findIndex((row) => row.id === where.id);
        if (idx < 0) throw new Error("not found");
        receiptsStore[idx] = { ...receiptsStore[idx], ...data };
        return receiptsStore[idx];
      })
    },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: where.id === USER_DIRECTOR ? "张财务主管" : "李会计",
        isActive: true
      })),
      findMany: jest.fn(async () => [
        { id: USER_ACCOUNTANT, name: "李会计" },
        { id: USER_DIRECTOR, name: "张财务主管" }
      ])
    },
    userPosition: {
      findFirst: jest.fn(async ({ where }: { where: { userId: string } }) =>
        rolesByUser[where.userId]?.superAdmin ? { id: "up-sa" } : null
      )
    },
    fileObject: {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null)
    }
  };

  const prisma = {
    $transaction: jest.fn(async <T>(cb: (client: unknown) => Promise<T>) => cb(tx))
  };

  const visibility = {
    visibleProjectIdsInTransaction: jest.fn(async (_tx: unknown, userId: string) =>
      rolesByUser[userId]?.visible ? [PROJECT_ID] : []
    ),
    effectiveRoleScopesInTransaction: jest.fn(async (_tx: unknown, userId: string) => ({
      globalRoleKeys: rolesByUser[userId]?.global ?? [],
      projectRoleKeys: rolesByUser[userId]?.project ?? []
    }))
  };

  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };

  const service = new ContractInvoiceReceiptService(
    prisma as never,
    visibility as never,
    audit as never
  );

  return { service, tx, receiptsStore, auditLogs, lockCalls };
}

describe("ContractInvoiceReceiptService", () => {
  it("lists receipts with opening, active net, and legacy inbound invoices (excluding outbound and negating red)", async () => {
    const { service } = createHarness({
      takeovers: [
        {
          id: TAKEOVER_ID,
          contractId: CONTRACT_ID,
          historicalInvoicedCents: 30000n
        }
      ],
      receipts: [
        {
          id: RECEIPT_ID_1,
          projectId: PROJECT_ID,
          contractId: CONTRACT_ID,
          companyEntityId: COMPANY_ID,
          entryKind: "receipt",
          invoiceType: "vat_special",
          invoiceNumber: "INV-001",
          invoiceDate: new Date("2026-12-20T00:00:00.000Z"),
          amountCents: 50000n,
          taxRateBps: 1300,
          taxAmountCents: 5752n,
          sellerName: "华东钢材有限公司",
          note: "一期发票",
          attachmentFileId: null,
          reversesReceiptId: null,
          status: "active",
          createdByUserId: USER_ACCOUNTANT,
          voidedAt: null,
          voidedByUserId: null,
          voidReason: null,
          createdAt: new Date("2026-12-20T09:00:00.000Z"),
          updatedAt: new Date("2026-12-20T09:00:00.000Z")
        },
        {
          id: RECEIPT_ID_2,
          projectId: PROJECT_ID,
          contractId: CONTRACT_ID,
          companyEntityId: COMPANY_ID,
          entryKind: "red_offset",
          invoiceType: "vat_special",
          invoiceNumber: "INV-001-RED",
          invoiceDate: new Date("2026-12-22T00:00:00.000Z"),
          amountCents: -10000n,
          taxRateBps: 1300,
          taxAmountCents: -1150n,
          sellerName: "华东钢材有限公司",
          note: "退货红冲",
          attachmentFileId: null,
          reversesReceiptId: RECEIPT_ID_1,
          status: "active",
          createdByUserId: USER_ACCOUNTANT,
          voidedAt: null,
          voidedByUserId: null,
          voidReason: null,
          createdAt: new Date("2026-12-22T09:00:00.000Z"),
          updatedAt: new Date("2026-12-22T09:00:00.000Z")
        }
      ],
      legacyInvoices: [
        {
          id: "leg-1",
          issueDate: new Date("2026-10-01T00:00:00.000Z"),
          invoiceNumber: "OLD-1",
          externalIdentifier: null,
          invoiceCode: null,
          invoiceType: "vat_special",
          direction: null,
          sourceBusinessId: CONTRACT_ID,
          sourceBusinessType: "contract",
          taxRateSnapshot: new Prisma.Decimal("0.13"),
          totalAmountCents: 20000n
        },
        {
          id: "leg-red",
          issueDate: new Date("2026-10-05T00:00:00.000Z"),
          invoiceNumber: "OLD-RED",
          externalIdentifier: null,
          invoiceCode: null,
          invoiceType: "vat_special",
          direction: "inbound",
          sourceBusinessId: CONTRACT_ID,
          sourceBusinessType: "global_clearing_invoice_red",
          taxRateSnapshot: null,
          totalAmountCents: 5000n
        },
        {
          id: "leg-outbound",
          issueDate: new Date("2026-10-06T00:00:00.000Z"),
          invoiceNumber: "OLD-OUT",
          externalIdentifier: null,
          invoiceCode: null,
          invoiceType: "vat_special",
          direction: "outbound",
          sourceBusinessId: CONTRACT_ID,
          sourceBusinessType: "contract",
          taxRateSnapshot: null,
          totalAmountCents: 99999n
        }
      ]
    });

    const ledger = await service.listByContract(CONTRACT_ID, USER_DIRECTOR);
    expect(ledger.historicalInvoicedCents).toBe("30000");
    expect(ledger.activeReceiptsNetCents).toBe("40000");
    expect(ledger.legacyInvoiceRecordCents).toBe("15000");
    expect(ledger.totalInvoicedCents).toBe("85000");
    expect(ledger.canCreate).toBe(true);
    expect(ledger.canVoid).toBe(true);
    expect(ledger.canEditHistoricalInvoiced).toBe(true);

    const receipt1 = ledger.items.find((i) => i.id === RECEIPT_ID_1)!;
    expect(receipt1.reversedAmountCents).toBe("10000");
    expect(receipt1.remainingReversibleCents).toBe("40000");
    expect(receipt1.canVoid).toBe(false);
    expect(receipt1.voidBlockedReason).toContain("红冲");
  });

  it("denies summary-only employee from reading contract invoice receipts", async () => {
    const { service } = createHarness();
    await expect(service.listByContract(CONTRACT_ID, USER_EMPLOYEE)).rejects.toThrow(
      ForbiddenException
    );
  });

  it("allows finance_accountant to create a receipt, captures companyEntityId snapshot, emits soft warnings when exceeding contract amount or duplicate invoiceNumber, and audits creation", async () => {
    const { service, receiptsStore, auditLogs, lockCalls } = createHarness({
      receipts: [
        {
          id: RECEIPT_ID_1,
          projectId: PROJECT_ID,
          contractId: CONTRACT_ID,
          companyEntityId: COMPANY_ID,
          entryKind: "receipt",
          invoiceType: "vat_special",
          invoiceNumber: "INV-DUP",
          invoiceDate: new Date("2026-12-20T00:00:00.000Z"),
          amountCents: 80000n,
          taxRateBps: 1300,
          taxAmountCents: 9204n,
          sellerName: "华东钢材有限公司",
          note: null,
          attachmentFileId: null,
          reversesReceiptId: null,
          status: "active",
          createdByUserId: USER_ACCOUNTANT,
          voidedAt: null,
          voidedByUserId: null,
          voidReason: null,
          createdAt: new Date("2026-12-20T09:00:00.000Z"),
          updatedAt: new Date("2026-12-20T09:00:00.000Z")
        }
      ]
    });

    const result = await service.create(CONTRACT_ID, USER_ACCOUNTANT, {
      entryKind: "receipt",
      invoiceType: "vat_special",
      invoiceNumber: "INV-DUP",
      invoiceDate: "2026-12-24",
      amountCents: "30000", // total = 110000 > effective contract 100000 (allowed with warning)
      taxRateBps: 1300,
      taxAmountCents: "3451",
      sellerName: "华东钢材有限公司"
    });

    expect(lockCalls).toHaveLength(1);
    expect(receiptsStore).toHaveLength(2);
    expect(result.receipt.companyEntityId).toBe(COMPANY_ID);
    expect(result.warnings.map((w) => w.code)).toEqual([
      "EXCEEDS_EFFECTIVE_CONTRACT_AMOUNT",
      "DUPLICATE_INVOICE_NUMBER"
    ]);
    expect(result.summary.totalInvoicedCents).toBe("110000");
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].action).toBe("contract.invoice_receipt.created");
  });

  it("writes null companyEntityId for affiliate (off-ledger) contracts", async () => {
    const { service } = createHarness({
      effectiveVersion: {
        id: VERSION_ID,
        contractId: CONTRACT_ID,
        versionNo: 1,
        status: "effective",
        amountCents: 100000n,
        amountLimitType: "capped",
        signingSubjectType: "affiliate",
        companyEntityIdSnapshot: COMPANY_ID,
        draftData: {}
      }
    });

    const result = await service.create(CONTRACT_ID, USER_ACCOUNTANT, {
      invoiceDate: "2026-12-24",
      amountCents: "50000"
    });
    expect(result.receipt.companyEntityId).toBeNull();
  });

  it("rejects unauthorized roles (cashier / super_admin-only) and invalid contract states (non-effective, voided, upward)", async () => {
    const { service } = createHarness();
    await expect(
      service.create(CONTRACT_ID, USER_CASHIER, {
        invoiceDate: "2026-12-24",
        amountCents: "10000"
      })
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.create(CONTRACT_ID, USER_SUPER_ADMIN, {
        invoiceDate: "2026-12-24",
        amountCents: "10000"
      })
    ).rejects.toThrow(ForbiddenException);

    const noEffective = createHarness({ effectiveVersion: null });
    await expect(
      noEffective.service.create(CONTRACT_ID, USER_ACCOUNTANT, {
        invoiceDate: "2026-12-24",
        amountCents: "10000"
      })
    ).rejects.toThrow(BadRequestException);

    const upward = createHarness({
      effectiveVersion: {
        id: VERSION_ID,
        contractId: CONTRACT_ID,
        versionNo: 1,
        status: "effective",
        amountCents: 100000n,
        amountLimitType: "capped",
        signingSubjectType: "upward",
        companyEntityIdSnapshot: null,
        draftData: {}
      }
    });
    await expect(
      upward.service.create(CONTRACT_ID, USER_ACCOUNTANT, {
        invoiceDate: "2026-12-24",
        amountCents: "10000"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("enforces red_offset invariants: negative amount, mandatory note, tax sign/cap, reversesReceiptId cap, and non-negative net invoiced", async () => {
    const { service } = createHarness({
      receipts: [
        {
          id: RECEIPT_ID_1,
          projectId: PROJECT_ID,
          contractId: CONTRACT_ID,
          companyEntityId: COMPANY_ID,
          entryKind: "receipt",
          invoiceType: "vat_special",
          invoiceNumber: "INV-100",
          invoiceDate: new Date("2026-12-20T00:00:00.000Z"),
          amountCents: 40000n,
          taxRateBps: 1300,
          taxAmountCents: 4602n,
          sellerName: null,
          note: null,
          attachmentFileId: null,
          reversesReceiptId: null,
          status: "active",
          createdByUserId: USER_ACCOUNTANT,
          voidedAt: null,
          voidedByUserId: null,
          voidReason: null,
          createdAt: new Date("2026-12-20T09:00:00.000Z"),
          updatedAt: new Date("2026-12-20T09:00:00.000Z")
        }
      ]
    });

    // Missing note
    await expect(
      service.create(CONTRACT_ID, USER_ACCOUNTANT, {
        entryKind: "red_offset",
        invoiceDate: "2026-12-24",
        amountCents: "-10000"
      })
    ).rejects.toThrow(BadRequestException);

    // Opposite sign tax
    await expect(
      service.create(CONTRACT_ID, USER_ACCOUNTANT, {
        entryKind: "red_offset",
        invoiceDate: "2026-12-24",
        amountCents: "-10000",
        taxAmountCents: "1000",
        note: "红冲"
      })
    ).rejects.toThrow(BadRequestException);

    // Exceeds target receipt amount
    await expect(
      service.create(CONTRACT_ID, USER_ACCOUNTANT, {
        entryKind: "red_offset",
        invoiceDate: "2026-12-24",
        amountCents: "-50000",
        reversesReceiptId: RECEIPT_ID_1,
        note: "超额红冲"
      })
    ).rejects.toThrow(BadRequestException);

    // Standalone red_offset pushing net < 0
    await expect(
      service.create(CONTRACT_ID, USER_ACCOUNTANT, {
        entryKind: "red_offset",
        invoiceDate: "2026-12-24",
        amountCents: "-40001",
        note: "超净额红冲"
      })
    ).rejects.toThrow(BadRequestException);

    // Valid partial red_offset
    const ok = await service.create(CONTRACT_ID, USER_ACCOUNTANT, {
      entryKind: "red_offset",
      invoiceDate: "2026-12-24",
      amountCents: "-15000",
      taxAmountCents: "-1726",
      reversesReceiptId: RECEIPT_ID_1,
      note: "部分退货红冲"
    });
    expect(ok.receipt.amountCents).toBe("-15000");
    expect(ok.summary.totalInvoicedCents).toBe("25000");
  });

  it("restricts voiding strictly to finance_director, blocks active red_offset references & negative net, updates only allowed void columns, and writes audit log", async () => {
    const { service, tx, auditLogs } = createHarness({
      receipts: [
        {
          id: RECEIPT_ID_1,
          projectId: PROJECT_ID,
          contractId: CONTRACT_ID,
          companyEntityId: COMPANY_ID,
          entryKind: "receipt",
          invoiceType: "vat_special",
          invoiceNumber: "INV-100",
          invoiceDate: new Date("2026-12-20T00:00:00.000Z"),
          amountCents: 40000n,
          taxRateBps: 1300,
          taxAmountCents: 4602n,
          sellerName: null,
          note: null,
          attachmentFileId: null,
          reversesReceiptId: null,
          status: "active",
          createdByUserId: USER_ACCOUNTANT,
          voidedAt: null,
          voidedByUserId: null,
          voidReason: null,
          createdAt: new Date("2026-12-20T09:00:00.000Z"),
          updatedAt: new Date("2026-12-20T09:00:00.000Z")
        },
        {
          id: RECEIPT_ID_2,
          projectId: PROJECT_ID,
          contractId: CONTRACT_ID,
          companyEntityId: COMPANY_ID,
          entryKind: "red_offset",
          invoiceType: "vat_special",
          invoiceNumber: null,
          invoiceDate: new Date("2026-12-22T00:00:00.000Z"),
          amountCents: -10000n,
          taxRateBps: null,
          taxAmountCents: null,
          sellerName: null,
          note: "红冲测试",
          attachmentFileId: null,
          reversesReceiptId: RECEIPT_ID_1,
          status: "active",
          createdByUserId: USER_ACCOUNTANT,
          voidedAt: null,
          voidedByUserId: null,
          voidReason: null,
          createdAt: new Date("2026-12-22T09:00:00.000Z"),
          updatedAt: new Date("2026-12-22T09:00:00.000Z")
        }
      ]
    });

    // Accountant cannot void
    await expect(
      service.voidReceipt(CONTRACT_ID, RECEIPT_ID_2, USER_ACCOUNTANT, {
        voidReason: "录错"
      })
    ).rejects.toThrow(ForbiddenException);

    // Cannot void original receipt while active red_offset references it
    await expect(
      service.voidReceipt(CONTRACT_ID, RECEIPT_ID_1, USER_DIRECTOR, {
        voidReason: "录错"
      })
    ).rejects.toThrow(ConflictException);

    // Void red_offset first
    const voidedRed = await service.voidReceipt(CONTRACT_ID, RECEIPT_ID_2, USER_DIRECTOR, {
      voidReason: "红冲录错作废"
    });
    expect(voidedRed.receipt.status).toBe("voided");
    expect(voidedRed.summary.totalInvoicedCents).toBe("40000");

    // Verify ONLY immutable-trigger-allowed columns were passed to update
    const updateMock = (tx.contractInvoiceReceipt as { update: jest.Mock }).update;
    const updateDataKeys = Object.keys(updateMock.mock.calls[0][0].data).sort();
    expect(updateDataKeys).toEqual([
      "status",
      "updatedAt",
      "voidReason",
      "voidedAt",
      "voidedByUserId"
    ]);
    expect(auditLogs[0].action).toBe("contract.invoice_receipt.voided");

    // Now original receipt can be voided
    const voidedOrig = await service.voidReceipt(CONTRACT_ID, RECEIPT_ID_1, USER_DIRECTOR, {
      voidReason: "重复登记"
    });
    expect(voidedOrig.summary.totalInvoicedCents).toBe("0");

    // Missing receipt throws NotFoundException
    await expect(
      service.voidReceipt(CONTRACT_ID, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", USER_DIRECTOR, {
        voidReason: "不存在"
      })
    ).rejects.toThrow(NotFoundException);
  });

  it("summarizes contract and company-entity invoice receipts via reusable helpers", async () => {
    const client = {
      contractTakeover: {
        findMany: jest.fn(async () => [
          {
            id: TAKEOVER_ID,
            contractId: CONTRACT_ID,
            contractVersionId: VERSION_ID,
            historicalInvoicedCents: 25000n
          }
        ])
      },
      contractInvoiceReceipt: {
        findMany: jest.fn(async () => [
          { contractId: CONTRACT_ID, companyEntityId: COMPANY_ID, entryKind: "receipt", amountCents: 50000n },
          { contractId: CONTRACT_ID, companyEntityId: COMPANY_ID, entryKind: "red_offset", amountCents: -5000n }
        ])
      },
      contractVersion: {
        findMany: jest.fn(async () => [
          {
            id: VERSION_ID,
            contractId: CONTRACT_ID,
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: COMPANY_ID
          }
        ])
      },
      contract: {
        findMany: jest.fn(async () => [{ id: CONTRACT_ID, companyEntityId: COMPANY_ID }])
      },
      settlement: { findMany: jest.fn(async () => []) },
      paymentRequest: { findMany: jest.fn(async () => []) },
      paymentExecution: { findMany: jest.fn(async () => []) },
      invoiceRecord: { findMany: jest.fn(async () => []) }
    };

    const byContract = await summarizeContractInvoiceReceiptsByContractIds(client as never, [CONTRACT_ID]);
    expect(byContract.get(CONTRACT_ID)?.totalInvoicedCents).toBe(70000n);
    expect(byContract.get(CONTRACT_ID)?.historicalInvoicedCents).toBe(25000n);
    expect(byContract.get(CONTRACT_ID)?.activeReceiptsNetCents).toBe(45000n);

    const byCompany = await summarizeCompanyEntityInvoiceReceipts(client as never);
    expect(byCompany.get(COMPANY_ID)?.historicalInvoicedCents).toBe(25000n);
    expect(byCompany.get(COMPANY_ID)?.activeReceiptsNetCents).toBe(45000n);
    expect(byCompany.get(COMPANY_ID)?.totalCents).toBe(70000n);
  });

  it("queries approved ContractSignedChange rows ordered by sequenceNo asc and applies effectiveAmountYuan / amountDeltaYuan to effective contract amount and excess warning", async () => {
    const { service, tx } = createHarness({
      signedChanges: [
        {
          contractId: CONTRACT_ID,
          sequenceNo: 2,
          status: "approved",
          effectiveAmountYuan: null,
          amountDeltaYuan: new Prisma.Decimal("150.0000") // +¥150.00 -> ¥1,450.00
        },
        {
          contractId: CONTRACT_ID,
          sequenceNo: 1,
          status: "approved",
          effectiveAmountYuan: new Prisma.Decimal("1300.0000"), // base ¥1,000 + ¥300 = ¥1,300.00
          amountDeltaYuan: new Prisma.Decimal("300.0000")
        },
        {
          contractId: CONTRACT_ID,
          sequenceNo: 3,
          status: "pending_review",
          effectiveAmountYuan: new Prisma.Decimal("9999.0000"),
          amountDeltaYuan: new Prisma.Decimal("8549.0000")
        },
        {
          contractId: CONTRACT_ID,
          sequenceNo: 4,
          status: "confirmed",
          effectiveAmountYuan: new Prisma.Decimal("8888.0000"),
          amountDeltaYuan: new Prisma.Decimal("7438.0000")
        }
      ]
    });

    const ledger = await service.listByContract(CONTRACT_ID, USER_DIRECTOR);
    const findManyMock = (tx.contractSignedChange as { findMany: jest.Mock }).findMany;
    expect(findManyMock).toHaveBeenCalledWith({
      where: { contractId: CONTRACT_ID, baseVersionId: VERSION_ID, status: "approved" },
      orderBy: [{ sequenceNo: "asc" }],
      select: { effectiveAmountYuan: true, amountDeltaYuan: true }
    });
    expect(ledger.effectiveContractAmountCents).toBe("145000");

    // Within increased effective amount (¥1,400.00 <= ¥1,450.00): no excess warning
    const withinRes = await service.create(CONTRACT_ID, USER_ACCOUNTANT, {
      invoiceDate: "2026-12-24",
      amountCents: "140000"
    });
    expect(withinRes.warnings.map((w) => w.code)).not.toContain(
      "EXCEEDS_EFFECTIVE_CONTRACT_AMOUNT"
    );

    // Exceeding increased effective amount (¥1,400.00 + ¥60.00 = ¥1,460.00 > ¥1,450.00): emits warning
    const exceedRes = await service.create(CONTRACT_ID, USER_ACCOUNTANT, {
      invoiceDate: "2026-12-24",
      amountCents: "6000"
    });
    expect(exceedRes.warnings.map((w) => w.code)).toContain(
      "EXCEEDS_EFFECTIVE_CONTRACT_AMOUNT"
    );
  });

  it("skips takeover historical invoiced aggregation in summarizeCompanyEntityInvoiceReceipts when all linked takeover contracts are voided", async () => {
    const client = {
      contractTakeover: {
        findMany: jest.fn(async () => [
          {
            id: TAKEOVER_ID,
            contractId: CONTRACT_ID,
            contractVersionId: VERSION_ID,
            historicalInvoicedCents: 25000n
          }
        ])
      },
      contractInvoiceReceipt: {
        findMany: jest.fn(async () => [])
      },
      contractVersion: {
        findMany: jest.fn(async () => [
          {
            id: VERSION_ID,
            contractId: CONTRACT_ID,
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: COMPANY_ID
          }
        ])
      },
      contract: {
        findMany: jest.fn(async () => []) // All linked contracts were voided
      }
    };

    const byCompany = await summarizeCompanyEntityInvoiceReceipts(client as never);
    expect(byCompany.size).toBe(0);
  });

  it("P1-E: computes V2 effective contract amount from amountYuan and isolates signed changes by baseVersionId", async () => {
    const VERSION_V2_ID = "33333333-3333-4333-8333-333333333399";
    const { service, tx } = createHarness({
      effectiveVersion: {
        id: VERSION_V2_ID,
        contractId: CONTRACT_ID,
        versionNo: 2,
        status: "effective",
        numericProtocolVersion: 2,
        amountCents: 0n,
        amountYuan: new Prisma.Decimal("2000.0000"),
        amountLimitType: "capped",
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: COMPANY_ID,
        draftData: {}
      },
      signedChanges: [
        {
          // Stale V1 signed change with smaller effectiveAmountYuan — MUST be excluded for V2!
          contractId: CONTRACT_ID,
          baseVersionId: VERSION_ID,
          sequenceNo: 1,
          status: "approved",
          effectiveAmountYuan: new Prisma.Decimal("500.0000"),
          amountDeltaYuan: new Prisma.Decimal("-500.0000")
        },
        {
          // Current V2 signed change (+¥500 -> ¥2,500)
          contractId: CONTRACT_ID,
          baseVersionId: VERSION_V2_ID,
          sequenceNo: 1,
          status: "approved",
          effectiveAmountYuan: new Prisma.Decimal("2500.0000"),
          amountDeltaYuan: new Prisma.Decimal("500.0000")
        }
      ]
    });

    const ledger = await service.listByContract(CONTRACT_ID, USER_DIRECTOR);
    expect(ledger.effectiveContractAmountCents).toBe("250000");
    expect((tx.contractSignedChange as { findMany: jest.Mock }).findMany).toHaveBeenCalledWith({
      where: { contractId: CONTRACT_ID, baseVersionId: VERSION_V2_ID, status: "approved" },
      orderBy: [{ sequenceNo: "asc" }],
      select: { effectiveAmountYuan: true, amountDeltaYuan: true }
    });

    // Receipt of ¥1,800 (<= ¥2,500) MUST NOT raise false EXCEEDS_EFFECTIVE_CONTRACT_AMOUNT
    const okRes = await service.create(CONTRACT_ID, USER_ACCOUNTANT, {
      invoiceDate: "2026-12-24",
      amountCents: "180000"
    });
    expect(okRes.warnings.map((w) => w.code)).not.toContain("EXCEEDS_EFFECTIVE_CONTRACT_AMOUNT");

    // Receipt of another ¥800 (total ¥2,600 > ¥2,500) DOES warn
    const overRes = await service.create(CONTRACT_ID, USER_ACCOUNTANT, {
      invoiceDate: "2026-12-25",
      amountCents: "80000"
    });
    expect(overRes.warnings.map((w) => w.code)).toContain("EXCEEDS_EFFECTIVE_CONTRACT_AMOUNT");
  });
});
