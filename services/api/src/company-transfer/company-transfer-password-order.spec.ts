import { CompanyTransferService } from "./company-transfer.service";
import { CompanyTransferCorrectionService } from "./company-transfer-correction.service";

describe("CompanyTransfer & Correction password check ordering", () => {
  it("rejects unauthorized/missing/replayed CompanyTransfer calls without calling password verification", async () => {
    const preparePasswordConfirmation = jest.fn();
    const confirmPassword = jest.fn();
    const auth = {
      preparePasswordConfirmation,
      assertConfirmedPasswordInTransaction: jest.fn(),
      confirmPassword
    };
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      fundMovementRelationshipEntry: { findUnique: jest.fn().mockResolvedValue(null) },
      companyTransfer: {
        findUnique: jest.fn(async ({ where }: { where: { id?: string } }) =>
          where.id === "submitted-1"
            ? {
                id: "submitted-1",
                status: "submitted",
                applicantUserId: "maker",
                approvalInstanceId: "round-1",
                sourceProjectId: "p-1",
                destinationProjectId: "p-1",
                requiresParallelRepaymentApproval: false
              }
            : null
        )
      },
      companyTransferEvent: { findUnique: jest.fn().mockResolvedValue(null) },
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "round-1",
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [{ roleKeys: ["chairman"], candidateUserIdsByRole: { chairman: ["chair-1"] } }]
        })
      },
      $transaction: jest.fn()
    };
    const visibility = {
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue([]),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map())
    };
    const service = new CompanyTransferService(
      prisma as never,
      visibility as never,
      auth as never,
      { record: async () => undefined } as never,
      { lockFundingContext: async () => undefined } as never,
      { appendConfirmedSourceIfEnabledInTransaction: async () => undefined } as never
    );

    await expect(
      service.create("outsider", {
        kind: "loan",
        sourceCompanyId: "c-1",
        destinationCompanyId: "c-2",
        sourceProjectId: "p-1",
        destinationProjectId: "p-1",
        sourceAccount: "622202111111",
        destinationAccount: "622202222222",
        amountCents: "100",
        reason: "借款",
        evidenceFileId: "f-1",
        idempotencyKey: "key-1",
        confirmationPassword: "wrong"
      })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      service.decide("outsider", "missing-1", { action: "approve", confirmationPassword: "wrong" })
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      service.decide("outsider", "submitted-1", { action: "approve", confirmationPassword: "wrong" })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      service.execute("outsider", "submitted-1", {
        kind: "outgoing",
        observationId: "obs-1",
        idempotencyKey: "exec-1",
        confirmationPassword: "wrong"
      })
    ).rejects.toMatchObject({ status: 403 });

    expect(preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects unauthorized or replayed CompanyTransferCorrectionService.confirm without calling password verification", async () => {
    const preparePasswordConfirmation = jest.fn();
    const confirmPassword = jest.fn();
    const auth = {
      preparePasswordConfirmation,
      assertConfirmedPasswordInTransaction: jest.fn(),
      confirmPassword
    };
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      companyTransferEvent: {
        findFirst: jest.fn().mockResolvedValue({ id: "ev-1", transferId: "tr-1", kind: "outgoing" })
      },
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tr-1",
          kind: "repayment",
          originalProxyId: "orig-proxy",
          sourceProjectId: "p-1",
          requiresParallelRepaymentApproval: true
        })
      },
      companyTransferOriginalDebtCorrection: {
        findFirst: jest.fn().mockResolvedValue({
          id: "corr-1",
          status: "confirmed",
          confirmedByUserId: "director-1",
          confirmKey: "k-replay",
          selfReviewReason: null
        }),
        findUnique: jest.fn().mockResolvedValue(null)
      },
      $transaction: jest.fn()
    };

    const service = new CompanyTransferCorrectionService(
      prisma as never,
      auth as never,
      { record: async () => undefined } as never,
      { lockFundingContext: async () => undefined } as never,
      {} as never,
      {} as never
    );

    // 1. Non-director rejected before bcrypt
    await expect(
      service.confirm("outsider", "tr-1", "ev-1", "corr-1", {
        idempotencyKey: "k-1",
        confirmationPassword: "bad"
      })
    ).rejects.toMatchObject({ status: 403 });

    // 2. Confirmed replay returns before bcrypt
    prisma.$queryRaw.mockResolvedValue([{ key: "finance_director" }]);
    await expect(
      service.confirm("director-1", "tr-1", "ev-1", "corr-1", {
        idempotencyKey: "k-replay",
        confirmationPassword: "bad"
      })
    ).resolves.toEqual({ id: "corr-1", status: "confirmed" });

    expect(preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
