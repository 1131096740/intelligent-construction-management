import { CompanyTransferReadService } from "./company-transfer-read.service";

describe("CompanyTransferReadService - outbound_loan_offset linkage", () => {
  function buildFixture(options: {
    actorRoles: string[];
    reversed?: boolean;
    repaidCents?: bigint;
  }) {
    const createdAt = new Date("2026-12-10T02:00:00.000Z");
    const offsetRoot = {
      id: "offset-rel-1",
      status: "confirmed",
      entryKind: "outbound_loan_offset",
      direction: "increase",
      adjustsEntryId: null,
      originalDebtorCompanyId: "co-debtor",
      creditorCompanyId: "co-creditor",
      projectId: "proj-1",
      amountCents: 60000n,
      createdAt,
      confirmedAt: createdAt
    };

    const tx = {
      $queryRaw: jest.fn().mockImplementation((sql: { strings?: readonly string[] }) => {
        const text = (sql?.strings ?? []).join(" ");
        if (text.includes("UserPosition")) {
          return Promise.resolve(options.actorRoles.map((key) => ({ key })));
        }
        return Promise.resolve([{ delta: 0n }]);
      }),
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue(
          options.actorRoles.map((_, i) => ({ positionId: `pos-${i}` }))
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue(
          options.actorRoles.map((key, i) => ({ id: `pos-${i}`, key }))
        )
      },
      companyTransfer: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: Record<string, unknown> }) => {
          if (where?.originalInterEntityRelationshipId && options.repaidCents && options.repaidCents > 0n) {
            return Promise.resolve([{ id: "rep-1", amountCents: options.repaidCents }]);
          }
          return Promise.resolve([]);
        })
      },
      companyTransferEvent: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: Record<string, unknown> }) => {
          if (
            where &&
            typeof where.transferId === "object" &&
            options.repaidCents &&
            options.repaidCents > 0n
          ) {
            return Promise.resolve([
              {
                transferId: "rep-1",
                kind: "incoming",
                amountCents: options.repaidCents,
                occurredAt: new Date("2026-12-12T04:00:00.000Z"),
                returnedIncomingEventId: null
              }
            ]);
          }
          return Promise.resolve([]);
        })
      },
      registeredCompanyTransferExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一号项目" }])
      },
      projectParticipatingCompany: {
        findMany: jest.fn().mockResolvedValue([])
      },
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([
          { id: "co-debtor", name: "乙合同公司" },
          { id: "co-creditor", name: "甲出借公司" }
        ])
      },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      fundMovementRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
      registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry: {
        findMany: jest.fn().mockResolvedValue([offsetRoot]),
        findUnique: jest.fn().mockResolvedValue(offsetRoot),
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amountCents: options.reversed ? 60000n : null }
        })
      }
    };

    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const visibility = {
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["proj-1", options.actorRoles]])
      )
    };

    const service = new CompanyTransferReadService(prisma as never, visibility as never);
    return { service, tx };
  }

  it("exposes confirmed outbound_loan_offset in legacyOptions with proxy_repayment_parallel flow and aggregates balances", async () => {
    const { service, tx } = buildFixture({
      actorRoles: ["finance_director"],
      repaidCents: 15000n
    });

    const result = await service.list("u-fd", { asOf: "2026-12-15" });

    expect(tx.interEntityRelationshipEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          entryKind: { in: ["proxy_payment", "outbound_loan_offset"] }
        })
      })
    );
    expect(result.legacyOptions).toHaveLength(1);
    expect(result.legacyOptions[0]).toMatchObject({
      originalInterEntityRelationshipId: "offset-rel-1",
      kind: "outbound_loan_offset",
      approvalFlow: "proxy_repayment_parallel",
      amountCents: "60000",
      remainingCents: "45000",
      availableCents: "45000"
    });
    expect(result.balances.find((b) => b.companyId === "co-creditor")).toMatchObject({
      legacyReceivableCents: "45000",
      legacyPayableCents: "0"
    });
    expect(result.balances.find((b) => b.companyId === "co-debtor")).toMatchObject({
      legacyReceivableCents: "0",
      legacyPayableCents: "45000"
    });
  });

  it("allows comprehensive_director to view project outbound_loan_offset legacyOptions for parallel repayment", async () => {
    const { service } = buildFixture({
      actorRoles: ["comprehensive_director"]
    });

    const result = await service.list("u-comp", { asOf: "2026-12-15" });
    expect(result.legacyOptions).toHaveLength(1);
    expect(result.legacyOptions[0]).toMatchObject({
      originalInterEntityRelationshipId: "offset-rel-1",
      approvalFlow: "proxy_repayment_parallel",
      remainingCents: "60000",
      availableCents: "60000"
    });
  });

  it("nets outbound_loan_offset_reversal strictly to zero in legacyOptions and balances", async () => {
    const { service } = buildFixture({
      actorRoles: ["finance_director"],
      reversed: true
    });

    const result = await service.list("u-fd", { asOf: "2026-12-15" });
    expect(result.legacyOptions).toHaveLength(1);
    expect(result.legacyOptions[0]).toMatchObject({
      originalInterEntityRelationshipId: "offset-rel-1",
      remainingCents: "0",
      availableCents: "0"
    });
    expect(result.balances).toEqual([]);
  });
});
