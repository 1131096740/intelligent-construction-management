import { Prisma } from "@prisma/client";
import { appendOutboundLoanWriteOffOperatingFactInTransaction } from "./outbound-loan-write-off-operating";

describe("appendOutboundLoanWriteOffOperatingFactInTransaction - Beijing timezone chinaDateOnly (P1-14d)", () => {
  const originalSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;

  beforeEach(() => {
    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "test-operating-secret";
  });

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    else process.env.OPERATING_LEDGER_DB_WRITE_SECRET = originalSecret;
  });

  it("uses Beijing calendar date (chinaDateOnly) between 00:00 and 08:00 CST so effectiveFrom and isBeforeOperatingLedgerEffectiveDate do not shift to the previous UTC day", async () => {
    // 2026-12-16 01:30:00 +08:00 === 2026-12-15T17:30:00.000Z (UTC day is 2026-12-15, Beijing day is 2026-12-16!)
    const approvedAt = new Date("2026-12-15T17:30:00.000Z");
    const effectiveDate = new Date("2026-12-16T00:00:00.000Z");

    const queryRawCalls: Array<{ values: unknown[] }> = [];
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-1",
          name: "一号项目",
          isActive: true,
          operatingLedgerEffectiveDate: effectiveDate
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "assign-1",
          businessPartyVersionId: "bpv-1",
          affiliateNameSnapshot: "华建总包",
          affiliateCreditCodeSnapshot: "91110000000000000A"
        })
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectCloseAggregate: {
        upsert: jest.fn().mockResolvedValue({})
      },
      projectCloseImpact: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      projectCloseStageVersion: {
        findMany: jest.fn().mockResolvedValue([])
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockImplementation((sql: { values?: unknown[] }) => {
        queryRawCalls.push({ values: sql?.values ?? [] });
        if (queryRawCalls.length === 1) {
          return Promise.resolve([
            {
              id: "fact-1",
              projectId: "proj-1",
              sourceType: "outbound_loan_write_off",
              sourceBusinessId: "wo-1"
            }
          ]);
        }
        return Promise.resolve([{ id: "impact-1", createdAt: approvedAt }]);
      })
    };

    const result = await appendOutboundLoanWriteOffOperatingFactInTransaction(
      tx as never,
      {
        id: "wo-1",
        code: "WO-2026-0001",
        outboundLoanId: "loan-1",
        originKind: "backfill_loan",
        outboundLoanDisbursementId: null,
        counterpartyKey: "person:张三",
        borrowerNameSnapshot: "张三",
        projectId: "proj-1",
        fundingChannel: "public_cash",
        sourceCompanyEntityId: null,
        amountYuan: new Prisma.Decimal("500.0000"),
        reason: "无法收回核销"
      },
      "u-chairman",
      approvedAt
    );

    expect(result).toEqual({
      operatingFactId: "fact-1",
      operatingImpactEntryId: "impact-1"
    });

    // Must query ProjectAffiliateAssignment using Beijing date 2026-12-16T00:00:00.000Z (NOT UTC 2026-12-15!)
    expect(tx.projectAffiliateAssignment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [
            { effectiveFrom: { lte: new Date("2026-12-16T00:00:00.000Z") } },
            { OR: [{ endedAt: null }, { endedAt: { gt: new Date("2026-12-16T00:00:00.000Z") } }] }
          ]
        })
      })
    );

    // Must pass isBeforeOperatingLedgerEffectiveDate = false (2026-12-16 is NOT before 2026-12-16!)
    const factSqlValues = queryRawCalls[0]!.values;
    expect(factSqlValues).toContain(false);
    expect(factSqlValues).not.toContain(true);
  });
});
