import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { debitFundAccountForLoanDisbursement } from "../expense-claim/employee-loan-funding";
import {
  prepareRegisteredFunding,
  registeredPaymentFingerprint
} from "../payment/registered-payment-funding";
import { PaymentRefundService } from "../payment/payment-refund.service";
import {
  assertAttachedBankFeeAccountEligible,
  BANK_FEE_CORRECTION_BLOCKED_MESSAGE,
  mapBankFeeAllocationsAcrossBatchLineage,
  parseOptionalAttachedBankFeeCents
} from "./bank-fee-validation";
import { BankFeeService } from "./bank-fee.service";
import { FundAccountTransferService } from "./fund-account-transfer.service";
import { FundPrincipalReturnService } from "./fund-principal-return.service";
import { OfflinePaidBackfillService } from "./offline-paid-backfill.service";
import {
  appendRegisteredOperationalPayment,
  appendRegisteredOperationalPaymentBatch
} from "./registered-operational-payment";

function makeAccount(kind: "company" | "public_cash" = "company", id = "acc-co-a") {
  return {
    id,
    scopeKey: kind === "public_cash" ? "public_cash" : "company:company-a",
    kind,
    companyEntityId: kind === "public_cash" ? null : "company-a",
    writeRevision: 1,
    company:
      kind === "public_cash"
        ? null
        : {
            id: "company-a",
            name: "甲公司",
            isActive: true,
            unifiedSocialCreditCode: "91440300MA5TEST001"
          }
  };
}

function makeCurrentRegistration(balanceYuan = "1000.0000", id = "reg-1", accountId = "acc-co-a") {
  return {
    id,
    accountId,
    version: 1,
    kind: "opening",
    status: "confirmed",
    balanceYuan: new Prisma.Decimal(balanceYuan),
    asOfDate: "2026-12-01",
    coveredExecutionIds: [],
    sources: [
      {
        id: "batch-1",
        registrationId: id,
        lineNo: 1,
        previousSourceBatchId: null,
        sourceStatus: "known",
        sourceName: "公司自有资金",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal(balanceYuan)
      }
    ]
  };
}

function roleMocks(roleKey: string, userId = "cashier-1") {
  return {
    user: { findUnique: jest.fn().mockResolvedValue({ id: userId, isActive: true, passwordHash: "h" }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: `pos-${roleKey}`, projectId: null }]) },
    position: { findMany: jest.fn().mockResolvedValue([{ id: `pos-${roleKey}`, key: roleKey }]) }
  };
}

describe("Issue #789 attached bank fee helpers & 5 corporate disbursement chains", () => {
  describe("validation & source batch lineage mapping helpers", () => {
    it("parses optional attached bankFeeCents cleanly and rejects invalid values", () => {
      expect(parseOptionalAttachedBankFeeCents(undefined)).toBe(0n);
      expect(parseOptionalAttachedBankFeeCents(null)).toBe(0n);
      expect(parseOptionalAttachedBankFeeCents("")).toBe(0n);
      expect(parseOptionalAttachedBankFeeCents("0")).toBe(0n);
      expect(parseOptionalAttachedBankFeeCents(0n)).toBe(0n);
      expect(parseOptionalAttachedBankFeeCents("1500")).toBe(1500n);
      expect(parseOptionalAttachedBankFeeCents(2500n)).toBe(2500n);

      expect(() => parseOptionalAttachedBankFeeCents("-1")).toThrow(BadRequestException);
      expect(() => parseOptionalAttachedBankFeeCents("12.5")).toThrow(BadRequestException);
      expect(() => parseOptionalAttachedBankFeeCents(12.5 as unknown as string)).toThrow(BadRequestException);
      expect(() => parseOptionalAttachedBankFeeCents("99999999999999999999")).toThrow(BadRequestException);
    });

    it("rejects public_cash accounts when bankFeeCents > 0 or feeSourceAllocations is supplied", () => {
      expect(() => assertAttachedBankFeeAccountEligible("company:company-a", 1500n)).not.toThrow();
      expect(() => assertAttachedBankFeeAccountEligible("public_cash", 0n)).not.toThrow();
      expect(() => assertAttachedBankFeeAccountEligible("public_cash", 100n)).toThrow(BadRequestException);
      expect(() =>
        assertAttachedBankFeeAccountEligible("public_cash", 0n, [{ sourceBatchId: "b1", amountCents: "100" }])
      ).toThrow(BadRequestException);
    });

    it("remaps feeSourceAllocations across cloned source batch lineage", () => {
      const lineage = new Map([
        ["batch-old-1", "batch-new-1"],
        ["batch-old-2", "batch-new-2"]
      ]);
      const mapped = mapBankFeeAllocationsAcrossBatchLineage(
        [
          { sourceBatchId: "batch-old-1", amountCents: "500" },
          { sourceBatchId: "batch-unmapped", amountYuan: "10.00" }
        ],
        lineage
      );
      expect(mapped).toEqual([
        { sourceBatchId: "batch-new-1", amountCents: "500" },
        { sourceBatchId: "batch-unmapped", amountYuan: "10.00" }
      ]);
      expect(mapBankFeeAllocationsAcrossBatchLineage(undefined, lineage)).toBeUndefined();
    });
  });

  describe("Chain 1: Contract actual payment execution & refund independence", () => {
    it("keeps registeredPaymentFingerprint identical when bankFeeCents is omitted or 0, and changes when > 0", () => {
      const baseInput = {
        amountCents: "100000",
        paidAt: "2026-12-12",
        scopeKey: "company:company-a",
        expectedRegistrationId: "reg-1",
        openingTreatment: "not_included" as const,
        openingReason: "期初后实付",
        openingEvidence: "网银回单-1",
        sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "100000" }]
      };
      const hashOmitted = registeredPaymentFingerprint("pay-1", "u-1", baseInput as never);
      const hashZero = registeredPaymentFingerprint("pay-1", "u-1", { ...baseInput, bankFeeCents: "0" } as never);
      const hashWithFee = registeredPaymentFingerprint("pay-1", "u-1", { ...baseInput, bankFeeCents: "1500" } as never);

      expect(hashZero).toBe(hashOmitted);
      expect(hashWithFee).not.toBe(hashOmitted);
    });

    it("enforces public_cash ban and joint primary + bankFee balance check in prepareRegisteredFunding", async () => {
      const buildTx = (account: ReturnType<typeof makeAccount>, balanceYuan: string) => {
        const current = {
          ...makeCurrentRegistration(balanceYuan, "reg-1", account.id),
          sources: [
            {
              id: "batch-1",
              registrationId: "reg-1",
              lineNo: 1,
              previousSourceBatchId: null,
              sourceStatus: "known",
              sourceName: "项目回款",
              projectStatus: "project",
              projectId: "proj-1",
              amountYuan: new Prisma.Decimal(balanceYuan)
            }
          ]
        };
        return {
          ...roleMocks("finance_staff", "cashier-1"),
          $queryRaw: jest.fn().mockResolvedValue([{ projectId: "proj-1", effectiveDate: new Date("2026-01-01T00:00:00.000Z") }]),
          paymentRequest: {
            findUnique: jest.fn().mockResolvedValue({
              id: "pay-1",
              projectId: "proj-1",
              contractId: "con-1",
              contractVersionId: "cv-1",
              sourceType: "settlement",
              paymentSubjectType: "our_company",
              status: "approved_pending_payment",
              paidAmountCents: 0n,
              approvedAmountCents: 100000n,
              requestedAmountCents: 100000n
            })
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              id: "cv-1",
              contractId: "con-1",
              signingSubjectType: "our_company"
            })
          },
          paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
          approvalInstance: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "apr-1",
                businessType: "payment_request",
                businessId: "pay-1",
                flowType: "payment.approve",
                status: "approved",
                createdAt: new Date("2026-12-10T00:00:00.000Z")
              }
            ])
          },
          registeredFundAccount: {
            findUnique: jest.fn().mockResolvedValue(account),
            updateMany: jest.fn().mockResolvedValue({ count: 1 })
          },
          companyEntity: { findUnique: jest.fn().mockResolvedValue(account.company) },
          fundAccountBalanceRegistration: {
            findFirst: jest.fn().mockResolvedValue(current),
            findMany: jest.fn().mockResolvedValue([])
          },
          fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue(current.sources) },
          registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
          registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
          registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) }
        };
      };

      const payment = {
        id: "pay-1",
        projectId: "proj-1",
        companyEntityIdSnapshot: "company-a",
        companyEntityNameSnapshot: "甲公司",
        companyEntityCreditCodeSnapshot: null
      };

      // Rejects public_cash with bankFeeCents > 0
      await expect(
        prepareRegisteredFunding(
          buildTx(makeAccount("public_cash", "acc-cash"), "1000.0000") as never,
          "cashier-1",
          payment,
          {
            amountCents: "50000",
            paidAt: "2026-12-12",
            scopeKey: "public_cash",
            expectedRegistrationId: "reg-1",
            openingTreatment: "not_included",
            openingReason: "期初后",
            openingEvidence: "回单",
            sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "50000" }],
            bankFeeCents: "1500"
          } as never,
          1n
        )
      ).rejects.toThrow(BadRequestException);

      // Joint balance check: available 1000.00, primary 995.00 + fee 10.00 = 1005.00 -> ConflictException
      await expect(
        prepareRegisteredFunding(
          buildTx(makeAccount("company", "acc-co-a"), "1000.0000") as never,
          "cashier-1",
          payment,
          {
            amountCents: "99500",
            paidAt: "2026-12-12",
            scopeKey: "company:company-a",
            expectedRegistrationId: "reg-1",
            openingTreatment: "not_included",
            openingReason: "期初后",
            openingEvidence: "回单",
            sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "99500" }],
            bankFeeCents: "1000"
          } as never,
          1n
        )
      ).rejects.toThrow(/随单银行手续费/);

      // Joint balance check passes when available 1000.00 >= primary 990.00 + fee 10.00
      const prepared = await prepareRegisteredFunding(
        buildTx(makeAccount("company", "acc-co-a"), "1000.0000") as never,
        "cashier-1",
        payment,
        {
          amountCents: "99000",
          paidAt: "2026-12-12",
          scopeKey: "company:company-a",
          expectedRegistrationId: "reg-1",
          openingTreatment: "not_included",
          openingReason: "期初后",
          openingEvidence: "回单",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "99000" }],
          bankFeeCents: "1000"
        } as never,
        1n
      );
      expect(prepared.bankFeeCents).toBe(1000n);
    });

    it("keeps PaymentRefundService strictly decoupled from BankFeeRegistration (refunds never auto-reverse bank fees)", () => {
      const prisma = { $transaction: jest.fn() };
      const audit = { record: jest.fn() };
      const refundService = new PaymentRefundService(prisma as never, audit as never);
      expect(refundService).toBeDefined();
      expect(Object.values(refundService as unknown as Record<string, unknown>).some((v) => v instanceof BankFeeService)).toBe(false);
    });
  });

  describe("Chain 2: Operational payment (single, whole-batch, employee loan) lineage & callback", () => {
    function buildOperationalTx(balanceYuan = "1000.0000") {
      const account = makeAccount("company", "acc-co-a");
      const current = makeCurrentRegistration(balanceYuan, "reg-1", account.id);
      const createdRegistrations: Array<Record<string, unknown>> = [];
      const createdBatches: Array<Record<string, unknown>> = [];
      let regSeq = 1;
      const tx = {
        ...roleMocks("finance_staff", "cashier-1"),
        $queryRaw: jest.fn().mockResolvedValue([{ id: account.id }]),
        $executeRaw: jest.fn().mockResolvedValue(1),
        registeredFundAccount: {
          findUnique: jest.fn().mockResolvedValue(account),
          update: jest.fn().mockResolvedValue({ ...account, writeRevision: 2 })
        },
        companyEntity: { findUnique: jest.fn().mockResolvedValue(account.company) },
        fundAccountBalanceRegistration: {
          findFirst: jest.fn().mockResolvedValue(current),
          findFirstOrThrow: jest.fn().mockResolvedValue(current),
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            regSeq += 1;
            const row = { id: `reg-op-${regSeq}`, ...data };
            createdRegistrations.push(row);
            return row;
          })
        },
        fundAccountSourceBatch: {
          findMany: jest.fn().mockResolvedValue(current.sources),
          createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
            createdBatches.push(...data);
            return { count: data.length };
          })
        },
        registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
        registeredOperationalPayment: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "rop-1", ...data }))
        },
        registeredOperationalPaymentAllocation: {
          createMany: jest.fn().mockResolvedValue({ count: 1 })
        }
      };
      return { tx, createdRegistrations, createdBatches };
    }

    it("passes remapped sourceBatchIdMap to onSettled for single operational payment without changing return shape", async () => {
      const { tx, createdBatches } = buildOperationalTx("1000.0000");
      const settled = jest.fn();

      const result = await appendRegisteredOperationalPayment(tx as never, {
        sourceType: "expense_claim_payment_execution",
        executionId: "exec-1",
        actorUserId: "cashier-1",
        projectId: null,
        originalDebtorCompanyId: "company-a",
        amountCents: 20000n,
        paidAt: new Date("2026-12-12T00:00:00.000Z"),
        funding: {
          scopeKey: "company:company-a",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "20000" }]
        },
        onSettled: settled
      });

      expect(result).toEqual({
        actualPayerCompanyId: "company-a",
        relationshipEntryId: null
      });
      expect(createdBatches).toHaveLength(1);
      const newBatchId = String(createdBatches[0].id);
      expect(settled).toHaveBeenCalledTimes(1);
      const meta = settled.mock.calls[0][0] as {
        accountId: string;
        registrationId: string | null;
        sourceBatchIdMap: Map<string, string>;
      };
      expect(meta.accountId).toBe("acc-co-a");
      expect(meta.registrationId).toBe("reg-op-2");
      expect(meta.sourceBatchIdMap.get("batch-1")).toBe(newBatchId);
    });

    it("invokes onSettled exactly once for whole-batch operational payment (1 fee for N claims)", async () => {
      const { tx, createdBatches } = buildOperationalTx("1000.0000");
      const settled = jest.fn();

      const results = await appendRegisteredOperationalPaymentBatch(tx as never, {
        actorUserId: "cashier-1",
        paidAt: new Date("2026-12-12T00:00:00.000Z"),
        scopeKey: "company:company-a",
        expectedRegistrationId: "reg-1",
        items: [
          {
            executionId: "exec-a",
            projectId: null,
            originalDebtorCompanyId: "company-a",
            amountCents: 10000n,
            sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "10000" }]
          },
          {
            executionId: "exec-b",
            projectId: null,
            originalDebtorCompanyId: "company-a",
            amountCents: 15000n,
            sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "15000" }]
          }
        ],
        onSettled: settled
      });

      expect(results.size).toBe(2);
      expect(settled).toHaveBeenCalledTimes(1);
      const meta = settled.mock.calls[0][0] as {
        accountId: string;
        finalRegistrationId: string | null;
        sourceBatchIdMap: Map<string, string>;
      };
      expect(meta.accountId).toBe("acc-co-a");
      expect(meta.finalRegistrationId).toBe("reg-op-3");
      // batch-1 mapped transitively through 2 chained registrations to final batch UUID
      const finalBatchId = String(createdBatches[createdBatches.length - 1].id);
      expect(meta.sourceBatchIdMap.get("batch-1")).toBe(finalBatchId);
    });

    it("returns sourceBatchIdMap from debitFundAccountForLoanDisbursement while keeping principal debit exact", async () => {
      const { tx, createdRegistrations, createdBatches } = buildOperationalTx("1000.0000");
      const res = await debitFundAccountForLoanDisbursement(tx as never, {
        claimId: "loan-1",
        claimCode: "JK-001",
        projectId: null,
        expectedChannel: "company",
        amountCents: 30000n,
        paidAt: new Date("2026-12-12T00:00:00.000Z"),
        actorUserId: "cashier-1",
        actorRoles: ["finance_staff"],
        actorGlobalRoles: ["finance_staff"],
        funding: {
          scopeKey: "company:company-a",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "30000" }]
        }
      });

      expect(res.registrationId).toBe(String(createdRegistrations[0].id));
      expect(String(createdRegistrations[0].balanceYuan)).toBe("700");
      expect(res.sourceBatchIdMap?.get("batch-1")).toBe(String(createdBatches[0].id));
    });
  });

  describe("Chain 3: FundAccountTransferService (company -> public_cash attached fee)", () => {
    function buildTransferService(options: { sourceKind: "company" | "public_cash" }) {
      const source = makeAccount(options.sourceKind, options.sourceKind === "company" ? "acc-co-a" : "acc-cash");
      const destination = makeAccount(
        options.sourceKind === "company" ? "public_cash" : "company",
        options.sourceKind === "company" ? "acc-cash" : "acc-co-a"
      );
      const sourceCurrent = makeCurrentRegistration("1000.0000", "reg-src-1", source.id);
      const destCurrent = makeCurrentRegistration("500.0000", "reg-dst-1", destination.id);
      const createdTransfers: Array<Record<string, unknown>> = [];
      const tx = {
        ...roleMocks(options.sourceKind === "company" ? "finance_staff" : "comprehensive_director", "cashier-1"),
        $queryRaw: jest.fn().mockResolvedValue([{ id: source.id }, { id: destination.id }]),
        $executeRaw: jest.fn().mockResolvedValue(1),
        registeredFundAccount: {
          findUnique: jest.fn(async ({ where }: { where: { scopeKey: string } }) =>
            where.scopeKey === source.scopeKey ? source : destination
          ),
          update: jest.fn().mockResolvedValue({ ...source, writeRevision: 2 })
        },
        companyEntity: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        registeredFundTransferCommandReceipt: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({})
        },
        fundAccountBalanceRegistration: {
          findFirst: jest.fn(async ({ where }: { where: { accountId: string } }) =>
            where.accountId === source.id ? sourceCurrent : destCurrent
          ),
          findMany: jest.fn().mockResolvedValue([])
        },
        fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue(sourceCurrent.sources) },
        registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransfer: {
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            const row = { id: "tr-1", revision: 1, ...data };
            createdTransfers.push(row);
            return row;
          })
        },
        registeredFundTransferAction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({})
        }
      };
      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx))
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const bankFees = { recordAttachedInTransaction: jest.fn().mockResolvedValue({ id: "bf-tr-1" }) };
      const service = new FundAccountTransferService(prisma as never, audit as never, undefined, bankFees as never);
      return { service, bankFees, createdTransfers };
    }

    it("rejects bankFeeCents > 0 on public_cash -> company transfer before opening transaction", async () => {
      const { service, bankFees } = buildTransferService({ sourceKind: "public_cash" });
      await expect(
        service.register("cashier-1", {
          sourceScopeKey: "public_cash",
          destinationScopeKey: "company:company-a",
          expectedRegistrationId: "reg-src-1",
          transferredOn: "2026-12-12",
          evidenceReference: "回单-1",
          idempotencyKey: "k-1",
          lines: [{ sourceBatchId: "batch-1", amountYuan: "100.00" }],
          bankFeeCents: "500"
        })
      ).rejects.toThrow(BadRequestException);
      expect(bankFees.recordAttachedInTransaction).not.toHaveBeenCalled();
    });

    it("skips bankFees cleanly when bankFeeCents is omitted or 0", async () => {
      const { service, bankFees } = buildTransferService({ sourceKind: "company" });
      await service.register("cashier-1", {
        sourceScopeKey: "company:company-a",
        destinationScopeKey: "public_cash",
        expectedRegistrationId: "reg-src-1",
        transferredOn: "2026-12-12",
        evidenceReference: "回单-2",
        idempotencyKey: "k-2",
        lines: [{ sourceBatchId: "batch-1", amountYuan: "200.00" }]
      });
      expect(bankFees.recordAttachedInTransaction).not.toHaveBeenCalled();
    });

    it("records attached bank fee on company -> public_cash transfer without altering destination transfer principal", async () => {
      const { service, bankFees, createdTransfers } = buildTransferService({ sourceKind: "company" });
      await service.register("cashier-1", {
        sourceScopeKey: "company:company-a",
        destinationScopeKey: "public_cash",
        expectedRegistrationId: "reg-src-1",
        transferredOn: "2026-12-12",
        evidenceReference: "回单-3",
        idempotencyKey: "k-3",
        lines: [{ sourceBatchId: "batch-1", amountYuan: "200.00" }],
        bankFeeCents: "1500"
      });
      expect(createdTransfers).toHaveLength(1);
      expect(createdTransfers[0].amountYuan).toBe("200.0000");
      expect(bankFees.recordAttachedInTransaction).toHaveBeenCalledTimes(1);
      expect(bankFees.recordAttachedInTransaction).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          accountId: "acc-co-a",
          expectedRegistrationId: "reg-src-1",
          bankFeeCents: 1500n,
          sourceBusinessType: "fund_account_transfer",
          sourceBusinessId: "tr-1",
          preferredSourceBatchIds: ["batch-1"]
        })
      );
    });
  });

  describe("Chain 4: FundPrincipalReturnService.pay attached bank fee", () => {
    it("rejects bankFeeCents > 0 on public_cash principal return", async () => {
      const prisma = { $transaction: jest.fn() };
      const bankFees = { recordAttachedInTransaction: jest.fn() };
      const service = new FundPrincipalReturnService(prisma as never, {} as never, {} as never, undefined, bankFees as never);

      await expect(
        service.pay("cashier-1", "app-1", {
          expectedRevision: 1,
          scopeKey: "public_cash",
          expectedRegistrationId: "reg-1",
          paidOn: "2026-12-12",
          amountYuan: "100.00",
          evidenceReference: "还本回单-1",
          confirmationPassword: "Password123!",
          idempotencyKey: "k-pr-1",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountYuan: "100.00" }],
          bankFeeCents: "500"
        })
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(bankFees.recordAttachedInTransaction).not.toHaveBeenCalled();
    });
  });

  describe("Chain 5: OfflinePaidBackfillService & BankFeeService.reverseAttachedInTransaction", () => {
    it("skips idempotently when reverseAttachedInTransaction has skipIfAlreadyReversed=true and fee is already reversed", async () => {
      const reversedRow = {
        id: "bf-1",
        code: "SXF-001",
        status: "reversed",
        entryMode: "attached_to_payment",
        feeType: "remittance_fee",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        companyEntityId: "company-a",
        accountNameSnapshot: "甲公司",
        amountCents: 1500n,
        occurredOn: "2026-12-12",
        registrationId: "reg-bf-1",
        reversalRegistrationId: "reg-bf-rev-1",
        sourceBusinessType: "offline_paid_backfill",
        sourceBusinessId: "ob-1"
      };
      const tx = {
        ...roleMocks("finance_director", "director-1"),
        bankFeeRegistration: {
          findUnique: jest.fn().mockResolvedValue({ id: "bf-1" }),
          findUniqueOrThrow: jest.fn().mockResolvedValue(reversedRow)
        },
        $queryRaw: jest.fn().mockResolvedValue([reversedRow])
      };
      const companyRoles = {
        resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_director"])
      };
      const service = new BankFeeService(
        {} as never,
        {} as never,
        {} as never,
        companyRoles as never
      );
      const result = await service.reverseAttachedInTransaction(tx as never, {
        sourceBusinessType: "offline_paid_backfill",
        sourceBusinessId: "ob-1",
        actorId: "director-1",
        reason: "随线下已付补录冲销自动冲销",
        idempotencyKey: "k-rev-skip",
        skipIfAlreadyReversed: true
      });
      expect(result).toEqual(reversedRow);
    });

    it("propagates cross-correction block when OfflinePaidBackfillService.reverse cascades reverseAttachedInTransaction", async () => {
      const record = {
        id: "ob-1",
        code: "XXBL-001",
        status: "confirmed",
        revision: 1,
        businessType: "expense_reimbursement",
        openingTreatment: "post_opening_deduct",
        accountId: "acc-co-a",
        accountKind: "company",
        companyEntityId: "company-a",
        projectId: null,
        paidAmountCents: 50000n,
        paidOn: "2026-12-12",
        paymentRegistrationId: "reg-ob-1",
        reversalRegistrationId: null,
        allocations: [{ sourceBatchId: "batch-1", amountCents: 50000n }],
        plannedSourceAllocations: {
          allocations: [{ sourceBatchId: "batch-1", amountCents: "50000" }],
          bankFeeCents: "1500"
        }
      };
      const account = makeAccount("company", "acc-co-a");
      const current = makeCurrentRegistration("500.0000", "reg-ob-1", account.id);
      const tx = {
        ...roleMocks("finance_director", "director-1"),
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ id: "ob-1" }])
          .mockResolvedValueOnce([{ id: account.id }])
          .mockResolvedValueOnce([]),
        $executeRaw: jest.fn().mockResolvedValue(1),
        offlinePaidBackfillRecord: {
          findUnique: jest.fn().mockResolvedValue(record),
          update: jest.fn().mockResolvedValue({ ...record, status: "reversed" })
        },
        offlinePaidBackfillSourceAllocation: {
          findMany: jest.fn().mockResolvedValue([{ sourceBatchId: "batch-1", amountCents: 50000n }])
        },
        offlinePaidBackfillLoanOffset: {
          count: jest.fn().mockResolvedValue(0)
        },
        registeredFundAccount: {
          findUnique: jest.fn().mockResolvedValue(account),
          update: jest.fn().mockResolvedValue({ ...account, writeRevision: 2 })
        },
        fundAccountBalanceRegistration: {
          findFirst: jest.fn(({ where }: { where?: { kind?: string } } = {}) =>
            Promise.resolve(where?.kind === "correction" ? null : current)
          ),
          findMany: jest.fn().mockResolvedValue([current]),
          create: jest.fn().mockResolvedValue({ id: "reg-ob-rev-1" })
        },
        fundAccountSourceBatch: {
          findMany: jest.fn().mockResolvedValue(current.sources),
          createMany: jest.fn().mockResolvedValue({ count: 1 })
        },
        registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
        auditLog: { create: jest.fn().mockResolvedValue({}) }
      };
      const prisma = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "director-1", isActive: true, passwordHash: "h" }) },
        $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx))
      };
      const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const bankFees = {
        reverseAttachedInTransaction: jest
          .fn()
          .mockRejectedValue(new ConflictException(BANK_FEE_CORRECTION_BLOCKED_MESSAGE))
      };

      const service = new OfflinePaidBackfillService(
        prisma as never,
        auth as never,
        audit as never,
        {} as never,
        undefined,
        bankFees as never
      );

      await expect(
        service.reverse("director-1", "ob-1", {
          reason: "误录冲销",
          idempotencyKey: "k-rev-ob-1",
          confirmationPassword: "ValidPassword123!"
        })
      ).rejects.toThrow(BANK_FEE_CORRECTION_BLOCKED_MESSAGE);
      expect(bankFees.reverseAttachedInTransaction).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          sourceBusinessType: "offline_paid_backfill",
          sourceBusinessId: "ob-1",
          expectedRegistrationId: "reg-ob-rev-1",
          skipIfAlreadyReversed: true
        })
      );
    });
  });
});
