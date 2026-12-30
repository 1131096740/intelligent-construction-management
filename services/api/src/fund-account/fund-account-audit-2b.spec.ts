import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { ContractLegacyDebtOffsetService } from "./contract-legacy-debt-offset.service";
import { FundAccountAdvanceService } from "./fund-account-advance.service";
import { buildFundAccountHistoryDetails } from "./fund-account-history-details";
import { FundAccountService } from "./fund-account.service";
import { fundBalanceWitnessFields, signFundBalanceWitness } from "./fund-balance-witness-signing";
import { FundPrincipalReturnService } from "./fund-principal-return.service";

const D = (v: string) => new Prisma.Decimal(v);

describe("PR-2B Fund Account, Legacy Debt Offset, History Details & Principal Return regressions", () => {
  it("FundAccountAdvanceService allows reversing advance when prior return application was abandoned/draft, and blocks when confirmed backfill + bilateral exceeds remaining principal", async () => {
    const baseAdvance = {
      id: "adv-1",
      code: "DZ-1",
      status: "confirmed",
      reversedAt: null,
      openingTreatment: "included_in_opening",
      accountId: "acc-1",
      projectId: "proj-1",
      contributorKind: "person",
      contributorId: null,
      contributorKey: "person:王五",
      contributorNameSnapshot: "王五",
      amountYuan: D("600.0000"),
      historicalRepaymentStatus: "unrepaid",
      historicalRepaidYuan: D("0.0000"),
      receivedOn: "2026-10-01",
      createdAt: new Date("2026-10-01T00:00:00Z"),
      companyOwned: null,
      registration: null,
      sourceBatchId: null,
      account: { id: "acc-1", kind: "company", scopeKey: "company:co-a", company: { name: "甲公司" }, publicCashCustody: null },
      project: { id: "proj-1", name: "一号项目" }
    };
    const otherAdvance = { ...baseAdvance, id: "adv-2", code: "DZ-2", amountYuan: D("400.0000") };

    // Case 1: abandoned return application must NOT block reversal
    const findFirstWhereCaptured: unknown[] = [];
    const txAbandoned = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      registeredFundAdvanceReceipt: {
        findUnique: jest.fn().mockImplementation(async ({ where }) =>
          where.reversalIdempotencyKey ? null : baseAdvance
        ),
        findMany: jest.fn().mockResolvedValue([baseAdvance]),
        update: jest.fn().mockImplementation(async ({ data }) => ({ ...baseAdvance, ...data }))
      },
      registeredPrincipalReturnApplication: {
        findFirst: jest.fn().mockImplementation(async ({ where }) => {
          findFirstWhereCaptured.push(where);
          return null;
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "adv-1" }])
    };
    const advService1 = new FundAccountAdvanceService(
      { $transaction: jest.fn(async (fn: (client: typeof txAbandoned) => unknown) => fn(txAbandoned)) } as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );
    const reversed = await advService1.reverse("u-fd", "adv-1", {
      reason: "测试冲销",
      confirmationPassword: "ok",
      idempotencyKey: "11111111-1111-4111-8111-111111111201"
    });
    expect(reversed.status).toBe("reversed");
    expect((findFirstWhereCaptured[0] as { status: { notIn: string[] } }).status.notIn).toEqual(
      expect.arrayContaining(["rejected", "withdrawn", "abandoned", "draft"])
    );

    // Case 2: principal 1000 (adv-1=600, adv-2=400), backfill=500, bilateral=400 -> reversing adv-1 leaves 400 < 900 -> MUST throw 409!
    const txCap = {
      ...txAbandoned,
      registeredFundAdvanceReceipt: {
        findUnique: jest.fn().mockImplementation(async ({ where }) =>
          where.reversalIdempotencyKey ? null : baseAdvance
        ),
        findMany: jest.fn().mockResolvedValue([baseAdvance, otherAdvance]),
        update: jest.fn()
      },
      principalRepaymentBackfillRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bf-1",
            code: "BL-1",
            status: "confirmed",
            revision: 1,
            contributorKey: "person:王五",
            contributorKind: "person",
            contributorId: null,
            contributorNameSnapshot: "王五",
            amountYuan: D("500.0000"),
            paidOn: "2026-10-05",
            paymentChannel: "company",
            openingTreatment: "included_in_opening",
            accountNameSnapshot: "甲公司",
            externalChannelLabel: null,
            thirdPartyPayeeEnabled: false,
            actualPayeeName: null,
            thirdPartyPayeeBasis: null,
            reversedAt: null,
            createdAt: new Date("2026-10-05T00:00:00Z"),
            confirmedAt: new Date("2026-10-05T01:00:00Z")
          }
        ])
      },
      loanBilateralOffsetRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bo-1",
            code: "BO-1",
            status: "confirmed",
            revision: 1,
            counterpartyKey: "person:王五",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "王五",
            amountYuan: D("400.0000"),
            offsetOn: "2026-10-06",
            reversedAt: null,
            createdAt: new Date("2026-10-06T00:00:00Z"),
            confirmedAt: new Date("2026-10-06T01:00:00Z")
          }
        ])
      }
    };
    const advService2 = new FundAccountAdvanceService(
      { $transaction: jest.fn(async (fn: (client: typeof txCap) => unknown) => fn(txCap)) } as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );
    await expect(
      advService2.reverse("u-fd", "adv-1", {
        reason: "尝试击穿互抵下限",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111202"
      })
    ).rejects.toThrow(ConflictException);
    expect(txCap.registeredFundAdvanceReceipt.update).not.toHaveBeenCalled();
  });

  it("FundAccountService.resubmitCorrectionDraft uses controlled round witness channel without direct approvalInstance.create", async () => {
    const prevKey = process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY;
    const witnessKey = "a".repeat(64);
    process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY = witnessKey;
    try {
      const opening = {
        id: "reg-open",
        accountId: "acc-1",
        version: 1,
        kind: "opening",
        status: "confirmed",
        previousRegistrationId: null,
        approvalInstanceId: null,
        balanceYuan: D("10000.0000"),
        asOfDate: "2026-10-01",
        evidenceReference: "期初",
        reconciliationNote: "期初",
        reason: "期初",
        coveredExecutionIds: [],
        createdByUserId: "u-fin",
        confirmedByUserId: "u-fin",
        confirmedAt: new Date("2026-10-01T00:00:00Z"),
        closedByUserId: null,
        closedAt: null,
        closeReason: null,
        sources: [
          {
            id: "src-open-1",
            registrationId: "reg-open",
            lineNo: 1,
            amountYuan: D("10000.0000"),
            sourceStatus: "known",
            sourceName: "甲方",
            projectStatus: "company_daily",
            projectId: null,
            previousSourceBatchId: null
          }
        ]
      };
      const draft = {
        id: "reg-draft",
        accountId: "acc-1",
        version: 2,
        kind: "correction",
        status: "draft",
        previousRegistrationId: "reg-open",
        approvalInstanceId: null,
        balanceYuan: D("9500.0000"),
        asOfDate: "2026-10-05",
        evidenceReference: "更正回单",
        reconciliationNote: "重提说明",
        reason: "核对差额",
        coveredExecutionIds: [],
        createdByUserId: "u-fin",
        confirmedByUserId: null,
        confirmedAt: null,
        closedByUserId: null,
        closedAt: null,
        closeReason: null,
        sources: [
          {
            id: "src-draft-1",
            registrationId: "reg-draft",
            lineNo: 1,
            amountYuan: D("9500.0000"),
            sourceStatus: "known",
            sourceName: "甲方",
            projectStatus: "company_daily",
            projectId: null,
            previousSourceBatchId: "src-open-1"
          }
        ]
      };
      let createdRegId = "";
      const controlledRoundId = "round-controlled-1";
      const tx = {
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "u-fin", name: "出纳", isActive: true }),
          findMany: jest.fn().mockResolvedValue([{ id: "u-fd", name: "财务主管", isActive: true }])
        },
        userPosition: {
          findMany: jest.fn().mockImplementation(async ({ where }: { where?: { userId?: string } }) => {
            if (where?.userId === "u-fin") {
              return [{ positionId: "pos-fin", projectId: null, position: { key: "finance_staff" } }];
            }
            return [{ userId: "u-fd", positionId: "pos-fd", projectId: null, position: { key: "finance_director" } }];
          })
        },
        position: {
          findMany: jest.fn().mockImplementation(async ({ where }: { where?: { id?: { in?: string[] } } } = {}) => {
            const all = [
              { id: "pos-fin", key: "finance_staff" },
              { id: "pos-fd", key: "finance_director" }
            ];
            const ids = where?.id?.in ?? [];
            return ids.length ? all.filter((p) => ids.includes(p.id)) : all;
          })
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockResolvedValue({ id: "log-1" })
        },
        $queryRaw: jest.fn().mockImplementation(async (sql: Prisma.Sql) => {
          const text = Array.isArray(sql) ? sql.join("?") : (sql.strings?.join("?") ?? sql.sql ?? "");
          if (text.includes('SELECT p."key" FROM "UserPosition"')) {
            return [{ key: "finance_staff" }];
          }
          if (text.includes("jg_fund_balance_correction_witness_key")) return [{ mode: "controlled" }];
          if (text.includes("current_database")) {
            return [{ database: "jg_test", role: "runtime", xid: "123", backend: "456", expires: "9999999999" }];
          }
          if (text.includes("jg.fund_balance_correction_recipient_locks")) {
            const proof = signFundBalanceWitness(witnessKey, [
              "fund_balance_correction_recipient_locks_v1",
              "jg_test",
              "runtime",
              "123",
              "456",
              createdRegId,
              controlledRoundId
            ]);
            return [{ proof }];
          }
          return [{ id: "reg-draft" }];
        }),
        companyEntity: {
          findUnique: jest.fn().mockResolvedValue({ id: "co-a", name: "甲公司", isActive: true })
        },
        registeredPaymentFunding: {
          findMany: jest.fn().mockResolvedValue([])
        },
        registeredFundAccount: {
          findUnique: jest.fn().mockResolvedValue({
            id: "acc-1",
            scopeKey: "company:co-a",
            kind: "company",
            companyEntityId: "co-a",
            writeRevision: 1
          })
        },
        fundAccountBalanceRegistration: {
          findUnique: jest.fn().mockResolvedValue(draft),
          findMany: jest.fn().mockResolvedValue([draft, opening]),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          create: jest.fn().mockImplementation(async ({ data }) => {
            createdRegId = data.id;
            return {
              ...data,
              approvalInstanceId: controlledRoundId,
              confirmedByUserId: null,
              confirmedAt: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null
            };
          })
        },
        fundAccountSourceBatch: {
          create: jest.fn().mockImplementation(async ({ data }) => ({ id: "src-new-1", ...data }))
        },
        approvalInstance: {
          create: jest.fn()
        }
      };

      const service = new FundAccountService(
        { $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)) } as never,
        { confirmPassword: jest.fn() } as never,
        { record: jest.fn().mockResolvedValue(undefined) } as never
      );

      const res = await service.resubmitCorrectionDraft("u-fin", "reg-draft", {});
      expect(tx.approvalInstance.create).not.toHaveBeenCalled();
      expect(tx.fundAccountBalanceRegistration.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "reg-draft", status: "draft" },
          data: expect.objectContaining({ status: "abandoned" })
        })
      );
      expect(res.status).toBe("pending_review");
      expect(res.version).toBe(3);
      expect(res.approvalInstanceId).toBe(controlledRoundId);
      // Verify witness fields helper stays deterministic
      expect(createHash("sha256").update(fundBalanceWitnessFields(["1"])).digest("hex")).toHaveLength(64);
    } finally {
      if (prevKey === undefined) delete process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY;
      else process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY = prevKey;
    }
  });

  it("ContractLegacyDebtOffsetService includes SignedContractSettlement(contractKind='outside_fact') in outside contract cost basis", async () => {
    const service = new ContractLegacyDebtOffsetService(
      {} as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const tx = {
      projectAffiliateContractFact: {
        findUnique: jest.fn().mockResolvedValue({
          id: "aff-fact-1",
          ledgerId: "aff-ledger-1",
          status: "confirmed",
          voidedAt: null
        })
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 100000n, effectDirection: "increase", periodLabel: "第 1 期" }
        ])
      },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ss-dup", number: "第1期", amountYuan: D("1000.0000") }, // duplicate of affiliate settlement -> deduped!
          { id: "ss-new", number: "第2期", amountYuan: D("2500.0000") } // new signed settlement -> included!
        ])
      },
      contractLegacyDebtOffset: { findMany: jest.fn().mockResolvedValue([]) },
      projectCashReturnRegistration: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const computePosition = (service as unknown as {
      computeContractCostPosition: (
        txClient: unknown,
        target: { affiliateContractFactId: string }
      ) => Promise<{ confirmedSettledCents: bigint; remainingOffsettableCents: bigint }>;
    }).computeContractCostPosition.bind(service);

    const position = await computePosition(tx, { affiliateContractFactId: "aff-fact-1" });
    expect(position.confirmedSettledCents).toBe(350000n); // 100000 + 250000 (deduped ss-dup)
    expect(position.remainingOffsettableCents).toBe(350000n);
  });

  it("buildFundAccountHistoryDetails filters reversed expense and voided spot executions from included_in_opening rows", async () => {
    const openingReg = {
      id: "reg-open",
      accountId: "acc-1",
      version: 1,
      kind: "opening",
      status: "confirmed",
      previousRegistrationId: null,
      approvalInstanceId: null,
      balanceYuan: D("10000.0000"),
      asOfDate: "2026-10-01",
      evidenceReference: "期初",
      reconciliationNote: "期初",
      reason: "期初",
      reviewNote: null,
      closeReason: null,
      closedByUserId: null,
      closedAt: null,
      idempotencyKey: "k-open",
      payloadFingerprint: "fp-open",
      transferId: null,
      createdByUserId: "u-1",
      confirmedByUserId: "u-1",
      confirmedAt: new Date("2026-10-01T00:00:00Z"),
      createdAt: new Date("2026-10-01T00:00:00Z"),
      coveredExecutionIds: [],
      sources: []
    };
    const tx = {
      registeredOperationalPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "op-exp-rev",
            accountId: "acc-1",
            registrationId: null,
            openingTreatment: "included_in_opening",
            openingReason: "已含期初",
            openingEvidence: "凭证1",
            projectId: "proj-1",
            originalDebtorCompanyId: "co-a",
            actualPayerCompanyId: "co-a",
            actorUserId: "u-1",
            amountCents: 10000n,
            paidAt: new Date("2026-09-15T00:00:00Z"),
            createdAt: new Date("2026-10-02T00:00:00Z"),
            expenseExecutionId: "exp-rev",
            spotExecutionId: null
          },
          {
            id: "op-spot-void",
            accountId: "acc-1",
            registrationId: null,
            openingTreatment: "included_in_opening",
            openingReason: "已含期初",
            openingEvidence: "凭证2",
            projectId: "proj-1",
            originalDebtorCompanyId: "co-a",
            actualPayerCompanyId: "co-a",
            actorUserId: "u-1",
            amountCents: 20000n,
            paidAt: new Date("2026-09-16T00:00:00Z"),
            createdAt: new Date("2026-10-02T00:00:00Z"),
            expenseExecutionId: null,
            spotExecutionId: "spot-void"
          },
          {
            id: "op-exp-ok",
            accountId: "acc-1",
            registrationId: null,
            openingTreatment: "included_in_opening",
            openingReason: "已含期初",
            openingEvidence: "凭证3",
            projectId: "proj-1",
            originalDebtorCompanyId: "co-a",
            actualPayerCompanyId: "co-a",
            actorUserId: "u-1",
            amountCents: 30000n,
            paidAt: new Date("2026-09-17T00:00:00Z"),
            createdAt: new Date("2026-10-02T00:00:00Z"),
            expenseExecutionId: "exp-ok",
            spotExecutionId: null
          }
        ])
      },
      expenseClaimPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exp-rev", expenseClaimId: "c-1", paymentBatchId: null, amountCents: 10000n, paidAt: new Date("2026-09-15T00:00:00Z"), note: null, recordedByUserId: "u-1", status: "reversed", reversedAt: new Date("2026-10-03T00:00:00Z"), reversalRegistrationId: null, reversalReason: "冲销" },
          { id: "exp-ok", expenseClaimId: "c-2", paymentBatchId: null, amountCents: 30000n, paidAt: new Date("2026-09-17T00:00:00Z"), note: null, recordedByUserId: "u-1", status: "confirmed", reversedAt: null, reversalRegistrationId: null, reversalReason: null }
        ])
      },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spot-void", paymentId: "sp-1", amountCents: 20000n, paidAt: new Date("2026-09-16T00:00:00Z"), executedByUserId: "u-1", voidedAt: new Date("2026-10-04T00:00:00Z") }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-1", code: "BX-1", claimType: "reimbursement", projectId: "proj-1", applicantNameSnapshot: "张三", payeeNameSnapshot: "张三", reason: "报销1" },
          { id: "c-2", code: "BX-2", claimType: "reimbursement", projectId: "proj-1", applicantNameSnapshot: "李四", payeeNameSnapshot: "李四", reason: "报销2" }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          { id: "sp-1", code: "LC-1", procurementId: "proc-1", projectId: "proj-1", payeeNameSnapshot: "供应商", merchantNameSnapshot: "供应商", paymentNote: null, originalDebtorCompanyId: "co-a" }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一号项目" }]) },
      companyEntity: { findMany: jest.fn().mockResolvedValue([{ id: "co-a", name: "甲公司" }]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "经办人" }]) }
    };

    const result = await buildFundAccountHistoryDetails({
      tx: tx as never,
      persisted: [
        {
          id: "acc-1",
          scopeKey: "company:co-a",
          kind: "company",
          companyEntityId: "co-a",
          registrations: [openingReg]
        }
      ],
      scopes: [{ scopeKey: "company:co-a", name: "甲公司", companyEntityId: "co-a", kind: "company", active: true }],
      companies: [{ id: "co-a", name: "甲公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "经办人",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_director"],
      actorUserId: "u-1"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-a") ?? [];
    const opIds = entries.filter((item) => item.entrySource === "operational_payment").map((item) => item.id);
    expect(opIds).toEqual(["op-opening:op-exp-ok"]);
  });

  it("FundPrincipalReturnService.list separates pure totalBackfillRepaidYuan from totalBilateralOffsetYuan", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      registeredFundAdvanceReceipt: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "adv-1",
            code: "DZ-1",
            status: "confirmed",
            reversedAt: null,
            openingTreatment: "included_in_opening",
            contributorKind: "person",
            contributorId: null,
            contributorKey: "person:张三",
            contributorNameSnapshot: "张三",
            amountYuan: D("100000.0000"),
            historicalRepaymentStatus: "unrepaid",
            historicalRepaidYuan: D("0.0000"),
            receivedOn: "2026-10-01",
            createdAt: new Date("2026-10-01T00:00:00Z"),
            projectId: null,
            accountId: "acc-1",
            companyOwned: null,
            project: null,
            account: { id: "acc-1", kind: "company", scopeKey: "company:co-a", company: { name: "甲公司" } }
          }
        ])
      },
      registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentProjectAdvanceAdjustment: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
      principalRepaymentBackfillRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bf-1",
            code: "BL-1",
            status: "confirmed",
            revision: 1,
            contributorKey: "person:张三",
            contributorKind: "person",
            contributorId: null,
            contributorNameSnapshot: "张三",
            amountYuan: D("10000.0000"),
            paidOn: "2026-11-01",
            paymentChannel: "company",
            openingTreatment: "included_in_opening",
            accountNameSnapshot: "甲公司",
            externalChannelLabel: null,
            thirdPartyPayeeEnabled: false,
            actualPayeeName: null,
            thirdPartyPayeeBasis: null,
            reversedAt: null,
            createdAt: new Date("2026-11-01T00:00:00Z"),
            confirmedAt: new Date("2026-11-01T01:00:00Z")
          }
        ])
      },
      loanBilateralOffsetRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bo-1",
            code: "JKHD-1",
            status: "confirmed",
            revision: 1,
            counterpartyKey: "person:张三",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "张三",
            amountYuan: D("20000.0000"),
            offsetOn: "2026-11-05",
            reversedAt: null,
            createdAt: new Date("2026-11-05T00:00:00Z"),
            confirmedAt: new Date("2026-11-05T01:00:00Z")
          }
        ])
      },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) },
      publicCashCustody: { findFirst: jest.fn().mockResolvedValue(null) }
    };

    const service = new FundPrincipalReturnService(
      { $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)) } as never,
      { visibleProjectIdsInTransaction: jest.fn().mockResolvedValue([]) } as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const res = await service.list("u-fd");
    const zhang = res.contributorSummaries?.find((c) => c.contributorKey === "person:张三");
    expect(zhang).toBeDefined();
    expect(zhang?.totalBackfillRepaidYuan).toBe("10000.0000"); // pure backfill ONLY (not 30000!)
    expect(zhang?.totalBilateralOffsetYuan).toBe("20000.0000"); // bilateral offset ONLY
    expect(zhang?.netRemainingPrincipalYuan).toBe("70000.0000"); // 100000 - 10000 - 20000
  });
});
