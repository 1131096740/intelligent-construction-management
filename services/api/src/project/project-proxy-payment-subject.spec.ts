import { ProjectService } from "./project.service";

describe("ProjectService affiliate payment subject", () => {
  it("rejects registering an affiliate payment against an our-company contract", async () => {
    const tx = {
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1" })
      },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "assignment-1",
            businessPartyId: "party-1",
            businessPartyVersionId: "party-version-1",
            affiliateNameSnapshot: "挂靠建设集团",
            affiliateCreditCodeSnapshot: "91310000AFFILIATE",
            effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "voucher-1",
          uploadedByUserId: "finance-1"
        })
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({ id: "contract-1" })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "version-1",
          signingSubjectType: "our_company"
        })
      },
      projectProxyPayment: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      service.recordProxyPayment("project-1", "finance-1", {
        paidAt: "2026-07-28T00:00:00.000Z",
        amountCents: "10000",
        generalContractorName: "挂靠建设集团",
        paidTargetName: "供应商",
        paymentType: "material",
        voucherFileId: "voucher-1",
        confirmationPassword: "current-password",
        contractId: "contract-1"
      })
    ).rejects.toThrow("该合同冻结为我方签约，不能登记施工企业付款");

    expect(tx.projectProxyPayment.create).not.toHaveBeenCalled();
  });

  it("P1-A & P1-B: selects remainingWithdrawnCents when checking proxy payment capacity and advances Settlement.status to paid when proxy payment settles remaining balance", async () => {
    const paymentRequestFindMany = jest.fn((args?: { where?: { sourceType?: unknown } }) => {
      if (args?.where?.sourceType === "contract_advance") {
        return Promise.resolve([]);
      }
      return Promise.resolve([
        // Short-closed payment request (approved 100k, paid 40k, withdrawn 60k): MUST NOT consume the 60k remaining capacity!
        {
          settlementId: "settlement-1",
          sourceType: "settlement",
          status: "partially_paid",
          requestedAmountCents: 100_000n,
          approvedAmountCents: 100_000n,
          paidAmountCents: 40_000n,
          remainingWithdrawnCents: 60_000n
        }
      ]);
    });
    const settlementUpdate = jest.fn().mockResolvedValue({ id: "settlement-1", status: "paid" });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1" })
      },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "assignment-1",
            businessPartyId: "party-1",
            businessPartyVersionId: "party-version-1",
            affiliateNameSnapshot: "挂靠建设集团",
            affiliateCreditCodeSnapshot: "91310000AFFILIATE",
            effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "voucher-1",
          uploadedByUserId: "finance-1"
        })
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({ id: "contract-1" }),
        findUnique: jest.fn().mockResolvedValue({ source: "system" })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "version-1",
          signingSubjectType: "affiliate",
          affiliateAssignmentId: "assignment-1",
          affiliateBusinessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团"
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "version-1", amountCents: 100_000n }])
      },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      settlement: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: "settlement-1",
            contractId: "contract-1",
            status: "partially_paid"
          })
          .mockResolvedValueOnce({
            id: "settlement-1",
            status: "partially_paid",
            payableAmountCents: 100_000n,
            paidAmountCents: 40_000n
          }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            status: "partially_paid",
            amountCents: 100_000n,
            paidAmountCents: 40_000n,
            contractVersionId: "version-1",
            isFinal: false,
            paymentTermsVersionId: "terms-1"
          }
        ]),
        update: settlementUpdate
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "terms-1",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 10000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            dueDays: 0,
            advanceDeductionMode: null,
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          { settlementId: "settlement-1", confirmedAt: new Date("2026-07-01T00:00:00.000Z") }
        ])
      },
      paymentRequest: {
        findMany: paymentRequestFindMany
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({
          id: "proxy-1",
          projectId: "project-1",
          paidAt: new Date("2026-07-28T00:00:00.000Z"),
          amountCents: 60_000n,
          generalContractorName: "挂靠建设集团",
          paidTargetName: "供应商",
          paymentType: "material",
          paymentSubjectType: "affiliate",
          affiliateAssignmentId: "assignment-1",
          affiliateBusinessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          description: null,
          voucherFileId: "voucher-1",
          recordedByUserId: "finance-1",
          contractId: "contract-1",
          settlementId: "settlement-1",
          createdAt: new Date("2026-07-28T00:00:00.000Z")
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn()
    };
    const service = new ProjectService(
      prisma as never,
      undefined,
      auth as never,
      operatingSources as never
    );

    const created = await service.recordProxyPayment("project-1", "finance-1", {
      paidAt: "2026-07-28T00:00:00.000Z",
      amountCents: "60000",
      generalContractorName: "挂靠建设集团",
      paidTargetName: "供应商",
      paymentType: "material",
      voucherFileId: "voucher-1",
      confirmationPassword: "current-password",
      contractId: "contract-1",
      settlementId: "settlement-1"
    });

    expect(created.id).toBe("proxy-1");
    expect(paymentRequestFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ remainingWithdrawnCents: true })
      })
    );
    expect(settlementUpdate).toHaveBeenCalledWith({
      where: { id: "settlement-1" },
      data: { status: "paid" }
    });
  });
});
