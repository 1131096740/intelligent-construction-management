import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { SIX_STATE_REVIEW_STATUSES } from "../common/six-state-review-lifecycle";
import * as rollingLedger from "./outbound-loan-rolling-ledger";
import * as inboundRollingLedger from "./inbound-bilateral-rolling-ledger";
import {
  OUTBOUND_LOAN_FIVE_STATE_LIST,
  OUTBOUND_LOAN_SIX_STATE_LIST
} from "./outbound-loan.dto";
import { OutboundLoanService } from "./outbound-loan.service";
import { OutboundLoanRepaymentService } from "./outbound-loan-repayment.service";
import { LoanBilateralOffsetService } from "./loan-bilateral-offset.service";
import { OutboundLoanController } from "./outbound-loan.controller";
import { OutboundLoanRepaymentController } from "./outbound-loan-repayment.controller";
import { LoanBilateralOffsetController } from "./loan-bilateral-offset.controller";

function makeBackfillRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "bf-1",
    code: "CJBL20261223-001",
    entryMode: "backfill",
    status: "pending_review",
    revision: 1,
    counterpartyKey: "person:张三",
    borrowerKind: "person",
    borrowerNameSnapshot: "张三",
    borrowerBusinessPartyId: null,
    borrowerUserId: null,
    projectId: null,
    projectNameSnapshot: null,
    borrowerBusinessParty: null,
    borrowerUser: null,
    project: null,
    account: {
      id: "acc-1",
      scopeKey: "company:co-1",
      kind: "company",
      companyEntityId: "co-1",
      company: { id: "co-1", name: "一分公司", isActive: true },
      publicCashCustody: null
    },
    companyEntity: { id: "co-1", name: "一分公司" },
    amountYuan: new Prisma.Decimal("50000.0000"),
    disbursedYuan: new Prisma.Decimal("0.0000"),
    expectedRepayOn: "2027-06-30",
    preferredFundingChannel: null,
    reason: "历史项目借支",
    interestNote: null,
    note: null,
    evidenceFileId: null,
    evidenceFile: null,
    approvalInstanceId: null,
    approvalInstance: null,
    approvedAt: null,
    rejectedAt: null,
    withdrawnAt: null,
    disbursedOn: "2026-12-15",
    fundingChannel: "company",
    openingTreatment: "post_opening_deduct",
    anchorAsOfDate: "2026-12-10",
    accountId: "acc-1",
    scopeKey: "company:co-1",
    accountNameSnapshot: "一分公司",
    companyEntityId: "co-1",
    externalChannelLabel: null,
    evidenceReference: "银行回单 BH-001",
    custodianUserId: null,
    registrationId: null,
    registration: null,
    confirmedAt: null,
    confirmedByUserId: null,
    confirmedBy: null,
    reviewNote: null,
    returnedAt: null,
    returnedByUserId: null,
    returnedBy: null,
    returnReason: null,
    cancelledAt: null,
    cancelledByUserId: null,
    cancelledBy: null,
    cancelReason: null,
    reversedAt: null,
    reversedByUserId: null,
    reversedBy: null,
    reversalReason: null,
    reversalRegistrationId: null,
    reversalRegistration: null,
    reversalIdempotencyKey: null,
    createdByUserId: "cashier-1",
    createdBy: { id: "cashier-1", name: "出纳甲" },
    idempotencyKey: "idem-bf-1",
    payloadFingerprint: "fp-bf-1",
    createdAt: new Date("2026-12-23T01:00:00Z"),
    updatedAt: new Date("2026-12-23T01:00:00Z"),
    backfillAllocations: [] as Array<Record<string, unknown>>,
    disbursements: [],
    ...overrides
  };
}

function createBackfillHarness(initialRow = makeBackfillRow()) {
  let row = { ...initialRow };
  let allocations: Array<Record<string, unknown>> = [...(initialRow.backfillAllocations ?? [])];
  const auditLogs: Array<Record<string, unknown>> = [];

  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true,
        name: where.id === "cashier-1" ? "出纳甲" : "其他人员"
      }))
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId?: string } }) => {
        if (where?.userId === "cashier-1" || where?.userId === "cashier-2") {
          return [{ positionId: "pos-fs" }];
        }
        return [{ positionId: "pos-fd" }];
      })
    },
    position: {
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const all = [
          { id: "pos-fs", key: "finance_staff" },
          { id: "pos-fd", key: "finance_director" }
        ];
        const ids = where?.id?.in;
        return ids?.length ? all.filter((p) => ids.includes(p.id)) : all;
      })
    },
    companyEntity: { findFirst: jest.fn().mockResolvedValue(null) },
    registeredFundAccount: {
      findUnique: jest.fn(async () => ({
        id: "acc-1",
        scopeKey: "company:co-1",
        kind: "company",
        companyEntityId: "co-1",
        company: { id: "co-1", name: "一分公司", isActive: true },
        publicCashCustody: null
      })),
      findMany: jest.fn(async () => [
        {
          id: "acc-1",
          scopeKey: "company:co-1",
          kind: "company",
          companyEntityId: "co-1",
          publicCashCustody: null
        }
      ])
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn(async ({ where }: { where?: { status?: string } }) => {
        if (where?.status === "pending_review") return null;
        return {
          id: "reg-1",
          accountId: "acc-1",
          version: 2,
          status: "confirmed",
          asOfDate: "2026-12-10",
          balanceYuan: new Prisma.Decimal("200000.0000"),
          sources: [
            {
              id: "batch-1",
              lineNo: 1,
              sourceStatus: "known",
              sourceName: "自有统筹",
              projectStatus: "pending",
              projectId: null,
              amountYuan: new Prisma.Decimal("120000.0000")
            },
            {
              id: "batch-2",
              lineNo: 2,
              sourceStatus: "known",
              sourceName: "备用金池",
              projectStatus: "pending",
              projectId: null,
              amountYuan: new Prisma.Decimal("80000.0000")
            }
          ]
        };
      }),
      findMany: jest.fn().mockResolvedValue([{ id: "reg-1" }]),
      aggregate: jest.fn().mockResolvedValue({ _max: { version: null } })
    },
    registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
    fundAccountSourceBatch: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
    fundAccountBalanceRegistrationSource: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoan: {
      findUnique: jest.fn(async ({ where }: { where?: { reversalIdempotencyKey?: string } } = {}) =>
        where?.reversalIdempotencyKey ? null : { ...row, backfillAllocations: allocations }
      ),
      findUniqueOrThrow: jest.fn(async () => ({ ...row, backfillAllocations: allocations })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        row = {
          ...row,
          ...data,
          ...(typeof data.amountYuan === "string"
            ? { amountYuan: new Prisma.Decimal(data.amountYuan) }
            : {})
        };
        return row;
      }),
      findMany: jest.fn().mockResolvedValue([])
    },
    outboundLoanBackfillSourceAllocation: {
      deleteMany: jest.fn(async () => {
        const count = allocations.length;
        allocations = [];
        return { count };
      }),
      createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        allocations = data.map((d) => ({
          ...d,
          amountYuan: new Prisma.Decimal(String(d.amountYuan)),
          sourceBatch: null
        }));
        return { count: data.length };
      })
    },
    outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
    loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
    bankFeeRegistration: { findMany: jest.fn().mockResolvedValue([]) }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  };
  const auth = { confirmPassword: jest.fn() };
  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };

  const reviewNotifications = {
    queuePendingReview: jest.fn().mockResolvedValue(true),
    queueReturned: jest.fn().mockResolvedValue(true),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };
  const service = new OutboundLoanService(
    prisma as never,
    auth as never,
    audit as never,
    undefined,
    undefined,
    reviewNotifications as never
  );
  return { service, tx, auditLogs, reviewNotifications, getRow: () => row, getAllocations: () => allocations };
}

function makeRepaymentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "repay-1",
    code: "CJHK20261223-001",
    status: "pending_review",
    revision: 1,
    counterpartyKey: "person:张三",
    borrowerKind: "person",
    borrowerNameSnapshot: "张三",
    borrowerBusinessPartyId: null,
    borrowerUserId: null,
    projectId: null,
    projectNameSnapshot: null,
    borrowerBusinessParty: null,
    borrowerUser: null,
    project: null,
    account: null,
    companyEntity: null,
    amountYuan: new Prisma.Decimal("15000.0000"),
    receivedOn: "2026-12-08",
    receiptChannel: "external_channel",
    openingTreatment: "included_in_opening",
    anchorAsOfDate: null,
    accountId: null,
    scopeKey: null,
    accountNameSnapshot: null,
    companyEntityId: null,
    externalChannelLabel: "老现金手工账",
    thirdPartyPayerEnabled: false,
    actualPayerName: null,
    thirdPartyPayerBasis: null,
    evidenceReference: "收款凭据 R-001",
    evidenceFileId: null,
    evidenceFile: null,
    note: null,
    custodianUserId: null,
    registrationId: null,
    registration: null,
    sourceBatchId: null,
    reversalRegistrationId: null,
    reversalRegistration: null,
    reversalIdempotencyKey: null,
    createdByUserId: "cashier-1",
    createdBy: { id: "cashier-1", name: "出纳甲" },
    confirmedAt: null,
    confirmedByUserId: null,
    confirmedBy: null,
    reviewNote: null,
    returnedAt: null,
    returnedByUserId: null,
    returnedBy: null,
    returnReason: null,
    cancelledAt: null,
    cancelledByUserId: null,
    cancelledBy: null,
    cancelReason: null,
    reversedAt: null,
    reversedByUserId: null,
    reversedBy: null,
    reversalReason: null,
    idempotencyKey: "idem-repay-1",
    payloadFingerprint: "fp-repay-1",
    createdAt: new Date("2026-12-23T01:00:00Z"),
    updatedAt: new Date("2026-12-23T01:00:00Z"),
    ...overrides
  };
}

function createRepaymentHarness(initialRow = makeRepaymentRow()) {
  let row = { ...initialRow };
  const auditLogs: Array<Record<string, unknown>> = [];

  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true,
        name: "出纳甲"
      }))
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where?: { userId?: string } } = {}) =>
        where?.userId === "director-1" ? [{ positionId: "pos-fd" }] : [{ positionId: "pos-fs" }]
      )
    },
    position: {
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } } = {}) => {
        const all = [
          { id: "pos-fs", key: "finance_staff" },
          { id: "pos-fd", key: "finance_director" }
        ];
        const ids = where?.id?.in;
        return ids?.length ? all.filter((p) => ids.includes(p.id)) : all;
      })
    },
    companyEntity: { findFirst: jest.fn().mockResolvedValue(null) },
    outboundLoanRepayment: {
      findUnique: jest.fn(async ({ where }: { where?: { reversalIdempotencyKey?: string } } = {}) =>
        where?.reversalIdempotencyKey ? null : { ...row }
      ),
      findUniqueOrThrow: jest.fn(async () => ({ ...row })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        row = {
          ...row,
          ...data,
          ...(typeof data.amountYuan === "string"
            ? { amountYuan: new Prisma.Decimal(data.amountYuan) }
            : {})
        };
        return row;
      }),
      findMany: jest.fn().mockResolvedValue([])
    },
    outboundLoan: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
    loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  };
  const auth = { confirmPassword: jest.fn() };
  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };

  const reviewNotifications = {
    queuePendingReview: jest.fn().mockResolvedValue(true),
    queueReturned: jest.fn().mockResolvedValue(true),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };
  const service = new OutboundLoanRepaymentService(
    prisma as never,
    auth as never,
    audit as never,
    undefined,
    reviewNotifications as never
  );
  return { service, tx, auditLogs, reviewNotifications, getRow: () => row };
}

function makeBilateralRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "bi-1",
    code: "JKHD-20261223-001",
    status: "pending_review",
    revision: 1,
    counterpartyKey: "person:李四",
    counterpartyKind: "person",
    counterpartyId: null,
    counterpartyNameSnapshot: "李四",
    amountYuan: new Prisma.Decimal("10000.0000"),
    offsetOn: "2026-12-20",
    basisText: "双方对账互抵确认单 #1",
    note: null,
    evidenceFileId: null,
    evidenceFile: null,
    createdByUserId: "cashier-1",
    createdBy: { id: "cashier-1", name: "出纳甲" },
    confirmedAt: null,
    confirmedByUserId: null,
    confirmedBy: null,
    reviewNote: null,
    returnedAt: null,
    returnedByUserId: null,
    returnedBy: null,
    returnReason: null,
    cancelledAt: null,
    cancelledByUserId: null,
    cancelledBy: null,
    cancelReason: null,
    reversedAt: null,
    reversedByUserId: null,
    reversedBy: null,
    reversalReason: null,
    reversalIdempotencyKey: null,
    idempotencyKey: "idem-bi-1",
    payloadFingerprint: "fp-bi-1",
    createdAt: new Date("2026-12-23T01:00:00Z"),
    updatedAt: new Date("2026-12-23T01:00:00Z"),
    ...overrides
  };
}

function createBilateralHarness(initialRow = makeBilateralRow()) {
  let row = { ...initialRow };
  const auditLogs: Array<Record<string, unknown>> = [];

  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true,
        name: "出纳甲"
      }))
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where?: { userId?: string } } = {}) =>
        where?.userId === "director-1" ? [{ positionId: "pos-fd" }] : [{ positionId: "pos-fs" }]
      )
    },
    position: {
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } } = {}) => {
        const all = [
          { id: "pos-fs", key: "finance_staff" },
          { id: "pos-fd", key: "finance_director" }
        ];
        const ids = where?.id?.in;
        return ids?.length ? all.filter((p) => ids.includes(p.id)) : all;
      })
    },
    businessParty: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "bp-99" ? { name: "华建施工集团" } : null
      )
    },
    loanBilateralOffsetRecord: {
      findUnique: jest.fn(async ({ where }: { where?: { reversalIdempotencyKey?: string } } = {}) =>
        where?.reversalIdempotencyKey ? null : { ...row }
      ),
      findUniqueOrThrow: jest.fn(async () => ({ ...row })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        row = {
          ...row,
          ...data,
          ...(typeof data.amountYuan === "string"
            ? { amountYuan: new Prisma.Decimal(data.amountYuan) }
            : {})
        };
        return row;
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  };
  const auth = { confirmPassword: jest.fn() };
  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };

  const reviewNotifications = {
    queuePendingReview: jest.fn().mockResolvedValue(true),
    queueReturned: jest.fn().mockResolvedValue(true),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };
  const service = new LoanBilateralOffsetService(
    prisma as never,
    auth as never,
    audit as never,
    undefined,
    reviewNotifications as never
  );
  return { service, tx, auditLogs, reviewNotifications, getRow: () => row };
}

describe("Wave 3: OutboundLoan Backfill (D6), Repayment (D7), Bilateral Offset (D8) withdraw-to-draft & counterparty edit", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("D6: OutboundLoan backfill withdraw -> draft edit (with allocations rebuild) -> resubmit / cancel", () => {
    it("allows creator to withdraw pending_review backfill into draft with row lock, audit, and optional reason", async () => {
      const h = createBackfillHarness();
      const res = await h.service.withdrawBackfill("cashier-1", "bf-1", {
        expectedRevision: 1
      });

      expect(res.status).toBe("draft");
      expect(res.statusLabel).toBe("草稿");
      expect(res.canEditBackfillDraft).toBe(true);
      expect(res.canResubmitBackfill).toBe(true);
      expect(res.canCancelBackfill).toBe(true);
      expect(res.canWithdrawBackfill).toBe(false);
      expect(h.tx.$queryRaw).toHaveBeenCalled();
      expect(h.auditLogs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "outbound_loan.backfill.withdraw",
            businessId: "bf-1",
            metadata: expect.objectContaining({
              previousStatus: "pending_review",
              nextStatus: "draft",
              reason: "发起人主动撤回"
            })
          })
        ])
      );
    });

    it("rejects non-creator withdraw with 403 and already-confirmed withdraw with 409", async () => {
      const h1 = createBackfillHarness();
      await expect(
        h1.service.withdrawBackfill("cashier-2", "bf-1", { expectedRevision: 1 })
      ).rejects.toThrow(ForbiddenException);

      const h2 = createBackfillHarness(makeBackfillRow({ status: "confirmed" }));
      await expect(
        h2.service.withdrawBackfill("cashier-1", "bf-1", { expectedRevision: 1 })
      ).rejects.toThrow(ConflictException);
    });

    it("edits backfill draft including rebuilding OutboundLoanBackfillSourceAllocation, then resubmits (revision+1) and clears draft allocations", async () => {
      const h = createBackfillHarness(
        makeBackfillRow({
          status: "draft",
          backfillAllocations: [
            { id: "old-a1", outboundLoanId: "bf-1", sourceBatchId: "batch-1", amountYuan: new Prisma.Decimal("50000.0000") }
          ]
        })
      );

      const saved = await h.service.saveBackfillDraft("cashier-1", "bf-1", {
        expectedRevision: 1,
        borrowerKind: "person",
        borrowerName: "王五",
        amountYuan: "60000.00",
        disbursedOn: "2026-12-16",
        fundingChannel: "company",
        openingTreatment: "post_opening_deduct",
        scopeKey: "company:co-1",
        sourceAllocations: [
          { sourceBatchId: "batch-1", amountYuan: "40000.00" },
          { sourceBatchId: "batch-2", amountYuan: "20000.00" }
        ],
        reason: "草稿更新事由",
        evidenceReference: "银行回单 BH-002"
      });

      expect(saved.status).toBe("draft");
      expect(saved.revision).toBe(2);
      expect(saved.borrowerNameSnapshot).toBe("王五");
      expect(saved.amountYuan).toBe("60000.0000");
      expect(h.tx.outboundLoanBackfillSourceAllocation.deleteMany).toHaveBeenCalledTimes(1);
      expect(h.tx.outboundLoanBackfillSourceAllocation.createMany).toHaveBeenCalledTimes(1);
      expect(h.getAllocations()).toHaveLength(2);

      const resubmitted = await h.service.resubmitBackfill("cashier-1", "bf-1", {
        expectedRevision: 2,
        borrowerKind: "person",
        borrowerName: "王五",
        amountYuan: "60000.00",
        disbursedOn: "2026-12-16",
        fundingChannel: "company",
        openingTreatment: "post_opening_deduct",
        scopeKey: "company:co-1",
        autoAllocateSources: true,
        reason: "修改后重提事由",
        evidenceReference: "银行回单 BH-002"
      });

      expect(resubmitted.status).toBe("pending_review");
      expect(resubmitted.revision).toBe(3);
      expect(h.getAllocations()).toHaveLength(0);
    });

    it("cancels backfill draft with default reason when cancelReason is omitted", async () => {
      const h = createBackfillHarness(makeBackfillRow({ status: "draft" }));
      const cancelled = await h.service.cancelBackfill("cashier-1", "bf-1", {
        expectedRevision: 1
      });
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.cancelReason).toBe("制单人主动放弃草稿");
    });
  });

  describe("D7: OutboundLoanRepayment withdraw -> draft edit -> resubmit / cancel", () => {
    it("withdraws pending_review repayment to draft, blocks non-creator (403) and confirmed (409)", async () => {
      const h = createRepaymentHarness();
      const withdrawn = await h.service.withdraw("cashier-1", "repay-1", {
        expectedRevision: 1,
        reason: "需更正金额"
      });
      expect(withdrawn.status).toBe("draft");
      expect(withdrawn.statusLabel).toBe("草稿");
      expect(withdrawn.canEditDraft).toBe(true);
      expect(withdrawn.canResubmit).toBe(true);
      expect(withdrawn.canCancel).toBe(true);
      expect(withdrawn.canWithdraw).toBe(false);
      expect(h.auditLogs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "outbound_loan.repayment.withdraw",
            businessId: "repay-1"
          })
        ])
      );

      const hNonOwner = createRepaymentHarness();
      await expect(
        hNonOwner.service.withdraw("cashier-2", "repay-1", { expectedRevision: 1 })
      ).rejects.toThrow(ForbiddenException);

      const hConfirmed = createRepaymentHarness(makeRepaymentRow({ status: "confirmed" }));
      await expect(
        hConfirmed.service.withdraw("cashier-1", "repay-1", { expectedRevision: 1 })
      ).rejects.toThrow(ConflictException);
    });

    it("saves repayment draft, resubmits with revision+1, and supports cancelling draft", async () => {
      const h = createRepaymentHarness(makeRepaymentRow({ status: "draft" }));
      const saved = await h.service.saveDraft("cashier-1", "repay-1", {
        expectedRevision: 1,
        borrowerKind: "person",
        borrowerName: "张三",
        amountYuan: "18000.00",
        receivedOn: "2026-12-09",
        receiptChannel: "external_channel",
        openingTreatment: "included_in_opening",
        externalChannelLabel: "历史现金台账",
        evidenceReference: "收款凭据 R-002"
      });
      expect(saved.status).toBe("draft");
      expect(saved.revision).toBe(2);
      expect(saved.amountYuan).toBe("18000.0000");

      const resubmitted = await h.service.resubmit("cashier-1", "repay-1", {
        expectedRevision: 2,
        borrowerKind: "person",
        borrowerName: "张三",
        amountYuan: "18000.00",
        receivedOn: "2026-12-09",
        receiptChannel: "external_channel",
        openingTreatment: "included_in_opening",
        externalChannelLabel: "历史现金台账",
        evidenceReference: "收款凭据 R-002"
      });
      expect(resubmitted.status).toBe("pending_review");
      expect(resubmitted.revision).toBe(3);

      const hCancel = createRepaymentHarness(makeRepaymentRow({ status: "draft" }));
      const cancelled = await hCancel.service.cancel("cashier-1", "repay-1", {
        expectedRevision: 1
      });
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.cancelReason).toBe("制单人主动放弃草稿");
    });
  });

  describe("D8: LoanBilateralOffset withdraw -> draft/returned counterpartyKey switch with sorted dual locks", () => {
    function stubBilateralCapacity(capacities: Record<string, { outNet: string; inAvail: string; name: string }>) {
      jest
        .spyOn(rollingLedger, "loadSingleOutboundLoanRollingSnapshot")
        .mockImplementation(async (_tx, key) => {
          const cap = capacities[key] ?? { outNet: "0.0000", inAvail: "0.0000", name: key };
          return {
            meta: {
              borrowerKind: key.startsWith("construction_enterprise:")
                ? "construction_enterprise"
                : "person",
              borrowerName: cap.name,
              borrowerBusinessPartyId: key.startsWith("construction_enterprise:")
                ? key.split(":")[1]!
                : null,
              borrowerUserId: null
            },
            ledger: {
              counterpartyKey: key,
              origins: [],
              summary: {
                netRemainingPrincipalYuan: cap.outNet
              }
            }
          } as never;
        });

      jest
        .spyOn(inboundRollingLedger, "loadSingleInboundRollingSnapshotWithBilateralOffsets")
        .mockImplementation(async (_tx, key) => {
          const cap = capacities[key] ?? { outNet: "0.0000", inAvail: "0.0000", name: key };
          return {
            ledger: {
              origins: [],
              summary: {
                totalAvailableForFormalApplyYuan: cap.inAvail,
                netRemainingPrincipalYuan: cap.inAvail
              }
            },
            bilateralSummary: {
              totalConfirmedYuan: "0.0000",
              confirmedCount: 0,
              totalPendingYuan: "0.0000",
              pendingCount: 0
            }
          } as never;
        });
    }

    it("withdraws pending_review bilateral offset to draft, blocks non-creator (403) and confirmed (409)", async () => {
      const h = createBilateralHarness();
      const withdrawn = await h.service.withdraw("cashier-1", "bi-1", {
        expectedRevision: 1
      });
      expect(withdrawn.status).toBe("draft");
      expect(withdrawn.statusLabel).toBe("草稿");
      expect(withdrawn.canEditDraft).toBe(true);
      expect(withdrawn.canResubmit).toBe(true);
      expect(withdrawn.canCancel).toBe(true);
      expect(withdrawn.canWithdraw).toBe(false);

      const hNonOwner = createBilateralHarness();
      await expect(
        hNonOwner.service.withdraw("cashier-2", "bi-1", { expectedRevision: 1 })
      ).rejects.toThrow(ForbiddenException);

      const hConfirmed = createBilateralHarness(makeBilateralRow({ status: "confirmed" }));
      await expect(
        hConfirmed.service.withdraw("cashier-1", "bi-1", { expectedRevision: 1 })
      ).rejects.toThrow(ConflictException);
    });

    it("switches counterpartyKey in draft & resubmit using sorted acquireContributorLocksInOrder, updates 4 columns, and validates new counterparty capacity", async () => {
      const lockSpy = jest
        .spyOn(rollingLedger, "acquireContributorLocksInOrder")
        .mockResolvedValue(undefined);
      stubBilateralCapacity({
        "person:李四": { outNet: "30000.0000", inAvail: "30000.0000", name: "李四" },
        "construction_enterprise:bp-99": {
          outNet: "25000.0000",
          inAvail: "20000.0000",
          name: "华建施工集团"
        }
      });

      const h = createBilateralHarness(makeBilateralRow({ status: "draft" }));
      const saved = await h.service.saveDraft("cashier-1", "bi-1", {
        expectedRevision: 1,
        counterpartyKey: "construction_enterprise:bp-99",
        amountYuan: "15000.00",
        offsetOn: "2026-12-21",
        basisText: "更正为华建施工集团双向互抵"
      });

      expect(lockSpy).toHaveBeenCalledWith(expect.anything(), [
        "person:李四",
        "construction_enterprise:bp-99"
      ]);
      expect(saved.status).toBe("draft");
      expect(saved.revision).toBe(2);
      expect(saved.counterpartyKey).toBe("construction_enterprise:bp-99");
      expect(saved.counterpartyKind).toBe("construction_enterprise");
      expect(saved.counterpartyId).toBe("bp-99");
      expect(saved.counterpartyName).toBe("华建施工集团");

      // Exceeding new counterparty's inbound available balance (20000) must fail with 409
      await expect(
        h.service.resubmit("cashier-1", "bi-1", {
          expectedRevision: 2,
          counterpartyKey: "construction_enterprise:bp-99",
          amountYuan: "22000.00",
          offsetOn: "2026-12-21",
          basisText: "超额互抵"
        })
      ).rejects.toThrow(ConflictException);

      // Resubmitting within capacity transitions draft -> pending_review with revision+1
      const resubmitted = await h.service.resubmit("cashier-1", "bi-1", {
        expectedRevision: 2,
        counterpartyKey: "construction_enterprise:bp-99",
        amountYuan: "18000.00",
        offsetOn: "2026-12-21",
        basisText: "最终确认互抵"
      });
      expect(resubmitted.status).toBe("pending_review");
      expect(resubmitted.revision).toBe(3);
      expect(resubmitted.counterpartyKey).toBe("construction_enterprise:bp-99");
      expect(resubmitted.counterpartyName).toBe("华建施工集团");
    });

    it("also supports cancelling draft bilateral offset and rejects non-owner draft cancel", async () => {
      const h = createBilateralHarness(makeBilateralRow({ status: "draft" }));
      await expect(
        h.service.cancel("cashier-2", "bi-1", { expectedRevision: 1 })
      ).rejects.toThrow(ForbiddenException);

      const cancelled = await h.service.cancel("cashier-1", "bi-1", { expectedRevision: 1 });
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.cancelReason).toBe("制单人主动放弃草稿");
    });
  });

  describe("Controllers expose Wave 3 withdraw and draft endpoints", () => {
    it("wires withdraw and draft methods on all 3 controllers", () => {
      const loanSvc = {
        withdrawBackfill: jest.fn(),
        saveBackfillDraft: jest.fn()
      };
      const loanCtrl = new OutboundLoanController(loanSvc as never);
      loanCtrl.withdrawBackfill("bf-1", { id: "u1" } as never, { expectedRevision: 1 });
      loanCtrl.saveBackfillDraft("bf-1", { id: "u1" } as never, { expectedRevision: 1 } as never);
      expect(loanSvc.withdrawBackfill).toHaveBeenCalledWith("u1", "bf-1", { expectedRevision: 1 });
      expect(loanSvc.saveBackfillDraft).toHaveBeenCalledTimes(1);

      const repaySvc = {
        withdraw: jest.fn(),
        saveDraft: jest.fn()
      };
      const repayCtrl = new OutboundLoanRepaymentController(repaySvc as never);
      repayCtrl.withdraw("r-1", { id: "u1" } as never, { expectedRevision: 1 });
      repayCtrl.saveDraft("r-1", { id: "u1" } as never, { expectedRevision: 1 } as never);
      expect(repaySvc.withdraw).toHaveBeenCalledWith("u1", "r-1", { expectedRevision: 1 });
      expect(repaySvc.saveDraft).toHaveBeenCalledTimes(1);

      const biSvc = {
        withdraw: jest.fn(),
        saveDraft: jest.fn()
      };
      const biCtrl = new LoanBilateralOffsetController(biSvc as never);
      biCtrl.withdraw("b-1", { id: "u1" } as never, { expectedRevision: 1 });
      biCtrl.saveDraft("b-1", { id: "u1" } as never, { expectedRevision: 1 } as never);
      expect(biSvc.withdraw).toHaveBeenCalledWith("u1", "b-1", { expectedRevision: 1 });
      expect(biSvc.saveDraft).toHaveBeenCalledTimes(1);
    });
  });

  describe("Issue #919: explicit six-state review transition guards & return-field clearing", () => {
    it("exports OUTBOUND_LOAN_SIX_STATE_LIST and deprecated alias matching SIX_STATE_REVIEW_STATUSES", () => {
      expect(OUTBOUND_LOAN_SIX_STATE_LIST).toBe(SIX_STATE_REVIEW_STATUSES);
      expect(OUTBOUND_LOAN_FIVE_STATE_LIST).toBe(SIX_STATE_REVIEW_STATUSES);
    });

    it("enforces all 7 six-state guards and clears return fields on OutboundLoan backfill", async () => {
      const hConfirm = createBackfillHarness(makeBackfillRow({ status: "draft" }));
      await expect(
        hConfirm.service.confirmBackfill("director-1", "bf-1", {
          expectedRevision: 1,
          reviewNote: "复核确认"
        })
      ).rejects.toThrow("只有待财务主管复核状态的补录记录允许确认生效");

      const hReturn = createBackfillHarness(makeBackfillRow({ status: "confirmed" }));
      await expect(
        hReturn.service.returnBackfill("director-1", "bf-1", {
          expectedRevision: 1,
          returnReason: "信息有误"
        })
      ).rejects.toThrow("只有待财务主管复核状态的补录记录可以退回");

      const hWithdrawConfirmed = createBackfillHarness(makeBackfillRow({ status: "confirmed" }));
      await expect(
        hWithdrawConfirmed.service.withdrawBackfill("cashier-1", "bf-1", { expectedRevision: 1 })
      ).rejects.toThrow("该补录已出借记录已复核生效，不可撤回");

      const hWithdrawReturned = createBackfillHarness(makeBackfillRow({ status: "returned" }));
      await expect(
        hWithdrawReturned.service.withdrawBackfill("cashier-1", "bf-1", { expectedRevision: 1 })
      ).rejects.toThrow("只有待财务主管复核状态的补录记录可以撤回");

      const hSaveDraft = createBackfillHarness(makeBackfillRow({ status: "returned" }));
      await expect(
        hSaveDraft.service.saveBackfillDraft("cashier-1", "bf-1", {
          expectedRevision: 1,
          borrowerKind: "person",
          borrowerName: "张三",
          amountYuan: "50000.00",
          disbursedOn: "2026-12-15",
          fundingChannel: "company",
          openingTreatment: "post_opening_deduct",
          scopeKey: "company:co-1",
          reason: "历史项目借支",
          evidenceReference: "银行回单 BH-001"
        })
      ).rejects.toThrow("只有草稿状态的补录记录支持直接保存草稿");

      const hResubmitFromReturned = createBackfillHarness(
        makeBackfillRow({
          status: "returned",
          returnedAt: new Date("2026-12-23T02:00:00Z"),
          returnedByUserId: "director-1",
          returnReason: "请补全银行回单"
        })
      );
      const resubmitted = await hResubmitFromReturned.service.resubmitBackfill(
        "cashier-1",
        "bf-1",
        {
          expectedRevision: 1,
          borrowerKind: "person",
          borrowerName: "张三",
          amountYuan: "50000.00",
          disbursedOn: "2026-12-15",
          fundingChannel: "company",
          openingTreatment: "post_opening_deduct",
          scopeKey: "company:co-1",
          reason: "历史项目借支",
          evidenceReference: "银行回单 BH-002"
        }
      );
      expect(resubmitted.status).toBe("pending_review");
      expect(resubmitted.returnedAt).toBeNull();
      expect(resubmitted.returnReason).toBeNull();
      expect(hResubmitFromReturned.getRow().returnedByUserId).toBeNull();

      const hResubmitInvalid = createBackfillHarness(makeBackfillRow({ status: "pending_review" }));
      await expect(
        hResubmitInvalid.service.resubmitBackfill("cashier-1", "bf-1", {
          expectedRevision: 1,
          borrowerKind: "person",
          borrowerName: "张三",
          amountYuan: "50000.00",
          disbursedOn: "2026-12-15",
          fundingChannel: "company",
          openingTreatment: "post_opening_deduct",
          scopeKey: "company:co-1",
          reason: "历史项目借支",
          evidenceReference: "银行回单 BH-002"
        })
      ).rejects.toThrow("只有草稿或已退回状态的补录记录允许修改重提");

      const hCancelInvalid = createBackfillHarness(makeBackfillRow({ status: "confirmed" }));
      await expect(
        hCancelInvalid.service.cancelBackfill("cashier-1", "bf-1", {
          expectedRevision: 1,
          cancelReason: "不需要"
        })
      ).rejects.toThrow("只有草稿或已退回状态的补录记录可以作废放弃");

      const hReverseAlready = createBackfillHarness(makeBackfillRow({ status: "reversed" }));
      await expect(
        hReverseAlready.service.reverseBackfill("director-1", "bf-1", {
          idempotencyKey: "rev-idem-1",
          reason: "重录",
          confirmationPassword: "pwd"
        })
      ).rejects.toThrow("该笔补录已出借记录已冲销，请勿重复操作");

      const hReversePending = createBackfillHarness(makeBackfillRow({ status: "pending_review" }));
      await expect(
        hReversePending.service.reverseBackfill("director-1", "bf-1", {
          idempotencyKey: "rev-idem-2",
          reason: "重录",
          confirmationPassword: "pwd"
        })
      ).rejects.toThrow("只有已生效状态的补录已出借记录可以冲销作废");
    });

    it("enforces all 7 six-state guards and clears return fields on OutboundLoanRepaymentService", async () => {
      const hConfirm = createRepaymentHarness(makeRepaymentRow({ status: "draft" }));
      await expect(
        hConfirm.service.confirm("director-1", "repay-1", {
          expectedRevision: 1,
          reviewNote: "复核确认"
        })
      ).rejects.toThrow("只有待财务主管复核状态的收回本金记录允许确认生效");

      const hReturn = createRepaymentHarness(makeRepaymentRow({ status: "confirmed" }));
      await expect(
        hReturn.service.returnRecord("director-1", "repay-1", {
          expectedRevision: 1,
          returnReason: "金额错误"
        })
      ).rejects.toThrow("只有待财务主管复核状态的收回本金记录可以退回");

      const hWithdrawConfirmed = createRepaymentHarness(makeRepaymentRow({ status: "confirmed" }));
      await expect(
        hWithdrawConfirmed.service.withdraw("cashier-1", "repay-1", { expectedRevision: 1 })
      ).rejects.toThrow("该收回本金记录已复核生效，不可撤回");

      const hWithdrawReturned = createRepaymentHarness(makeRepaymentRow({ status: "returned" }));
      await expect(
        hWithdrawReturned.service.withdraw("cashier-1", "repay-1", { expectedRevision: 1 })
      ).rejects.toThrow("只有待财务主管复核状态的收回本金记录可以撤回");

      const hSaveDraft = createRepaymentHarness(makeRepaymentRow({ status: "returned" }));
      await expect(
        hSaveDraft.service.saveDraft("cashier-1", "repay-1", {
          expectedRevision: 1,
          borrowerKind: "person",
          borrowerName: "张三",
          amountYuan: "15000.00",
          receivedOn: "2026-12-08",
          receiptChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "老现金手工账",
          evidenceReference: "收款凭据 R-001"
        })
      ).rejects.toThrow("只有草稿状态的收回本金记录支持直接保存草稿");

      const hResubmitFromReturned = createRepaymentHarness(
        makeRepaymentRow({
          status: "returned",
          returnedAt: new Date("2026-12-23T02:00:00Z"),
          returnedByUserId: "director-1",
          returnReason: "请核对日期"
        })
      );
      const resubmitted = await hResubmitFromReturned.service.resubmit("cashier-1", "repay-1", {
        expectedRevision: 1,
        borrowerKind: "person",
        borrowerName: "张三",
        amountYuan: "15000.00",
        receivedOn: "2026-12-08",
        receiptChannel: "external_channel",
        openingTreatment: "included_in_opening",
        externalChannelLabel: "老现金手工账",
        evidenceReference: "收款凭据 R-002"
      });
      expect(resubmitted.status).toBe("pending_review");
      expect(resubmitted.returnedAt).toBeNull();
      expect(resubmitted.returnReason).toBeNull();
      expect(hResubmitFromReturned.getRow().returnedByUserId).toBeNull();

      const hCancelInvalid = createRepaymentHarness(makeRepaymentRow({ status: "pending_review" }));
      await expect(
        hCancelInvalid.service.cancel("cashier-1", "repay-1", {
          expectedRevision: 1,
          cancelReason: "取消"
        })
      ).rejects.toThrow("只有草稿或已退回状态的收回本金记录可以作废放弃");

      const hReverseAlready = createRepaymentHarness(
        makeRepaymentRow({ status: "confirmed", reversedAt: new Date("2026-12-23T03:00:00Z") })
      );
      await expect(
        hReverseAlready.service.reverse("director-1", "repay-1", {
          idempotencyKey: "rev-repay-1",
          reason: "重录",
          confirmationPassword: "pwd"
        })
      ).rejects.toThrow("该笔收回本金记录已冲销，请勿重复操作");

      const hReverseDraft = createRepaymentHarness(makeRepaymentRow({ status: "draft" }));
      await expect(
        hReverseDraft.service.reverse("director-1", "repay-1", {
          idempotencyKey: "rev-repay-2",
          reason: "重录",
          confirmationPassword: "pwd"
        })
      ).rejects.toThrow("只有已生效状态的收回本金记录可以冲销作废");
    });

    it("enforces all 7 six-state guards and clears return fields on LoanBilateralOffsetService", async () => {
      const hConfirm = createBilateralHarness(makeBilateralRow({ status: "draft" }));
      await expect(
        hConfirm.service.confirm("director-1", "bi-1", {
          expectedRevision: 1,
          confirmationPassword: "pwd"
        })
      ).rejects.toThrow("仅待复核状态的双向互抵单据可以复核确认");

      const hReturn = createBilateralHarness(makeBilateralRow({ status: "confirmed" }));
      await expect(
        hReturn.service.returnRecord("director-1", "bi-1", {
          expectedRevision: 1,
          returnReason: "核对金额"
        })
      ).rejects.toThrow("仅待复核状态的双向互抵单据可以退回修改");

      const hWithdrawConfirmed = createBilateralHarness(makeBilateralRow({ status: "confirmed" }));
      await expect(
        hWithdrawConfirmed.service.withdraw("cashier-1", "bi-1", { expectedRevision: 1 })
      ).rejects.toThrow("该双向互抵单据已复核生效，不可撤回");

      const hWithdrawReturned = createBilateralHarness(makeBilateralRow({ status: "returned" }));
      await expect(
        hWithdrawReturned.service.withdraw("cashier-1", "bi-1", { expectedRevision: 1 })
      ).rejects.toThrow("仅待复核状态的双向互抵单据可以撤回");

      const hSaveDraft = createBilateralHarness(makeBilateralRow({ status: "returned" }));
      await expect(
        hSaveDraft.service.saveDraft("cashier-1", "bi-1", {
          expectedRevision: 1,
          amountYuan: "10000.00",
          offsetOn: "2026-12-20",
          basisText: "双方对账互抵确认单"
        })
      ).rejects.toThrow("仅草稿状态的双向互抵单据支持直接保存草稿");

      jest.spyOn(rollingLedger, "acquireContributorLocksInOrder").mockResolvedValue(undefined);
      jest
        .spyOn(rollingLedger, "loadSingleOutboundLoanRollingSnapshot")
        .mockResolvedValue({
          meta: {
            borrowerKind: "person",
            borrowerName: "李四",
            borrowerBusinessPartyId: null,
            borrowerUserId: null
          },
          ledger: {
            counterpartyKey: "person:李四",
            origins: [],
            summary: { netRemainingPrincipalYuan: "30000.0000" }
          }
        } as never);
      jest
        .spyOn(inboundRollingLedger, "loadSingleInboundRollingSnapshotWithBilateralOffsets")
        .mockResolvedValue({
          ledger: {
            origins: [],
            summary: {
              totalAvailableForFormalApplyYuan: "30000.0000",
              netRemainingPrincipalYuan: "30000.0000"
            }
          },
          bilateralSummary: {
            totalConfirmedYuan: "0.0000",
            confirmedCount: 0,
            totalPendingYuan: "0.0000",
            pendingCount: 0
          }
        } as never);

      const hResubmitFromReturned = createBilateralHarness(
        makeBilateralRow({
          status: "returned",
          returnedAt: new Date("2026-12-23T02:00:00Z"),
          returnedByUserId: "director-1",
          returnReason: "请补录附件"
        })
      );
      const resubmitted = await hResubmitFromReturned.service.resubmit("cashier-1", "bi-1", {
        expectedRevision: 1,
        amountYuan: "10000.00",
        offsetOn: "2026-12-20",
        basisText: "补录后的互抵依据"
      });
      expect(resubmitted.status).toBe("pending_review");
      expect(resubmitted.returnedAt).toBeNull();
      expect(resubmitted.returnReason).toBeNull();
      expect(hResubmitFromReturned.getRow().returnedByUserId).toBeNull();

      const hCancelInvalid = createBilateralHarness(makeBilateralRow({ status: "pending_review" }));
      await expect(
        hCancelInvalid.service.cancel("cashier-1", "bi-1", {
          expectedRevision: 1,
          cancelReason: "放弃"
        })
      ).rejects.toThrow("仅草稿或已退回状态的双向互抵单据可以作废放弃");

      const hReverseAlready = createBilateralHarness(makeBilateralRow({ status: "reversed" }));
      await expect(
        hReverseAlready.service.reverse("director-1", "bi-1", {
          expectedRevision: 1,
          idempotencyKey: "rev-bi-1",
          reason: "重录",
          confirmationPassword: "pwd"
        })
      ).rejects.toThrow("该笔双向互抵记录已冲销，请勿重复操作");

      const hReversePending = createBilateralHarness(makeBilateralRow({ status: "pending_review" }));
      await expect(
        hReversePending.service.reverse("director-1", "bi-1", {
          expectedRevision: 1,
          idempotencyKey: "rev-bi-2",
          reason: "重录",
          confirmationPassword: "pwd"
        })
      ).rejects.toThrow("仅已生效状态的双向互抵记录可以冲销");
    });
  });

  describe("Dual-track review DutyNotificationOutbox wiring (backfill, repayment, bilateral offset)", () => {
    it("wires outbound_loan_backfill returnBackfill and resubmitBackfill to FundReceiptReviewNotificationService", async () => {
      const h = createBackfillHarness(makeBackfillRow({ status: "pending_review", revision: 1 }));
      await h.service.returnBackfill("director-1", "bf-1", {
        expectedRevision: 1,
        returnReason: "请补全凭证说明"
      });
      expect(h.reviewNotifications.queueReturned).toHaveBeenCalledWith(h.tx, {
        reviewKind: "outbound_loan_backfill",
        businessId: "bf-1",
        revision: 1,
        recipientUserId: "cashier-1",
        actorUserId: "director-1"
      });
      expect(h.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

      h.reviewNotifications.afterCommit.mockClear();
      await h.service.resubmitBackfill("cashier-1", "bf-1", {
        expectedRevision: 1,
        borrowerKind: "person",
        borrowerName: "张三",
        amountYuan: "50000.00",
        disbursedOn: "2026-12-15",
        fundingChannel: "company",
        openingTreatment: "post_opening_deduct",
        scopeKey: "company:co-1",
        reason: "补全后的事由",
        evidenceReference: "银行回单 BH-002"
      });
      expect(h.reviewNotifications.queuePendingReview).toHaveBeenCalledWith(h.tx, {
        reviewKind: "outbound_loan_backfill",
        businessId: "bf-1",
        revision: 2,
        actorUserId: "cashier-1"
      });
      expect(h.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
    });

    it("wires outbound_loan_repayment returnRecord and resubmit to FundReceiptReviewNotificationService", async () => {
      jest.spyOn(rollingLedger, "loadSingleOutboundLoanRollingSnapshot").mockResolvedValue({
        meta: { borrowerKind: "person", borrowerName: "张三", borrowerBusinessPartyId: null, borrowerUserId: null },
        ledger: { counterpartyKey: "person:张三", origins: [], summary: { netRemainingPrincipalYuan: "50000.0000" } }
      } as never);
      const h = createRepaymentHarness(makeRepaymentRow({ status: "pending_review", revision: 1 }));
      await h.service.returnRecord("director-1", "repay-1", {
        expectedRevision: 1,
        returnReason: "收款凭据不清晰"
      });
      expect(h.reviewNotifications.queueReturned).toHaveBeenCalledWith(h.tx, {
        reviewKind: "outbound_loan_repayment",
        businessId: "repay-1",
        revision: 1,
        recipientUserId: "cashier-1",
        actorUserId: "director-1"
      });
      expect(h.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

      h.reviewNotifications.afterCommit.mockClear();
      await h.service.resubmit("cashier-1", "repay-1", {
        expectedRevision: 1,
        borrowerKind: "person",
        borrowerName: "张三",
        amountYuan: "15000.00",
        receivedOn: "2026-12-08",
        receiptChannel: "external_channel",
        openingTreatment: "included_in_opening",
        externalChannelLabel: "老现金手工账",
        evidenceReference: "补全收款凭据 R-002"
      });
      expect(h.reviewNotifications.queuePendingReview).toHaveBeenCalledWith(h.tx, {
        reviewKind: "outbound_loan_repayment",
        businessId: "repay-1",
        revision: 2,
        actorUserId: "cashier-1"
      });
      expect(h.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
    });

    it("wires loan_bilateral_offset returnRecord and resubmit to FundReceiptReviewNotificationService", async () => {
      jest.spyOn(rollingLedger, "acquireContributorLocksInOrder").mockResolvedValue(undefined);
      jest.spyOn(rollingLedger, "loadSingleOutboundLoanRollingSnapshot").mockResolvedValue({
        meta: { borrowerKind: "person", borrowerName: "李四", borrowerBusinessPartyId: null, borrowerUserId: null },
        ledger: { counterpartyKey: "person:李四", origins: [], summary: { netRemainingPrincipalYuan: "30000.0000" } }
      } as never);
      jest.spyOn(inboundRollingLedger, "loadSingleInboundRollingSnapshotWithBilateralOffsets").mockResolvedValue({
        ledger: {
          origins: [],
          summary: { totalAvailableForFormalApplyYuan: "30000.0000", netRemainingPrincipalYuan: "30000.0000" }
        },
        bilateralSummary: { totalConfirmedYuan: "0.0000", confirmedCount: 0, totalPendingYuan: "0.0000", pendingCount: 0 }
      } as never);

      const h = createBilateralHarness(makeBilateralRow({ status: "pending_review", revision: 1 }));
      await h.service.returnRecord("director-1", "bi-1", {
        expectedRevision: 1,
        returnReason: "互抵依据需补充"
      });
      expect(h.reviewNotifications.queueReturned).toHaveBeenCalledWith(h.tx, {
        reviewKind: "loan_bilateral_offset",
        businessId: "bi-1",
        revision: 1,
        recipientUserId: "cashier-1",
        actorUserId: "director-1"
      });
      expect(h.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

      h.reviewNotifications.afterCommit.mockClear();
      await h.service.resubmit("cashier-1", "bi-1", {
        expectedRevision: 1,
        amountYuan: "10000.00",
        offsetOn: "2026-12-20",
        basisText: "补充后的互抵依据"
      });
      expect(h.reviewNotifications.queuePendingReview).toHaveBeenCalledWith(h.tx, {
        reviewKind: "loan_bilateral_offset",
        businessId: "bi-1",
        revision: 2,
        actorUserId: "cashier-1"
      });
      expect(h.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
    });
  });
});
