import { lockPaymentRequestForUpdate, paymentSubjectForSigningSubject } from "./payment-request-common";
import { assertDirectPaymentApplicationCapacity } from "./payment-request-capacity";

describe("payment-request-common and direct capacity regressions (P0-2 & P0-6)", () => {
  it("uses LEFT JOIN CompanyEntity so affiliate and custom party-A payments lock without returning null (P0-2)", async () => {
    let capturedSql = "";
    const lockedRow = {
      id: "pay-affiliate-1",
      code: "FK-AFF-001",
      projectId: "project-1",
      contractId: "contract-aff-1",
      contractTypeKey: "material_purchase",
      contractVersionId: "version-aff-1",
      paymentTermsVersionId: "terms-1",
      paymentTermsStageId: null,
      contractDueBasis: null,
      settlementId: null,
      signedSettlementId: null,
      sourceType: "signed_settlement",
      updatedAt: new Date("2026-07-01T00:00:00.000Z"),
      paymentSubjectType: "affiliate",
      signingSubjectType: "affiliate",
      companyEntityIdSnapshot: null,
      companyEntityNameSnapshot: null,
      companyEntityCreditCodeSnapshot: null,
      companyEntityVersionId: null,
      companyDirectoryIsActive: null,
      contractVersionStatus: "effective",
      contractProjectId: "project-1",
      status: "approval_pending",
      requestedAmountCents: 100_000n,
      approvedAmountCents: null,
      paidAmountCents: 0n,
      remainingWithdrawnCents: null
    };
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[]; sql?: string }) => {
        capturedSql = query.sql ?? (query.strings ? query.strings.join("?") : String(query));
        return [lockedRow];
      })
    };

    const result = await lockPaymentRequestForUpdate(tx as never, "pay-affiliate-1");

    expect(capturedSql).toContain('LEFT JOIN "CompanyEntity"');
    expect(capturedSql).not.toContain('INNER JOIN "CompanyEntity"');
    expect(result).toEqual(lockedRow);
    expect(result?.companyDirectoryIsActive).toBeNull();
  });

  it("does not double-count historical paid on generic contract direct payment (P0-6)", async () => {
    const confirmedAt = new Date("2026-06-01T00:00:00.000Z");
    const makeTx = (takeoverLevel: string, historicalPaidCents: bigint, historicalAdvancePaidCents: bigint) => ({
      $queryRaw: jest.fn().mockResolvedValue([]),
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "version-1",
          paymentTermsVersionId: "terms-1",
          takeoverLevel,
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: 0n,
          historicalApprovalPendingPaymentCents: 0n,
          historicalApprovedPendingPaymentCents: 0n,
          historicalPaidCents,
          historicalProxyPaidCents: 0n,
          historicalAdvancePaidCents,
          historicalAdvanceDeductedCents: 0n,
          historicalRetentionWithheldCents: 0n,
          historicalRetentionReleasedCents: 0n,
          otherConfirmedOccupancyCents: 0n
        })
      }
    });
    const version = {
      id: "version-1",
      contractId: "contract-1",
      amountCents: 1_000_000n,
      amountLimitType: "fixed",
      effectiveAt: new Date("2026-05-01T00:00:00.000Z")
    };
    const stage = {
      id: "stage-1",
      paymentTermsVersionId: "terms-1",
      stageType: "progress",
      basis: "contract_amount",
      ratioBps: 10000,
      fixedAmountCents: null,
      triggerAnchor: "contract_effective",
      dueDays: 0,
      allowsEarlyPayment: true,
      allowsInstallments: true
    };

    // Simple takeover generic contract: 10,000 yuan total, 5,000 yuan historical paid -> 5,000 yuan remaining.
    await expect(
      assertDirectPaymentApplicationCapacity(makeTx("A", 500_000n, 0n) as never, version, stage, 500_000n, null)
    ).resolves.toBeUndefined();
    await expect(
      assertDirectPaymentApplicationCapacity(makeTx("A", 500_000n, 0n) as never, version, stage, 500_001n, null)
    ).rejects.toThrow("当前最多可申请 5,000.00 元");

    // NONE-level takeover where historicalPaidCents already includes historicalAdvancePaidCents.
    await expect(
      assertDirectPaymentApplicationCapacity(makeTx("NONE", 500_000n, 500_000n) as never, version, stage, 500_000n, null)
    ).resolves.toBeUndefined();
  });

  it("blocks upward signingSubjectType from initiating outbound payment requests (#626)", () => {
    expect(() => paymentSubjectForSigningSubject(undefined, "upward")).toThrow(
      "对上合同不产生对外付款申请，严禁发起对外付款"
    );
    expect(() => paymentSubjectForSigningSubject("our_company", "upward")).toThrow(
      "对上合同不产生对外付款申请，严禁发起对外付款"
    );
  });
});
