import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { ContractSimpleTakeoverService } from "./contract-simple-takeover.service";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const CONTRACT_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const TAKEOVER_ID = "55555555-5555-4555-8555-555555555555";
const ACTOR_ACCOUNTANT = "88888888-8888-4888-8888-888888888881";
const ACTOR_DIRECTOR = "88888888-8888-4888-8888-888888888882";
const ACTOR_CASHIER = "88888888-8888-4888-8888-888888888883";
const ACTOR_SUPER_ADMIN = "88888888-8888-4888-8888-888888888885";

function buildServiceHarness(overrides: {
  takeoverStatus?: string;
  historicalInvoicedCents?: bigint;
  contractRelationship?: "in_ledger" | "affiliate" | "upward";
  activeReceipts?: Array<{ contractId: string; entryKind: string; amountCents: bigint }>;
} = {}) {
  let takeoverRecord = {
    id: TAKEOVER_ID,
    projectId: PROJECT_ID,
    contractId: CONTRACT_ID,
    contractVersionId: VERSION_ID,
    takeoverStatus: overrides.takeoverStatus ?? "confirmed",
    historicalSettledCents: 80000n,
    historicalPaidCents: 60000n,
    historicalAdvancePaidCents: 0n,
    historicalInvoicedCents: overrides.historicalInvoicedCents ?? 20000n,
    cashierFilledByUserId: ACTOR_CASHIER,
    cashierFilledAt: new Date("2026-12-20T00:00:00.000Z"),
    createdByUserId: "applicant-1",
    updatedAt: new Date("2026-12-20T00:00:00.000Z")
  };

  const contractRecord = {
    id: CONTRACT_ID,
    projectId: PROJECT_ID,
    code: "HT-2026-009",
    temporaryCode: null,
    name: "历史钢材采购合同",
    contractTypeKey: "material_purchase",
    counterparty: "华东钢材有限公司",
    companyEntityName: "测试建工公司",
    source: "historical_takeover",
    voidedAt: null
  };

  const versionRecord = {
    id: VERSION_ID,
    contractId: CONTRACT_ID,
    versionNo: 1,
    status: "effective",
    amountCents: 100000n,
    amountYuan: null,
    signingSubjectType: overrides.contractRelationship === "upward" ? "upward" : "our_company",
    draftData: {
      simpleForm: {
        contractName: contractRecord.name,
        contractTypeKey: "material_purchase",
        contractRelationship: overrides.contractRelationship ?? "in_ledger",
        amountYuan: 1000,
        partyA: { name: "测试建工公司" },
        partyB: { name: "华东钢材有限公司" }
      }
    }
  };

  const auditLogs: Array<Record<string, unknown>> = [];
  const updateCalls: Array<Record<string, unknown>> = [];

  const tx = {
    $queryRaw: jest.fn(async () => [{ lockResult: "" }]),
    contractTakeover: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === TAKEOVER_ID ? takeoverRecord : null
      ),
      findMany: jest.fn(async () => [takeoverRecord]),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updateCalls.push(data);
        takeoverRecord = {
          ...takeoverRecord,
          ...data,
          updatedAt: new Date("2026-12-24T09:00:00.000Z")
        };
        return takeoverRecord;
      })
    },
    contract: {
      findUnique: jest.fn(async () => contractRecord)
    },
    contractVersion: {
      findUnique: jest.fn(async () => versionRecord)
    },
    contractInvoiceReceipt: {
      findMany: jest.fn(async () => overrides.activeReceipts ?? [])
    },
    settlement: { findMany: jest.fn(async () => []) },
    paymentRequest: { findMany: jest.fn(async () => []) },
    paymentExecution: { findMany: jest.fn(async () => []) },
    invoiceRecord: { findMany: jest.fn(async () => []) },
    userPosition: {
      findFirst: jest.fn(async ({ where }: { where: { userId: string } }) =>
        where.userId === ACTOR_SUPER_ADMIN ? { id: "up-sa" } : null
      )
    }
  };

  const prisma = {
    $transaction: jest.fn(async <T>(cb: (client: unknown) => Promise<T>) => cb(tx))
  };

  const roleTable: Record<string, { global: string[]; project: string[] }> = {
    [ACTOR_ACCOUNTANT]: { global: ["finance_accountant"], project: [] },
    [ACTOR_DIRECTOR]: { global: ["finance_director"], project: [] },
    [ACTOR_CASHIER]: { global: ["finance_staff"], project: [] },
    [ACTOR_SUPER_ADMIN]: { global: ["super_admin"], project: [] }
  };

  const visibility = {
    visibleProjectIdsInTransaction: jest.fn(async () => [PROJECT_ID]),
    effectiveRoleScopesInTransaction: jest.fn(async (_tx: unknown, userId: string) => ({
      globalRoleKeys: roleTable[userId]?.global ?? [],
      projectRoleKeys: roleTable[userId]?.project ?? []
    }))
  };

  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };

  const service = new ContractSimpleTakeoverService(
    prisma as never,
    visibility as never,
    {} as never,
    audit as never,
    {} as never
  );

  return { service, tx, auditLogs, updateCalls };
}

describe("ContractSimpleTakeoverService.updateHistoricalInvoiced", () => {
  it("updates historicalInvoicedCents with before/after audit log for finance_accountant without touching paid/settled/operating ledger", async () => {
    const { service, auditLogs, updateCalls } = buildServiceHarness({
      historicalInvoicedCents: 20000n
    });

    const result = await service.updateHistoricalInvoiced(TAKEOVER_ID, ACTOR_ACCOUNTANT, {
      historicalInvoicedCents: "55025",
      reason: "补录历史纸质专票 550.25 元"
    });

    expect(result.beforeHistoricalInvoicedCents).toBe("20000");
    expect(result.historicalInvoicedCents).toBe("55025");
    expect(result.historicalInvoicedYuan).toBe(550.25);
    expect(updateCalls).toEqual([{ historicalInvoicedCents: 55025n }]);
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].action).toBe("contract_takeover.historical_invoiced.updated");
    expect(auditLogs[0].metadata).toMatchObject({
      beforeHistoricalInvoicedCents: "20000",
      afterHistoricalInvoicedCents: "55025",
      deltaCents: "35025",
      reason: "补录历史纸质专票 550.25 元"
    });
  });

  it("denies cashier and super_admin-only actors", async () => {
    const { service } = buildServiceHarness();
    await expect(
      service.updateHistoricalInvoiced(TAKEOVER_ID, ACTOR_CASHIER, {
        historicalInvoicedCents: "10000",
        reason: "测试"
      })
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.updateHistoricalInvoiced(TAKEOVER_ID, ACTOR_SUPER_ADMIN, {
        historicalInvoicedCents: "10000",
        reason: "测试"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("rejects missing reason, negative amount, unconfirmed takeover, upward contract, and decrease that pushes net invoiced below 0", async () => {
    const confirmed = buildServiceHarness({
      historicalInvoicedCents: 20000n,
      activeReceipts: [{ contractId: CONTRACT_ID, entryKind: "red_offset", amountCents: -15000n }]
    });

    await expect(
      confirmed.service.updateHistoricalInvoiced(TAKEOVER_ID, ACTOR_DIRECTOR, {
        historicalInvoicedCents: "10000",
        reason: "   "
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      confirmed.service.updateHistoricalInvoiced(TAKEOVER_ID, ACTOR_DIRECTOR, {
        historicalInvoicedYuan: -10,
        reason: "负数测试"
      })
    ).rejects.toThrow(BadRequestException);

    // Decreasing from 20000 to 10000 when activeReceiptsNet is -15000 would make net -5000 < 0
    await expect(
      confirmed.service.updateHistoricalInvoiced(TAKEOVER_ID, ACTOR_DIRECTOR, {
        historicalInvoicedCents: "10000",
        reason: "调减测试"
      })
    ).rejects.toThrow(ConflictException);

    const draft = buildServiceHarness({ takeoverStatus: "pending_review" });
    await expect(
      draft.service.updateHistoricalInvoiced(TAKEOVER_ID, ACTOR_DIRECTOR, {
        historicalInvoicedCents: "10000",
        reason: "未归档测试"
      })
    ).rejects.toThrow(ConflictException);

    const upward = buildServiceHarness({ contractRelationship: "upward" });
    await expect(
      upward.service.updateHistoricalInvoiced(TAKEOVER_ID, ACTOR_DIRECTOR, {
        historicalInvoicedCents: "10000",
        reason: "对上合同测试"
      })
    ).rejects.toThrow(BadRequestException);
  });
});
