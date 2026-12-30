import { Prisma } from "@prisma/client";
import {
  calculateSignedSettlementPaymentCapacity,
  loadSignedSettlementPaymentBasis,
  settlementAmountYuanToCents
} from "./signed-settlement-payment-capacity";

const capacity = (input: {
  confirmedCents: bigint;
  paidCents?: bigint;
  advancePaidCents?: bigint;
  outstandingCents?: bigint;
  proxyPaidCents?: bigint;
  historicalOutstandingCents?: bigint;
}) =>
  calculateSignedSettlementPaymentCapacity({
    confirmedCents: input.confirmedCents,
    paidCents: input.paidCents ?? 0n,
    advancePaidCents: input.advancePaidCents ?? 0n,
    outstandingCents: input.outstandingCents ?? 0n,
    proxyPaidCents: input.proxyPaidCents ?? 0n,
    historicalOutstandingCents: input.historicalOutstandingCents ?? 0n
  });

describe("signed settlement payment capacity (PAY-03/PAY-04/PAY-07/PAY-08)", () => {
  it("counts a paid contract advance against the cumulative settlement and shows the unsettled advance", () => {
    // 合同累计结算 20 元，已付预付款 30 元：普通结算可付为 0，未结算预付款 10 元。
    const result = capacity({ confirmedCents: 2_000n, paidCents: 3_000n, advancePaidCents: 3_000n });

    expect(result.occupiedCents).toBe(3_000n);
    expect(result.remainingCents).toBe(0n);
    expect(result.overpayCents).toBe(1_000n);
    expect(result.unsettledAdvanceCents).toBe(1_000n);
    expect(result.abnormalOverpayCents).toBe(0n);
    expect(result.suspended).toBe(true);
  });

  it("keeps an abnormal overpayment separate from the unsettled advance", () => {
    // 累计 20，预付 30，另有普通实付 20：超付 30 = 未结算预付 10 + 异常超付 20。
    const result = capacity({ confirmedCents: 2_000n, paidCents: 5_000n, advancePaidCents: 3_000n });

    expect(result.overpayCents).toBe(3_000n);
    expect(result.unsettledAdvanceCents).toBe(1_000n);
    expect(result.abnormalOverpayCents).toBe(2_000n);
  });

  it.each([
    ["NONE", 7_000n],
    ["B", 6_000n]
  ])("does not recount the historical advance in the write capacity for takeover level %s", async (takeoverLevel, historicalPaidCents) => {
    const tx = {
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([{
        id: "signed", number: "接管后结算", amountYuan: "10.0000", confirmationNo: 1n,
        reviewedAt: new Date("2026-11-24T00:00:00Z")
      }]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue({
        id: "takeover", takeoverLevel, takeoverStatus: "confirmed",
        historicalBalanceConfirmedAt: new Date("2026-11-23T00:00:00Z"),
        historicalSettledCents: 6_000n, historicalPaidCents, historicalAdvancePaidCents: 1_000n
      }) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) }
    };
    await expect(loadSignedSettlementPaymentBasis(tx as never, "contract"))
      .resolves.toMatchObject({
        historicalConfirmedCents: 6_000n, confirmedCents: 7_000n, netPaidCents: 7_000n,
        advancePaidCents: 1_000n, abnormalOverpayCents: 0n, remainingCents: 0n, suspended: false
      });
  });

  it("uses the cumulative settlement rather than the latest period as the ceiling", () => {
    // 最后一期是 -30，但合同累计 70，已付 20，本次可付 50。
    const result = capacity({ confirmedCents: 7_000n, paidCents: 2_000n });

    expect(result.remainingCents).toBe(5_000n);
    expect(result.suspended).toBe(false);
  });

  it("counts every unpaid application as occupancy and suspends only while the total is over the balance", () => {
    const insufficient = capacity({
      confirmedCents: 10_000n,
      paidCents: 5_000n,
      outstandingCents: 6_000n
    });
    expect(insufficient.capacityShortfallCents).toBe(1_000n);
    expect(insufficient.suspended).toBe(true);

    const sufficient = capacity({
      confirmedCents: 10_000n,
      paidCents: 5_000n,
      outstandingCents: 4_000n
    });
    expect(sufficient.rawRemainingCents).toBe(1_000n);
    expect(sufficient.suspended).toBe(false);
  });

  it("rounds the accumulated settlement to the nearest cent with symmetric negative rounding", () => {
    expect(settlementAmountYuanToCents(new Prisma.Decimal("0.005"))).toBe(1n);
    const accumulated = new Prisma.Decimal("0.0050").plus("0.0050");
    expect(settlementAmountYuanToCents(accumulated)).toBe(1n);

    const confirmedCents = settlementAmountYuanToCents(new Prisma.Decimal("100.005"));
    expect(confirmedCents).toBe(10_001n);
    expect(capacity({ confirmedCents, paidCents: 10_001n })).toMatchObject({
      rawRemainingCents: 0n,
      remainingCents: 0n,
      overpayCents: 0n,
      suspended: false
    });
    expect(settlementAmountYuanToCents(new Prisma.Decimal("-0.005"))).toBe(-1n);
  });

  it.each([
    ["paid <= settled", 50_000n, 20_000n, 0n, "100.0000", 60_000n, 20_000n, 40_000n, false],
    ["paid > settled > 0", 20_000n, 20_000n, 30_000n, "400.0000", 60_000n, 50_000n, 10_000n, false],
    ["settled = 0 & paid > 0", 0n, 0n, 50_000n, "400.0000", 40_000n, 50_000n, 0n, true]
  ])(
    "computes simple takeover signed-settlement capacity accurately for %s (P0-6)",
    async (
      _label,
      historicalSettledCents,
      historicalPaidCents,
      historicalAdvancePaidCents,
      newSignedYuan,
      expectedConfirmed,
      expectedNetPaid,
      expectedRemaining,
      expectedSuspended
    ) => {
      const tx = {
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "signed-1",
              number: "接管后一期",
              amountYuan: newSignedYuan,
              confirmationNo: 1n,
              reviewedAt: new Date("2026-11-24T00:00:00Z")
            }
          ])
        },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "takeover-simple",
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: new Date("2026-11-23T00:00:00Z"),
            historicalSettledCents,
            historicalPaidCents,
            historicalAdvancePaidCents
          })
        },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) }
      };

      await expect(loadSignedSettlementPaymentBasis(tx as never, "contract")).resolves.toMatchObject({
        confirmedCents: expectedConfirmed,
        netPaidCents: expectedNetPaid,
        advancePaidCents: historicalAdvancePaidCents,
        remainingCents: expectedRemaining,
        suspended: expectedSuspended
      });
    }
  );

  it("deducts unreleased retentionWithheldYuan on signed settlements while keeping confirmedContractYuan intact", async () => {
    const tx = {
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "signed-ret-1",
            number: "JS-RET-001",
            amountYuan: new Prisma.Decimal("1000.0000"),
            retentionWithheldYuan: new Prisma.Decimal("50.0000"),
            retentionReleasedYuan: new Prisma.Decimal("0.0000"),
            payableAmountYuan: new Prisma.Decimal("950.0000"),
            confirmationNo: 1n,
            reviewedAt: new Date("2026-12-20T00:00:00Z")
          },
          {
            // Legacy row: retention=0, payableAmountYuan=null -> zero-distortion compatibility
            id: "signed-legacy-2",
            number: "JS-LEG-002",
            amountYuan: new Prisma.Decimal("200.0000"),
            retentionWithheldYuan: new Prisma.Decimal("0.0000"),
            retentionReleasedYuan: new Prisma.Decimal("0.0000"),
            payableAmountYuan: null,
            confirmationNo: 2n,
            reviewedAt: new Date("2026-12-21T00:00:00Z")
          }
        ])
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            sourceType: "signed_settlement",
            status: "paid",
            requestedAmountCents: 30_000n,
            approvedAmountCents: 30_000n,
            paidAmountCents: 30_000n,
            remainingWithdrawnCents: null
          }
        ])
      },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const basis = await loadSignedSettlementPaymentBasis(tx as never, "contract");
    // Gross confirmed = 1200.00, retention = 50.00, payable = 1150.00, paid = 300.00 => remaining = 850.00 (85000 cents)
    expect(basis.confirmedContractYuan.toFixed(4)).toBe("1200.0000");
    expect(basis.payableContractYuan.toFixed(4)).toBe("1150.0000");
    expect(basis.signedRetentionWithheldYuan.toFixed(4)).toBe("50.0000");
    expect(basis.signedPayableYuan.toFixed(4)).toBe("1150.0000");
    expect(basis.confirmedCents).toBe(120_000n);
    expect(basis.retentionWithheldCents).toBe(5_000n);
    expect(basis.payableCents).toBe(115_000n);
    expect(basis.remainingCents).toBe(85_000n);
    expect(basis.suspended).toBe(false);
  });

  describe("P0-5: historical advance deducted by legacy Settlement & legacy retention withholding", () => {
    it("prevents takeoverLevel='A' deducted historical advance from evaporating and avoids double-payment or double-deduction", async () => {
      // 极简接管 A：期初预付 ¥1,000（100_000 分），被旧结算 S1（毛额 ¥1,000，无质保金）全额抵扣：
      // S1.payableAmountCents = 0，takeover.historicalAdvanceDeductedCents = 100_000，historicalPaidCents = 0。
      // 新已签结算 SS2（毛额 ¥2,000，质保金 ¥200，应付 ¥1,800）。
      // 真实累计结算 = ¥3,000，质保金 = ¥200，真实应付 = ¥2,800，真实已付 = ¥1,000 => 剩余可付 = ¥1,800（绝不是 ¥2,800 或 ¥800！）
      const tx = {
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ss-2",
              number: "YSJS-002",
              amountYuan: new Prisma.Decimal("2000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("200.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("1800.0000"),
              confirmationNo: 1n,
              reviewedAt: new Date("2026-12-22T00:00:00Z")
            }
          ])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "leg-1",
              amountCents: 100_000n,
              payableAmountCents: 0n,
              sourceType: "system",
              sourceTakeoverId: null
            }
          ])
        },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-a",
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: new Date("2026-11-01T00:00:00Z"),
            historicalSettledCents: 0n,
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 100_000n,
            historicalAdvanceDeductedCents: 100_000n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        },
        contractTakeoverBalanceEntry: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([{ id: "ded-1", settlementId: "leg-1", amountCents: 100_000n }])
            .mockResolvedValueOnce([])
        },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const basis = await loadSignedSettlementPaymentBasis(tx as never, "contract-a");
      expect(basis.confirmedCents).toBe(300_000n);
      expect(basis.retentionWithheldCents).toBe(20_000n);
      expect(basis.payableCents).toBe(280_000n);
      expect(basis.netPaidCents).toBe(100_000n);
      expect(basis.remainingCents).toBe(180_000n);
      expect(basis.suspended).toBe(false);
    });

    it("separates legacy settlement retention from historical advance deduction using ContractTakeoverBalanceEntry (ignoring reversed entries)", async () => {
      // 旧结算 S1：毛额 ¥1,000，扣留质保金 ¥100（未到期），抵扣历史预付 ¥900 => stored payable = 0；
      // 另有一条已冲销的旧抵扣流水（100）被 reversal 冲销，不得重复计入。
      // 极简接管 A：期初预付 ¥1,000，已抵扣 ¥900。
      // 已签结算 SS2：毛额 ¥2,000，质保金 ¥200，应付 ¥1,800。
      // 真实累计结算 = ¥3,000，总质保金 = ¥100 + ¥200 = ¥300，真实应付 = ¥2,700，真实已付 = ¥1,000 => 剩余可付 = ¥1,700。
      const tx = {
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ss-2",
              number: "YSJS-002",
              amountYuan: new Prisma.Decimal("2000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("200.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("1800.0000"),
              confirmationNo: 1n,
              reviewedAt: new Date("2026-12-22T00:00:00Z")
            }
          ])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "leg-ret-adv",
              amountCents: 100_000n,
              payableAmountCents: 0n,
              sourceType: "system",
              sourceTakeoverId: null
            }
          ])
        },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-a",
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: new Date("2026-11-01T00:00:00Z"),
            historicalSettledCents: 0n,
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 100_000n,
            historicalAdvanceDeductedCents: 90_000n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        },
        contractTakeoverBalanceEntry: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([
              { id: "ded-rev", settlementId: "leg-ret-adv", amountCents: 10_000n },
              { id: "ded-active", settlementId: "leg-ret-adv", amountCents: 90_000n }
            ])
            .mockResolvedValueOnce([{ reversesEntryId: "ded-rev" }])
        },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const basis = await loadSignedSettlementPaymentBasis(tx as never, "contract-a");
      expect(basis.confirmedCents).toBe(300_000n);
      expect(basis.retentionWithheldCents).toBe(30_000n);
      expect(basis.payableCents).toBe(270_000n);
      expect(basis.netPaidCents).toBe(100_000n);
      expect(basis.remainingCents).toBe(170_000n);
      expect(basis.suspended).toBe(false);
    });

    it("withholds unreleased legacy Settlement retention when no takeover advance exists", async () => {
      // 无接管：旧结算 S1 毛额 ¥1,000，扣留质保金 ¥150（payableAmountCents = ¥850）；
      // 已签结算 SS2 毛额 ¥2,000，质保金 ¥200（payableAmountYuan = ¥1,800）。
      // 真实应付 = ¥850 + ¥1,800 = ¥2,650（绝不允许提前超付旧结算未到期质保金 ¥150）。
      const tx = {
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ss-2",
              number: "YSJS-002",
              amountYuan: new Prisma.Decimal("2000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("200.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("1800.0000"),
              confirmationNo: 1n,
              reviewedAt: new Date("2026-12-22T00:00:00Z")
            }
          ])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "leg-only-ret",
              amountCents: 100_000n,
              payableAmountCents: 85_000n,
              sourceType: "system",
              sourceTakeoverId: null
            }
          ])
        },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const basis = await loadSignedSettlementPaymentBasis(tx as never, "contract-plain");
      expect(basis.confirmedCents).toBe(300_000n);
      expect(basis.retentionWithheldCents).toBe(35_000n);
      expect(basis.payableCents).toBe(265_000n);
      expect(basis.remainingCents).toBe(265_000n);
    });

    it("does not double-deduct for takeoverLevel='NONE' when post-takeover legacy Settlement deducted historical advance", async () => {
      // NONE 级：historicalSettled=60_000，historicalPaid=70_000（已含 10_000 历史预付），historicalAdvancePaid=10_000，
      // 接管后旧结算 S1（毛额 10_000，无质保金）抵扣 10_000 => S1.payableAmountCents = 0，historicalAdvanceDeductedCents = 10_000；
      // 新已签结算 SS2 = 20_000。
      // 真实累计结算 = 90_000，真实已付 = 70_000 => 剩余可付 = 20_000（不能因 S1.payable=0 + historicalPaid=70_000 双扣成 10_000！）。
      const tx = {
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ss-none",
              number: "YSJS-NONE-1",
              amountYuan: new Prisma.Decimal("200.0000"),
              retentionWithheldYuan: new Prisma.Decimal("0.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("200.0000"),
              confirmationNo: 1n,
              reviewedAt: new Date("2026-12-22T00:00:00Z")
            }
          ])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "leg-none-1",
              amountCents: 10_000n,
              payableAmountCents: 0n,
              sourceType: "system",
              sourceTakeoverId: null
            }
          ])
        },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-none",
            takeoverLevel: "NONE",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: new Date("2026-11-01T00:00:00Z"),
            historicalSettledCents: 60_000n,
            historicalPaidCents: 70_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 10_000n,
            historicalAdvanceDeductedCents: 10_000n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const basis = await loadSignedSettlementPaymentBasis(tx as never, "contract-none");
      expect(basis.confirmedCents).toBe(90_000n);
      expect(basis.retentionWithheldCents).toBe(0n);
      expect(basis.payableCents).toBe(90_000n);
      expect(basis.netPaidCents).toBe(70_000n);
      expect(basis.remainingCents).toBe(20_000n);
    });

    it("handles legacy negative Settlement storing payableAmountCents=0n without inflating payable or distorting retention", async () => {
      const tx = {
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ss-pos",
              number: "YSJS-POS",
              amountYuan: new Prisma.Decimal("500.0000"),
              retentionWithheldYuan: new Prisma.Decimal("0.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("500.0000"),
              confirmationNo: 1n,
              reviewedAt: new Date("2026-12-22T00:00:00Z")
            }
          ])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "leg-neg",
              amountCents: -10_000n,
              payableAmountCents: 0n,
              sourceType: "system",
              sourceTakeoverId: null
            }
          ])
        },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const basis = await loadSignedSettlementPaymentBasis(tx as never, "contract-neg");
      expect(basis.confirmedCents).toBe(40_000n);
      expect(basis.retentionWithheldCents).toBe(0n);
      expect(basis.payableCents).toBe(40_000n);
      expect(basis.remainingCents).toBe(40_000n);
    });

    it("restricts legacy settlement advance deductions strictly to balanceType='historical_advance' accounts and ignores abnormal_overpay entries", async () => {
      const accountFindMany = jest
        .fn()
        .mockResolvedValue([{ id: "acc-adv-1", balanceType: "historical_advance" }]);
      const entryFindMany = jest
        .fn()
        // Even if a query returns mixed account entries, abnormal_overpay entry must be ignored
        .mockResolvedValueOnce([
          { id: "ded-adv-1", accountId: "acc-adv-1", settlementId: "leg-1", amountCents: 30_000n },
          { id: "ded-abn-1", accountId: "acc-abn-1", settlementId: "leg-1", amountCents: 10_000n }
        ])
        .mockResolvedValueOnce([]);

      const tx = {
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ss-1",
              number: "YSJS-AB-1",
              amountYuan: new Prisma.Decimal("0.0000"),
              retentionWithheldYuan: new Prisma.Decimal("0.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("0.0000"),
              confirmationNo: 1n,
              reviewedAt: new Date("2026-12-22T00:00:00Z")
            }
          ])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              // Legacy gross 100,000; retention 10,000; historical_advance deduction 30,000 => stored payable 60,000
              id: "leg-1",
              amountCents: 100_000n,
              payableAmountCents: 60_000n,
              sourceType: "system",
              sourceTakeoverId: null
            }
          ])
        },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-ab-1",
            contractId: "contract-ab-1",
            contractVersionId: "ver-ab-1",
            paymentTermsVersionId: "terms-ab-1",
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: new Date("2026-12-20T00:00:00Z"),
            historicalSettledCents: 0n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 50_000n,
            historicalAdvanceDeductedCents: 40_000n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        },
        contractTakeoverBalanceAccount: { findMany: accountFindMany },
        contractTakeoverBalanceEntry: { findMany: entryFindMany },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const basis = await loadSignedSettlementPaymentBasis(tx as never, "contract-ab-1");
      expect(accountFindMany).toHaveBeenCalledWith({
        where: { takeoverId: "tk-ab-1", balanceType: "historical_advance" },
        select: { id: true }
      });
      expect(entryFindMany).toHaveBeenNthCalledWith(1, {
        where: {
          accountId: { in: ["acc-adv-1"] },
          settlementId: { in: ["leg-1"] },
          entryKind: "deduction"
        },
        select: { id: true, accountId: true, settlementId: true, amountCents: true }
      });
      // Only 30,000 historical_advance deduction added back (abnormal_overpay 10,000 ignored):
      // payable = 60,000 + 30,000 = 90,000 (retention 10,000 strictly preserved!), paid = 50,000 => remaining = 40,000
      expect(basis.retentionWithheldCents).toBe(10_000n);
      expect(basis.payableCents).toBe(90_000n);
      expect(basis.netPaidCents).toBe(50_000n);
      expect(basis.remainingCents).toBe(40_000n);
    });
  });
});
