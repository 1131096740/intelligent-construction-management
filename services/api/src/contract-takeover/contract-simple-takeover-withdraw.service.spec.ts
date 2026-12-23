import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ContractSimpleTakeoverService } from "./contract-simple-takeover.service";

function makeFixture(overrides: Record<string, unknown> = {}) {
  const takeover = {
    id: "takeover-1",
    projectId: "project-1",
    contractId: "contract-1",
    contractVersionId: "version-1",
    paymentTermsVersionId: "ptv-1",
    takeoverLevel: "L1",
    takeoverStatus: "pending_cashier",
    lifecycleStatus: "pending",
    signedAt: new Date("2026-01-10T00:00:00.000Z"),
    historicalSettledCents: 100_000n,
    historicalApprovalPendingPaymentCents: 0n,
    historicalApprovedPendingPaymentCents: 0n,
    historicalPaidCents: 0n,
    historicalProxyPaidCents: 0n,
    historicalAdvancePaidCents: 0n,
    historicalAdvanceDeductedCents: 0n,
    historicalRetentionWithheldCents: 0n,
    historicalRetentionReleasedCents: 0n,
    otherConfirmedOccupancyCents: 0n,
    createdByUserId: "contract-staff-1",
    submittedByUserId: "contract-staff-1",
    submittedAt: new Date("2026-12-20T08:00:00.000Z"),
    cashierFilledByUserId: null as string | null,
    cashierFilledAt: null as Date | null,
    cashierNote: null as string | null,
    historicalBalanceConfirmedByUserId: null as string | null,
    historicalBalanceConfirmedAt: null as Date | null,
    financeReviewNote: null as string | null,
    confirmedByUserId: null as string | null,
    confirmedAt: null as Date | null,
    activatedByUserId: null as string | null,
    activatedAt: null as Date | null,
    reviewComment: null as string | null,
    abandonReason: null as string | null,
    abandonedAt: null as Date | null,
    historicalInitialSettlementId: null as string | null,
    createdAt: new Date("2026-12-20T07:00:00.000Z"),
    updatedAt: new Date("2026-12-20T08:00:00.000Z"),
    ...overrides
  };

  const contract = {
    id: "contract-1",
    projectId: "project-1",
    code: null,
    temporaryCode: "LS-001",
    name: "历史钢材采购合同",
    contractTypeKey: "material_purchase",
    counterparty: "测试供应商",
    companyEntityName: "测试公司",
    source: "historical_takeover"
  };

  const version = {
    id: "version-1",
    contractId: "contract-1",
    versionNo: 1,
    status: "draft",
    draftRevision: 1,
    amountCents: 200_000n,
    amountYuan: "2000.00",
    amountLimitType: "fixed",
    effectiveAt: null,
    taxFactsFrozenAt: null,
    affiliateNameSnapshot: null,
    companyEntityNameSnapshot: "测试公司",
    draftData: {
      simpleForm: {
        contractName: "历史钢材采购合同",
        contractRelationship: "in_ledger",
        partyA: { name: "测试公司" },
        partyB: { name: "测试供应商" },
        amountYuan: 2000
      },
      simpleTakeover: { entry: "simple_takeover", signedScanIds: [] }
    }
  };

  const auditRecord = jest.fn().mockResolvedValue(undefined);
  const queryRaw = jest.fn().mockResolvedValue([{ "?column?": 1 }]);
  const takeoverUpdate = jest.fn().mockImplementation(async ({ data }) => ({
    ...takeover,
    ...data
  }));

  const tx = {
    $queryRaw: queryRaw,
    contractTakeover: {
      findUnique: jest.fn().mockResolvedValue(takeover),
      update: takeoverUpdate
    },
    contract: {
      findUnique: jest.fn().mockResolvedValue(contract)
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue(version)
    },
    fileObject: {
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "测试项目" })
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "u", name: "测试用户", isActive: true, globalRoleKeys: [] }),
      findFirst: jest.fn().mockResolvedValue(null)
    },
    userPosition: {
      findFirst: jest.fn().mockResolvedValue(null)
    },
    contractTakeoverCorrection: {
      count: jest.fn().mockResolvedValue(0)
    }
  };

  const prisma = {
    $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
  };
  const visibility = {
    effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff", "finance_staff", "finance_director"])
  };

  const service = new ContractSimpleTakeoverService(
    prisma as never,
    visibility as never,
    {} as never,
    { record: auditRecord } as never,
    {} as never
  );

  return { service, tx, queryRaw, takeoverUpdate, auditRecord };
}

describe("ContractSimpleTakeoverService.withdraw (3-leg relay withdrawal)", () => {
  it("allows leg-1 contract staff to withdraw pending_cashier back to draft with row lock and audit", async () => {
    const { service, queryRaw, takeoverUpdate, auditRecord } = makeFixture({
      takeoverStatus: "pending_cashier",
      submittedByUserId: "contract-staff-1"
    });

    const result = await service.withdraw("takeover-1", "contract-staff-1", { reason: "需修改合同金额" });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(takeoverUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "takeover-1" },
        data: expect.objectContaining({
          takeoverStatus: "draft",
          submittedByUserId: null,
          submittedAt: null,
          reviewComment: "需修改合同金额"
        })
      })
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorUserId: "contract-staff-1",
        action: "contract_takeover.simple.withdraw",
        businessType: "contract_takeover",
        businessId: "takeover-1",
        metadata: expect.objectContaining({
          stage: "applicant",
          fromStatus: "pending_cashier",
          toStatus: "draft",
          reason: "需修改合同金额"
        })
      })
    );
    expect(result.takeover.takeoverStatus).toBe("draft");
    expect(result.canEdit).toBe(true);
    expect(result.canWithdraw).toBe(false);
  });

  it("allows leg-2 cashier to withdraw pending_finance_review back to pending_cashier", async () => {
    const { service, takeoverUpdate, auditRecord } = makeFixture({
      takeoverStatus: "pending_finance_review",
      cashierFilledByUserId: "cashier-1",
      cashierFilledAt: new Date("2026-12-20T09:00:00.000Z"),
      historicalPaidCents: 50_000n
    });

    const result = await service.withdraw("takeover-1", "cashier-1", { reason: "期初已付金额录错" });

    expect(takeoverUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          takeoverStatus: "pending_cashier",
          cashierFilledByUserId: null,
          cashierFilledAt: null
        })
      })
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: expect.objectContaining({
          stage: "cashier",
          fromStatus: "pending_finance_review",
          toStatus: "pending_cashier"
        })
      })
    );
    expect(result.takeover.takeoverStatus).toBe("pending_cashier");
    expect(result.canCashierFill).toBe(true);
  });

  it("allows leg-3 finance director to withdraw pending_review back to pending_finance_review", async () => {
    const { service, takeoverUpdate, auditRecord } = makeFixture({
      takeoverStatus: "pending_review",
      cashierFilledByUserId: "cashier-1",
      cashierFilledAt: new Date("2026-12-20T09:00:00.000Z"),
      historicalBalanceConfirmedByUserId: "finance-dir-1",
      historicalBalanceConfirmedAt: new Date("2026-12-20T10:00:00.000Z")
    });

    const result = await service.withdraw("takeover-1", "finance-dir-1", {});

    expect(takeoverUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          takeoverStatus: "pending_finance_review",
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null
        })
      })
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: expect.objectContaining({
          stage: "finance_director",
          fromStatus: "pending_review",
          toStatus: "pending_finance_review"
        })
      })
    );
    expect(result.takeover.takeoverStatus).toBe("pending_finance_review");
    expect(result.canFinanceReview).toBe(true);
  });

  it("rejects non-initiator with 403 Forbidden", async () => {
    const { service } = makeFixture({
      takeoverStatus: "pending_cashier",
      submittedByUserId: "contract-staff-1"
    });
    await expect(service.withdraw("takeover-1", "other-user")).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects leg-1 applicant with 409 Conflict once cashier has submitted (pending_finance_review)", async () => {
    const { service } = makeFixture({
      takeoverStatus: "pending_finance_review",
      submittedByUserId: "contract-staff-1",
      cashierFilledByUserId: "cashier-1",
      cashierFilledAt: new Date("2026-12-20T09:00:00.000Z")
    });
    await expect(service.withdraw("takeover-1", "contract-staff-1")).rejects.toBeInstanceOf(ConflictException);
  });

  it("rejects leg-2 cashier with 409 Conflict once finance director has submitted (pending_review)", async () => {
    const { service } = makeFixture({
      takeoverStatus: "pending_review",
      cashierFilledByUserId: "cashier-1",
      cashierFilledAt: new Date("2026-12-20T09:00:00.000Z"),
      historicalBalanceConfirmedByUserId: "finance-dir-1",
      historicalBalanceConfirmedAt: new Date("2026-12-20T10:00:00.000Z")
    });
    await expect(service.withdraw("takeover-1", "cashier-1")).rejects.toBeInstanceOf(ConflictException);
  });

  it("rejects withdrawal with 409 Conflict once contract director confirmed", async () => {
    const { service } = makeFixture({
      takeoverStatus: "confirmed",
      confirmedAt: new Date("2026-12-20T11:00:00.000Z")
    });
    await expect(service.withdraw("takeover-1", "finance-dir-1")).rejects.toBeInstanceOf(ConflictException);
  });
});
