import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ContractBillTransitionService } from "./contract-bill-transition.service";

const sourceVersion = {
  id: "version-1",
  contractId: "contract-1",
  status: "effective",
  baseVersionId: null,
  draftRevision: 1
};

const targetVersion = {
  id: "version-2",
  contractId: "contract-1",
  status: "draft",
  changeType: "change",
  baseVersionId: "version-1",
  draftRevision: 4
};

function context(
  targetOverrides: Partial<typeof targetVersion> = {},
  boundaryOverrides: Partial<{
    hasSignedFormalFile: boolean;
    hasActiveSealTask: boolean;
    hasArchiveFile: boolean;
    hasSettlement: boolean;
    hasPaymentRequest: boolean;
  }> = {}
) {
  const selectedTargetVersion = { ...targetVersion, ...targetOverrides };
  const tx = {
    $queryRaw: jest.fn()
      .mockResolvedValueOnce([{ id: "contract-1", ownerUserId: "handler-1" }])
      .mockResolvedValueOnce([{ ...selectedTargetVersion }])
      .mockResolvedValueOnce([{
        hasSignedFormalFile: false,
        hasActiveSealTask: false,
        hasArchiveFile: false,
        hasSettlement: false,
        hasPaymentRequest: false,
        ...boundaryOverrides
      }])
      .mockResolvedValue([]),
    contractVersion: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(
          where.id === selectedTargetVersion.id
            ? selectedTargetVersion
            : sourceVersion
        )
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    contract: { findUnique: jest.fn().mockResolvedValue({ id: "contract-1", ownerUserId: "handler-1" }) },
    contractBillRow: { findMany: jest.fn() },
    contractBill: { findMany: jest.fn() },
    contractBillRowTransition: {
      findMany: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      upsert: jest.fn().mockResolvedValue({ id: "transition-1" })
    },
    auditLog: { create: jest.fn().mockResolvedValue({ id: "audit-1" }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    position: { findMany: jest.fn().mockResolvedValue([]) },
    settlement: { findMany: jest.fn() },
    settlementLine: { findMany: jest.fn() },
    contractBillRowCarryForward: { findMany: jest.fn().mockResolvedValue([]) }
  };
  const prisma = {
    $transaction: jest.fn(async (operation: (client: typeof tx) => unknown) => operation(tx)),
    ...tx
  };
  return { tx, prisma, service: new ContractBillTransitionService(prisma as never, { record: jest.fn((client, input) => client.auditLog.create({ data: input })) } as never) };
}

type TestContext = ReturnType<typeof context>;
type MutationKind = "confirm";

function expectDraftBoundaryLockOrder(
  query: jest.Mock,
  expectFormalEvidenceQuery = true
) {
  const statements = query.mock.calls
    .slice(0, 3)
    .map(([sql]) => (sql?.strings as string[] | undefined)?.join(" ") ?? "");
  expect(statements[0]).toContain('FROM "Contract" c');
  expect(statements[0]).toContain("FOR UPDATE OF c");
  expect(statements[1]).toContain('FROM "ContractVersion" cv');
  expect(statements[1]).toContain("FOR UPDATE OF cv");
  if (expectFormalEvidenceQuery) {
    expect(statements[2]).toContain('FROM "ContractFormalFile"');
  }
}

function mockIrreversibleSettlementStatuses(
  mock: jest.Mock,
  effectiveIds = ["settlement-1"],
  reversibleIds: string[] = []
) {
  mock.mockImplementation(({ where }: {
    where: { status: { in: readonly string[] } };
  }) => Promise.resolve(
    where.status.in.includes("in_approval")
      ? reversibleIds.map((id) => ({ id }))
      : effectiveIds.map((id) => ({ id }))
  ));
}

function prepareSuccessfulMutation(current: TestContext, kind: MutationKind) {
  if (kind === "confirm") {
    current.tx.userPosition.findMany.mockResolvedValue([
      { positionId: "position-contract-director" }
    ]);
    current.tx.position.findMany.mockResolvedValue([
      { id: "position-contract-director", key: "contract_director" }
    ]);
    current.tx.contractBillRowTransition.findMany
      .mockResolvedValueOnce([{
        id: "transition-1",
        sourceContractBillRowId: "source-row",
        targetContractBillRowId: "target-row",
        sourceSettledQuantityAllocated: new Prisma.Decimal("30"),
        targetOpeningQuantity: new Prisma.Decimal("30"),
        settledAmountAllocatedCents: 3000n
      }])
      .mockResolvedValueOnce([]);
    current.tx.contractBillRow.findMany.mockResolvedValue([
      { id: "source-row", contractBillId: "source-bill", unit: "m" }
    ]);
    mockIrreversibleSettlementStatuses(current.tx.settlement.findMany);
    current.tx.settlementLine.findMany.mockResolvedValue([{
      id: "line-1",
      settlementId: "settlement-1",
      contractBillRowId: "source-row",
      quantity: new Prisma.Decimal("30"),
      amountCents: 3000n
    }]);
    current.tx.contractBillRowTransition.updateMany.mockResolvedValue({
      count: 1
    });
    return;
  }
  current.tx.contractBillRowTransition.updateMany.mockResolvedValue({
    count: 1
  });
  current.tx.contractBillRowTransition.findMany.mockResolvedValue([]);
}

function invokeMutation(current: TestContext) {
  return current.service.confirmDraftMappings("version-2", "director-1", {
    fromContractVersionId: "version-1",
    expectedTargetVersionRevision: 4
  });
}

describe("ContractBillTransitionService", () => {
  it.each<MutationKind>(["confirm"])(
    "rejects %s after hard formal evidence without writes or audit",
    async (kind) => {
      const current = context({}, { hasSignedFormalFile: true });
      prepareSuccessfulMutation(current, kind);

      await expect(invokeMutation(current)).rejects.toBeInstanceOf(
        BadRequestException
      );
      expectDraftBoundaryLockOrder(current.tx.$queryRaw);
      expect(current.tx.contractBillRowTransition.updateMany).not.toHaveBeenCalled();
      expect(current.tx.contractBillRowTransition.upsert).not.toHaveBeenCalled();
      expect(current.tx.contractVersion.updateMany).not.toHaveBeenCalled();
      expect(current.tx.auditLog.create).not.toHaveBeenCalled();
    }
  );

  it.each<MutationKind>(["confirm"])(
    "freezes %s mapping changes after a target row cancels its unimplemented remainder",
    async (kind) => {
      const current = context();
      prepareSuccessfulMutation(current, kind);
      current.tx.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "cancelled-target-row" }]);

      await expect(invokeMutation(current)).rejects.toThrow(
        "映射已冻结"
      );

      expect(current.tx.contractBillRowTransition.updateMany).not.toHaveBeenCalled();
      expect(current.tx.contractBillRowTransition.upsert).not.toHaveBeenCalled();
      expect(current.tx.contractVersion.updateMany).not.toHaveBeenCalled();
      expect(current.tx.auditLog.create).not.toHaveBeenCalled();
    }
  );

  it.each<MutationKind>(["confirm"])(
    "rejects %s for a historical takeover without writes or audit",
    async (kind) => {
      const current = context({ changeType: "historical_takeover" });
      prepareSuccessfulMutation(current, kind);

      await expect(invokeMutation(current)).rejects.toBeInstanceOf(
        BadRequestException
      );
      expectDraftBoundaryLockOrder(current.tx.$queryRaw, false);
      expect(current.tx.contractBillRowTransition.updateMany).not.toHaveBeenCalled();
      expect(current.tx.contractBillRowTransition.upsert).not.toHaveBeenCalled();
      expect(current.tx.contractVersion.updateMany).not.toHaveBeenCalled();
      expect(current.tx.auditLog.create).not.toHaveBeenCalled();
    }
  );

  it("allows only a contract director to confirm a conserved mapping group", async () => {
    const current = context();
    current.tx.userPosition.findMany.mockResolvedValue([{ positionId: "position-contract-director" }]);
    current.tx.position.findMany.mockResolvedValue([{ id: "position-contract-director", key: "contract_director" }]);
    current.tx.contractBillRowTransition.findMany
      .mockResolvedValueOnce([{
        id: "transition-a",
        sourceContractBillRowId: "source-row",
        targetContractBillRowId: "target-row-a",
        sourceSettledQuantityAllocated: new Prisma.Decimal("10"),
        targetOpeningQuantity: new Prisma.Decimal("10"),
        settledAmountAllocatedCents: 1000n
      }, {
        id: "transition-b",
        sourceContractBillRowId: "source-row",
        targetContractBillRowId: "target-row-b",
        sourceSettledQuantityAllocated: new Prisma.Decimal("20"),
        targetOpeningQuantity: new Prisma.Decimal("20"),
        settledAmountAllocatedCents: 2000n
      }])
      .mockResolvedValueOnce([]);
    current.tx.contractBillRowTransition.updateMany.mockResolvedValue({ count: 2 });
    current.tx.contractBillRow.findMany.mockResolvedValue([{ id: "source-row", contractBillId: "source-bill", unit: "m" }]);
    mockIrreversibleSettlementStatuses(current.tx.settlement.findMany);
    current.tx.settlementLine.findMany.mockResolvedValue([{
      id: "line-1",
      settlementId: "settlement-1",
      contractBillRowId: "source-row",
      quantity: new Prisma.Decimal("30"),
      amountCents: 3000n
    }]);

    await current.service.confirmDraftMappings("version-2", "director-1", {
      expectedTargetVersionRevision: 4
    });

    expect(current.tx.contractBillRowTransition.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ["transition-a", "transition-b"] }, status: "draft" },
      data: expect.objectContaining({ status: "confirmed", confirmedByUserId: "director-1" })
    }));
  });

  it("confirms allocation against carry-forward plus active source-version settlement occupancy", async () => {
    const current = context();
    current.tx.userPosition.findMany.mockResolvedValue([
      { positionId: "position-contract-director" }
    ]);
    current.tx.position.findMany.mockResolvedValue([
      { id: "position-contract-director", key: "contract_director" }
    ]);
    current.tx.contractBillRowTransition.findMany
      .mockResolvedValueOnce([{
        id: "transition-carry",
        sourceContractBillRowId: "source-row",
        targetContractBillRowId: "target-row",
        sourceSettledQuantityAllocated: new Prisma.Decimal("40"),
        targetOpeningQuantity: new Prisma.Decimal("40"),
        settledAmountAllocatedCents: 4000n
      }])
      .mockResolvedValueOnce([]);
    current.tx.contractBillRow.findMany.mockResolvedValue([{
      id: "source-row",
      contractBillId: "source-bill",
      lineageId: "lineage-1",
      unit: "m"
    }]);
    current.tx.contractBillRowCarryForward.findMany.mockResolvedValue([{
      contractBillRowId: "source-row",
      lineageId: "lineage-1",
      priorSettledQuantity: new Prisma.Decimal("30"),
      priorSettledAmountCents: 3000n,
      sourceSnapshotHash: "a".repeat(64),
      updatedAt: new Date("2026-07-30T00:00:00.000Z")
    }]);
    mockIrreversibleSettlementStatuses(
      current.tx.settlement.findMany,
      ["settlement-current"]
    );
    current.tx.settlementLine.findMany.mockResolvedValue([{
      id: "line-current",
      settlementId: "settlement-current",
      contractBillRowId: "source-row",
      quantity: new Prisma.Decimal("10"),
      amountCents: 1000n
    }]);
    current.tx.contractBillRowTransition.updateMany.mockResolvedValue({ count: 1 });

    await expect(current.service.confirmDraftMappings(
      "version-2",
      "director-1",
      { expectedTargetVersionRevision: 4 }
    )).resolves.toEqual([]);

    expect(current.tx.contractBillRowTransition.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ["transition-carry"] } }),
        data: expect.objectContaining({ status: "confirmed" })
      })
    );
    expect(current.tx.contractVersion.updateMany).toHaveBeenCalledTimes(1);
    expect(current.tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it("blocks confirmation while the source has reversible settlement occupancy", async () => {
    const current = context();
    current.tx.userPosition.findMany.mockResolvedValue([
      { positionId: "position-contract-director" }
    ]);
    current.tx.position.findMany.mockResolvedValue([
      { id: "position-contract-director", key: "contract_director" }
    ]);
    current.tx.contractBillRowTransition.findMany.mockResolvedValueOnce([{
      id: "transition-pending",
      sourceContractBillRowId: "source-row",
      targetContractBillRowId: "target-row",
      sourceSettledQuantityAllocated: new Prisma.Decimal("30"),
      targetOpeningQuantity: new Prisma.Decimal("30"),
      settledAmountAllocatedCents: 3000n
    }]);
    current.tx.contractBillRow.findMany.mockResolvedValue([{
      id: "source-row",
      contractBillId: "source-bill",
      lineageId: null,
      unit: "m"
    }]);
    mockIrreversibleSettlementStatuses(
      current.tx.settlement.findMany,
      [],
      ["settlement-in-approval"]
    );
    current.tx.settlementLine.findMany.mockResolvedValue([{
      id: "line-in-approval",
      settlementId: "settlement-in-approval",
      contractBillRowId: "source-row",
      quantity: new Prisma.Decimal("30"),
      amountCents: 3000n
    }]);

    await expect(current.service.confirmDraftMappings(
      "version-2",
      "director-1",
      { expectedTargetVersionRevision: 4 }
    )).rejects.toThrow("尚未生效的在途结算");

    expect(current.tx.contractBillRowTransition.updateMany).not.toHaveBeenCalled();
    expect(current.tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(current.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("fails closed when a second director confirmation loses the version revision CAS", async () => {
    const current = context();
    current.tx.userPosition.findMany.mockResolvedValue([{ positionId: "position-contract-director" }]);
    current.tx.position.findMany.mockResolvedValue([{ id: "position-contract-director", key: "contract_director" }]);
    current.tx.contractBillRowTransition.findMany.mockResolvedValueOnce([{
      id: "transition-1", sourceContractBillRowId: "source-row", targetContractBillRowId: "target-row",
      sourceSettledQuantityAllocated: new Prisma.Decimal("30"), targetOpeningQuantity: new Prisma.Decimal("30"), settledAmountAllocatedCents: 3000n
    }]);
    current.tx.contractBillRow.findMany.mockResolvedValue([{ id: "source-row", contractBillId: "source-bill", unit: "m" }]);
    mockIrreversibleSettlementStatuses(current.tx.settlement.findMany);
    current.tx.settlementLine.findMany.mockResolvedValue([{
      id: "line-1",
      settlementId: "settlement-1",
      contractBillRowId: "source-row",
      quantity: new Prisma.Decimal("30"),
      amountCents: 3000n
    }]);
    current.tx.contractBillRowTransition.updateMany.mockResolvedValue({ count: 1 });
    current.tx.contractVersion.updateMany.mockResolvedValue({ count: 0 });

    await expect(current.service.confirmDraftMappings("version-2", "director-1", {
      expectedTargetVersionRevision: 4
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it("permanently removes retired draft transition save and discard methods", () => {
    expect("saveDraftMappings" in ContractBillTransitionService.prototype).toBe(false);
    expect("discardDraftMappings" in ContractBillTransitionService.prototype).toBe(false);
  });
});
