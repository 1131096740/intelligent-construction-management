import { loadDownstreamPaymentBasis, orderConfirmedPaymentSettlements, signedSettlementPaymentBalance, type ConfirmedPaymentSettlement } from "./signed-settlement-payment-basis";

describe("signed settlement payment basis", () => {
  it("uses the latest confirmation even when it is a negative correction", () => {
    const older: ConfirmedPaymentSettlement = {
      id: "prior", number: "prior", amountYuan: "10.0000",
      confirmedAt: new Date("2026-11-22T01:00:00Z"), confirmationNo: "2",
      source: "signed_registration", attachmentFileIds: []
    };
    const correction = { ...older, id: "correction", amountYuan: "-8.0000", confirmationNo: "3" };
    const rows = [older, correction];

    expect(orderConfirmedPaymentSettlements(rows)).toEqual([correction, older]);
    expect(rows).toEqual([older, correction]);
  });

  it.each([
    ["NONE", 7_000n],
    ["B", 6_000n]
  ])("counts the confirmed historical advance once for takeover level %s", async (takeoverLevel, historicalPaidCents) => {
    const tx = {
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: null } }) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([{
        takeoverLevel, historicalPaidCents, historicalAdvancePaidCents: 1_000n
      }]) }
    };
    await expect(loadDownstreamPaymentBasis(tx as never, "project", "contract", "version", "70.0000", false))
      .resolves.toMatchObject({ capacity: {
        recordedPaidYuan: "70.0000", advancePaidYuan: "10.0000",
        abnormalOverpayYuan: "0.0000", wholeCentLimit: "0", suspended: false
      } });
  });

  it("keeps fractional yuan and floors only the whole-cent payment limit", () => {
    const input = {
      confirmedYuan: "2.0009", recordedPaidCents: 25n, proxyPaidCents: 25n, historicalOutstandingCents: 25n,
      requests: [{ status: "partially_paid", requestedAmountCents: 65n, approvedAmountCents: 50n, paidAmountCents: 25n }]
    };
    expect(signedSettlementPaymentBalance(input)).toMatchObject({
      recordedPaidYuan: "0.5000", outstandingYuan: "0.5000", unoccupiedYuan: "1.0009", wholeCentLimit: "100"
    });
    expect(signedSettlementPaymentBalance({ ...input, confirmedYuan: "0.9999" })).toMatchObject({
      unoccupiedYuan: "-0.0001", wholeCentLimit: "0"
    });
  });

  it("shows the unpaid advance and abnormal overpayment separately (PAY-08)", () => {
    const result = signedSettlementPaymentBalance({
      confirmedYuan: "20.0000",
      recordedPaidCents: 5_000n,
      proxyPaidCents: 0n,
      historicalOutstandingCents: 0n,
      requests: [
        { sourceType: "contract_advance", status: "paid", requestedAmountCents: 3_000n, approvedAmountCents: 3_000n, paidAmountCents: 3_000n },
        { sourceType: "signed_settlement", status: "paid", requestedAmountCents: 2_000n, approvedAmountCents: 2_000n, paidAmountCents: 2_000n }
      ]
    });

    expect(result).toMatchObject({
      advancePaidYuan: "30.0000",
      unsettledAdvanceYuan: "10.0000",
      overpayYuan: "30.0000",
      abnormalOverpayYuan: "20.0000",
      unoccupiedYuan: "-30.0000",
      wholeCentLimit: "0",
      suspended: true
    });
  });

  it.each(["100.0050", "100.0149"])("shows no fractional tail after paying the rounded total for %s yuan (NUM-04)", confirmedYuan => {
    expect(signedSettlementPaymentBalance({
      confirmedYuan, recordedPaidCents: 10_001n, proxyPaidCents: 0n, historicalOutstandingCents: 0n, requests: []
    })).toMatchObject({
      recordedPaidYuan: "100.0100", unoccupiedYuan: "0.0000", wholeCentLimit: "0",
      overpayYuan: "0.0000", capacityShortfallYuan: "0.0000", suspended: false
    });
  });

  it("does not suspend when new settlements restore the balance", () => {
    const result = signedSettlementPaymentBalance({
      confirmedYuan: "40.0000",
      recordedPaidCents: 3_000n,
      proxyPaidCents: 0n,
      historicalOutstandingCents: 0n,
      requests: [
        { sourceType: "contract_advance", status: "paid", requestedAmountCents: 3_000n, approvedAmountCents: 3_000n, paidAmountCents: 3_000n }
      ]
    });

    expect(result.unsettledAdvanceYuan).toBe("0.0000");
    expect(result.wholeCentLimit).toBe("1000");
    expect(result.suspended).toBe(false);
  });

  it("prefers ContractVersion.paymentAgreementText and falls back to PaymentTermsVersion.originalText", async () => {
    const baseTx = (paymentAgreementText: string | null, originalText: string | null) => ({
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ paymentAgreementText })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue(originalText === null ? null : { originalText })
      },
      projectProxyPayment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: null } }) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) }
    });

    await expect(
      loadDownstreamPaymentBasis(
        baseTx("按合同版本约定付款", "旧条款约定") as never,
        "project", "contract", "version", "10.0000", false
      )
    ).resolves.toMatchObject({ paymentAgreementText: "按合同版本约定付款" });

    await expect(
      loadDownstreamPaymentBasis(
        baseTx(null, "回退条款约定") as never,
        "project", "contract", "version", "10.0000", false
      )
    ).resolves.toMatchObject({ paymentAgreementText: "回退条款约定" });
  });

  it("selects remainingWithdrawnCents and excludes terminal inactive paymentRequest statuses", async () => {
    const paymentRequestFindMany = jest.fn().mockResolvedValue([
      {
        sourceType: "signed_settlement",
        status: "partially_paid",
        requestedAmountCents: 10_000n,
        approvedAmountCents: 10_000n,
        paidAmountCents: 4_000n,
        remainingWithdrawnCents: 6_000n
      }
    ]);
    const tx = {
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: paymentRequestFindMany },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: null } }) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const basis = await loadDownstreamPaymentBasis(
      tx as never,
      "project",
      "contract",
      "version",
      "100.0000",
      false
    );

    expect(paymentRequestFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: {
            notIn: [
              "draft",
              "rejected",
              "approval_rejected",
              "withdrawn",
              "voided",
              "abandoned"
            ]
          }
        }),
        select: expect.objectContaining({ remainingWithdrawnCents: true })
      })
    );
    expect(basis.capacity).toMatchObject({
      recordedPaidYuan: "40.0000",
      outstandingYuan: "0.0000",
      unoccupiedYuan: "60.0000",
      wholeCentLimit: "6000"
    });
  });

  it("deducts projection retentionWithheldYuan from payable limit without double-counting historical takeover retention", async () => {
    // Confirmed 1000.00 = historical 400 (with 40 historical retention) + signed 600 (with 60 signed retention)
    // Projection already folds both retentions -> retentionWithheldYuan = 100.0000, payableYuan = 900.0000
    // Paid = 200.00 => remaining payable must be 700.00 (70000 cents), NOT 660.00!
    const tx = {
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            sourceType: "signed_settlement",
            status: "paid",
            requestedAmountCents: 20_000n,
            approvedAmountCents: 20_000n,
            paidAmountCents: 20_000n,
            remainingWithdrawnCents: null
          }
        ])
      },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: null } }) },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            takeoverLevel: "A",
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n,
            historicalRetentionWithheldCents: 4_000n,
            historicalRetentionReleasedCents: 0n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            otherConfirmedOccupancyCents: 0n
          }
        ])
      }
    };

    const basis = await loadDownstreamPaymentBasis(
      tx as never,
      "project",
      "contract",
      "version",
      "1000.0000",
      false,
      { retentionWithheldYuan: "100.0000", payableYuan: "900.0000" }
    );

    expect(basis.capacity).toMatchObject({
      retentionWithheldYuan: "100.0000",
      payableYuan: "900.0000",
      recordedPaidYuan: "200.0000",
      outstandingYuan: "0.0000",
      unoccupiedYuan: "700.0000",
      wholeCentLimit: "70000",
      suspended: false
    });
  });

  it("never counts approval_rejected or draft payment requests as outstanding occupancy", () => {
    const result = signedSettlementPaymentBalance({
      confirmedYuan: "100.0000",
      recordedPaidCents: 0n,
      proxyPaidCents: 0n,
      historicalOutstandingCents: 0n,
      requests: [
        {
          sourceType: "signed_settlement",
          status: "approval_rejected",
          requestedAmountCents: 10_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        },
        {
          sourceType: "signed_settlement",
          status: "draft",
          requestedAmountCents: 5_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        }
      ]
    });

    expect(result).toMatchObject({
      recordedPaidYuan: "0.0000",
      outstandingYuan: "0.0000",
      unoccupiedYuan: "100.0000",
      wholeCentLimit: "10000",
      suspended: false
    });
  });
});
