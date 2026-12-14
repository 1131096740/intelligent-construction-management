import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { BANK_FEE_CORRECTION_BLOCKED_MESSAGE } from "./bank-fee-validation";
import { BankFeeService } from "./bank-fee.service";

const D = (v: string) => new Prisma.Decimal(v);

function todayChina(): string {
  return chinaDateOnly(new Date());
}

function makeRoleLookup(roleKeys: string[]) {
  return {
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
    userPosition: {
      findMany: jest.fn(async () =>
        roleKeys.map((roleKey, idx) => ({
          positionId: `pos-${idx}-${roleKey}`
        }))
      )
    },
    position: {
      findMany: jest.fn(async () =>
        roleKeys.map((roleKey, idx) => ({
          id: `pos-${idx}-${roleKey}`,
          key: roleKey
        }))
      )
    }
  };
}

function makeConfirmedAccountSnapshot(overrides?: {
  regId?: string;
  version?: number;
  asOfDate?: string;
  coveredExecutionIds?: string[];
  sources?: Array<{
    id: string;
    lineNo: number;
    amountYuan: string;
    sourceStatus: string;
    sourceName: string | null;
    projectStatus: string;
    projectId: string | null;
  }>;
}) {
  const regId = overrides?.regId ?? "reg-v1";
  const version = overrides?.version ?? 1;
  const asOfDate = overrides?.asOfDate ?? "2026-12-01";
  const coveredExecutionIds = overrides?.coveredExecutionIds ?? ["exec-legacy-1"];
  const sources = (
    overrides?.sources ?? [
      {
        id: "batch-proj",
        lineNo: 1,
        amountYuan: "5000.0000",
        sourceStatus: "project_confirmed",
        sourceName: "项目回款",
        projectStatus: "project",
        projectId: "proj-1"
      },
      {
        id: "batch-daily",
        lineNo: 2,
        amountYuan: "300.0000",
        sourceStatus: "non_operating",
        sourceName: "公司日常户头",
        projectStatus: "company_daily",
        projectId: null
      },
      {
        id: "batch-pending",
        lineNo: 3,
        amountYuan: "200.0000",
        sourceStatus: "unassigned",
        sourceName: "待分配公池",
        projectStatus: "pending",
        projectId: null
      }
    ]
  ).map((s) => ({
    ...s,
    registrationId: regId,
    previousSourceBatchId: null,
    receivedTransferLineId: null,
    amountYuan: D(s.amountYuan)
  }));

  const balanceYuan = sources.reduce((sum, s) => sum.plus(s.amountYuan), D("0"));

  return {
    id: regId,
    accountId: "acc-comp-a",
    version,
    kind: "opening",
    status: "confirmed",
    previousRegistrationId: null,
    approvalInstanceId: null,
    balanceYuan,
    coveredExecutionIds,
    transferId: null,
    asOfDate,
    evidenceReference: "期初余额",
    reconciliationNote: "期初核对",
    reason: "期初核对",
    idempotencyKey: `idem-${regId}`,
    payloadFingerprint: "a".repeat(64),
    createdByUserId: "user-cashier",
    confirmedByUserId: "user-cashier",
    confirmedAt: new Date("2026-12-01T00:00:00Z"),
    reviewNote: null,
    closedByUserId: null,
    closedAt: null,
    closeReason: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    sources
  };
}

function makeDetailRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "fee-1",
    code: "SXF20261214-001",
    status: "confirmed",
    revision: 1,
    entryMode: "standalone",
    feeCategory: "transfer_fee",
    accountId: "acc-comp-a",
    scopeKey: "company:comp-a",
    companyEntityId: "comp-a",
    accountNameSnapshot: "建工甲公司",
    openingTreatment: "post_opening_deduct",
    anchorAsOfDate: "2026-12-01",
    amountCents: 1500n,
    occurredOn: todayChina(),
    sourceBusinessType: null,
    sourceBusinessId: null,
    sourceBusinessCodeSnapshot: null,
    evidenceReference: "网银跨行手续费回单",
    evidenceFileId: null,
    note: null,
    registrationId: "reg-v2",
    reversalRegistrationId: null,
    createdByUserId: "user-cashier",
    confirmedAt: new Date("2026-12-14T08:00:00Z"),
    confirmedByUserId: "user-cashier",
    reviewNote: "直接确认",
    returnedAt: null,
    returnedByUserId: null,
    returnReason: null,
    cancelledAt: null,
    cancelledByUserId: null,
    cancelReason: null,
    reversedAt: null,
    reversedByUserId: null,
    reversalReason: null,
    idempotencyKey: "idem-1",
    reversalIdempotencyKey: null,
    payloadFingerprint: "a".repeat(64),
    createdAt: new Date("2026-12-14T08:00:00Z"),
    updatedAt: new Date("2026-12-14T08:00:00Z"),
    account: {
      id: "acc-comp-a",
      scopeKey: "company:comp-a",
      kind: "company",
      companyEntityId: "comp-a",
      company: { id: "comp-a", name: "建工甲公司", isActive: true }
    },
    companyEntity: {
      id: "comp-a",
      name: "建工甲公司",
      unifiedSocialCreditCode: null,
      isActive: true
    },
    evidenceFile: null,
    registration: {
      id: "reg-v2",
      version: 2,
      balanceYuan: D("5485.0000"),
      asOfDate: "2026-12-01"
    },
    reversalRegistration: null,
    createdBy: { id: "user-cashier", name: "出纳", phone: null },
    confirmedBy: { id: "user-cashier", name: "出纳", phone: null },
    returnedBy: null,
    cancelledBy: null,
    reversedBy: null,
    sourceAllocations: [
      {
        id: "alloc-1",
        bankFeeId: "fee-1",
        sourceBatchId: "batch-daily",
        amountYuan: D("15.0000"),
        sourceBatch: {
          id: "batch-daily",
          lineNo: 2,
          sourceStatus: "non_operating",
          sourceName: "公司日常户头",
          projectStatus: "company_daily",
          projectId: null
        }
      }
    ],
    ...overrides
  };
}

function makeAvailableBalanceMocks(tx: Record<string, unknown>) {
  Object.assign(tx, {
    registeredFundPaymentAllocation: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredFundTransferLine: {
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一标段工程" }])
    }
  });
  if (!tx.fundAccountSourceBatch) {
    tx.fundAccountSourceBatch = {
      findMany: jest.fn().mockResolvedValue([])
    };
  }
  const reg = tx.fundAccountBalanceRegistration as Record<string, unknown> | undefined;
  if (reg && !reg.findMany) {
    reg.findMany = jest.fn().mockResolvedValue([{ id: "reg-v1", version: 1 }]);
  }
}

describe("BankFeeService unit & Batch 2 hook tests", () => {
  describe("options() and RBAC read vs write boundaries", () => {
    it("filters strictly active corporate accounts for cashier/director and blocks finance_accountant", async () => {
      const regSnapshot = makeConfirmedAccountSnapshot();
      const txAccountant = {
        ...makeRoleLookup(["finance_accountant"])
      };
      const serviceAccountant = new BankFeeService(
        { $transaction: jest.fn(async (fn) => fn(txAccountant)) } as never,
        { confirmPassword: jest.fn() } as never,
        { record: jest.fn() } as never,
        {
          resolveActiveRoleScopesInTransaction: jest.fn(async () => ["finance_accountant"])
        } as never
      );
      await expect(serviceAccountant.options("user-acc")).rejects.toThrow(
        ForbiddenException
      );

      const txCashier: Record<string, unknown> = {
        registeredFundAccount: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "acc-comp-a",
              scopeKey: "company:comp-a",
              kind: "company",
              companyEntityId: "comp-a",
              company: {
                id: "comp-a",
                name: "建工甲公司",
                unifiedSocialCreditCode: null,
                isActive: true
              }
            }
          ])
        },
        fundAccountBalanceRegistration: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce(regSnapshot)
            .mockResolvedValueOnce({ version: 1, asOfDate: "2026-12-01" })
            .mockResolvedValueOnce(null)
        }
      };
      makeAvailableBalanceMocks(txCashier);

      const serviceCashier = new BankFeeService(
        { $transaction: jest.fn(async (fn) => fn(txCashier)) } as never,
        { confirmPassword: jest.fn() } as never,
        { record: jest.fn() } as never,
        {
          resolveActiveRoleScopesInTransaction: jest.fn(async () => ["finance_staff"])
        } as never
      );

      const res = await serviceCashier.options("user-cashier");
      expect(res.accounts).toHaveLength(1);
      expect(res.accounts[0]?.scopeKey).toBe("company:comp-a");
      expect(res.accounts[0]?.governance.directConfirmForPostOpening).toBe(true);
      expect(res.accounts[0]?.governance.directConfirmForHistorical).toBe(false);
      expect(res.accounts[0]?.sources[0]?.projectName).toBe("一标段工程");
    });

    it("grants read-only access (list, summary, detail) to finance_accountant", async () => {
      const detail = makeDetailRecord();
      const tx: Record<string, unknown> = {
        bankFeeRegistration: {
          findMany: jest.fn().mockResolvedValue([detail]),
          findUnique: jest.fn().mockResolvedValue(detail)
        },
        fundAccountBalanceRegistration: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce(makeConfirmedAccountSnapshot())
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null),
          findMany: jest.fn().mockResolvedValue([{ id: "reg-v1", version: 1 }])
        },
        fundAccountSourceBatch: {
          findMany: jest.fn().mockResolvedValue([])
        },
        project: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const service = new BankFeeService(
        { $transaction: jest.fn(async (fn) => fn(tx)) } as never,
        { confirmPassword: jest.fn() } as never,
        { record: jest.fn() } as never,
        {
          resolveActiveRoleScopesInTransaction: jest.fn(async () => [
            "finance_accountant"
          ])
        } as never
      );

      const listRes = await service.list("user-acc", {});
      expect(listRes.items).toHaveLength(1);
      expect(listRes.summary.totalConfirmedAmountCents).toBe("1500");

      tx.fundAccountBalanceRegistration = {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(makeConfirmedAccountSnapshot())
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null),
        findMany: jest.fn().mockResolvedValue([{ id: "reg-v1", version: 1 }])
      };
      const detailRes = await service.detail("user-acc", "fee-1");
      expect(detailRes.code).toBe("SXF20261214-001");
      expect(detailRes.availableActions.canReverse).toBe(false);
    });
  });

  describe("registerStandalone()", () => {
    it("rejects public_cash immediately at validation without opening a DB mutation", async () => {
      const txMock = jest.fn();
      const service = new BankFeeService(
        { $transaction: txMock } as never,
        { confirmPassword: jest.fn() } as never,
        { record: jest.fn() } as never,
        { resolveActiveRoleScopesInTransaction: jest.fn() } as never
      );

      await expect(
        service.registerStandalone("user-cashier", {
          scopeKey: "public_cash",
          openingTreatment: "post_opening_deduct",
          feeCategory: "transfer_fee",
          amountYuan: "15.00",
          occurredOn: todayChina(),
          evidenceReference: "非法公现扣费",
          idempotencyKey: "idem-public-cash"
        })
      ).rejects.toThrow(BadRequestException);
      expect(txMock).not.toHaveBeenCalled();
    });

    it("enforces expectedRegistrationId and applies post_opening_deduct directly without password/approval, preserving coveredExecutionIds", async () => {
      const snapshot = makeConfirmedAccountSnapshot({
        coveredExecutionIds: ["exec-1", "exec-2"]
      });
      const detail = makeDetailRecord({ amountCents: 35000n });
      const confirmPassword = jest.fn();
      const auditRecord = jest.fn();

      const buildTx = () => {
        const tx: Record<string, unknown> = {
          registeredFundAccount: {
            findUnique: jest.fn().mockResolvedValue({ id: "acc-comp-a" }),
            update: jest.fn().mockResolvedValue({ id: "acc-comp-a", writeRevision: 2 })
          },
          companyEntity: {
            findUnique: jest
              .fn()
              .mockResolvedValue({ id: "comp-a", name: "建工甲公司", isActive: true })
          },
          bankFeeRegistration: {
            findUnique: jest
              .fn()
              .mockResolvedValueOnce(null)
              .mockResolvedValueOnce(detail),
            findMany: jest.fn().mockResolvedValue([]),
            create: jest.fn().mockResolvedValue(detail)
          },
          fundAccountBalanceRegistration: {
            findFirst: jest
              .fn()
              // loadAccountSnapshot: confirmed, latest, pending
              .mockResolvedValueOnce(snapshot)
              .mockResolvedValueOnce({ version: 1, asOfDate: "2026-12-01" })
              .mockResolvedValueOnce(null)
              // loadAccountReversalContexts on loadFormattedDetail
              .mockResolvedValueOnce(snapshot)
              .mockResolvedValueOnce(null)
              .mockResolvedValueOnce(null),
            findMany: jest.fn().mockResolvedValue([{ id: "reg-v1", version: 1 }]),
            create: jest.fn().mockResolvedValue({ id: "reg-v2" })
          },
          fundAccountSourceBatch: {
            createMany: jest.fn().mockResolvedValue({ count: 3 }),
            findMany: jest.fn().mockResolvedValue([])
          },
          bankFeeSourceAllocation: {
            createMany: jest.fn().mockResolvedValue({ count: 2 })
          },
          $queryRaw: jest.fn().mockResolvedValue([
            {
              id: "acc-comp-a",
              scopeKey: "company:comp-a",
              kind: "company",
              companyEntityId: "comp-a"
            }
          ]),
          $executeRaw: jest.fn().mockResolvedValue(0)
        };
        makeAvailableBalanceMocks(tx);
        return tx;
      };

      let txCall = 0;
      const txs: Array<Record<string, unknown>> = [];
      const service = new BankFeeService(
        {
          $transaction: jest.fn(async (fn) => {
            txCall += 1;
            if (txCall === 1) {
              // existingReplay check
              return fn({
                bankFeeRegistration: {
                  findUnique: jest.fn().mockResolvedValue(null)
                }
              });
            }
            const tx = buildTx();
            txs.push(tx);
            return fn(tx);
          })
        } as never,
        { confirmPassword } as never,
        { record: auditRecord } as never,
        {
          resolveActiveRoleScopesInTransaction: jest.fn(async () => ["finance_staff"])
        } as never
      );

      // Missing expectedRegistrationId
      await expect(
        service.registerStandalone("user-cashier", {
          scopeKey: "company:comp-a",
          openingTreatment: "post_opening_deduct",
          feeCategory: "transfer_fee",
          amountYuan: "350.00",
          occurredOn: todayChina(),
          evidenceReference: "大额转账手续费",
          idempotencyKey: "idem-missing-reg"
        })
      ).rejects.toThrow(BadRequestException);

      // Stale expectedRegistrationId
      txCall = 0;
      await expect(
        service.registerStandalone("user-cashier", {
          scopeKey: "company:comp-a",
          expectedRegistrationId: "stale-reg",
          openingTreatment: "post_opening_deduct",
          feeCategory: "transfer_fee",
          amountYuan: "350.00",
          occurredOn: todayChina(),
          evidenceReference: "大额转账手续费",
          idempotencyKey: "idem-stale-reg"
        })
      ).rejects.toThrow(ConflictException);

      // Valid cashier direct post_opening_deduct (350 yuan -> 300 company_daily + 50 pending, NO password needed)
      txCall = 0;
      await service.registerStandalone("user-cashier", {
        scopeKey: "company:comp-a",
        expectedRegistrationId: "reg-v1",
        openingTreatment: "post_opening_deduct",
        feeCategory: "transfer_fee",
        amountYuan: "350.00",
        occurredOn: todayChina(),
        evidenceReference: "大额转账手续费",
        idempotencyKey: "idem-ok-350"
      });

      expect(confirmPassword).not.toHaveBeenCalled();
      const writeTx = txs.at(-1)!;
      const createRegCall = (
        writeTx.fundAccountBalanceRegistration as { create: jest.Mock }
      ).create.mock.calls[0]?.[0] as {
        data: { kind: string; coveredExecutionIds: string[]; balanceYuan: string };
      };
      expect(createRegCall.data.kind).toBe("bank_fee");
      expect(createRegCall.data.coveredExecutionIds).toEqual(["exec-1", "exec-2"]);
      expect(createRegCall.data.balanceYuan).toBe("5150.0000");

      const allocCreateCall = (
        writeTx.bankFeeSourceAllocation as { createMany: jest.Mock }
      ).createMany.mock.calls[0]?.[0] as {
        data: Array<{ sourceBatchId: string; amountYuan: string }>;
      };
      expect(allocCreateCall.data.map((a) => [a.sourceBatchId, a.amountYuan])).toEqual([
        ["batch-daily", "300.0000"],
        ["batch-pending", "50.0000"]
      ]);
      expect(writeTx.$executeRaw).toHaveBeenCalled();
      expect(auditRecord).toHaveBeenCalledTimes(1);
    });

    it("requires finance_director confirmationPassword for direct included_in_opening effectiveness", async () => {
      const confirmPassword = jest.fn();
      const snapshot = makeConfirmedAccountSnapshot();
      const tx: Record<string, unknown> = {
        registeredFundAccount: {
          findUnique: jest.fn().mockResolvedValue({ id: "acc-comp-a" }),
          update: jest.fn()
        },
        companyEntity: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ id: "comp-a", name: "建工甲公司", isActive: true })
        },
        bankFeeRegistration: {
          findUnique: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn()
        },
        fundAccountBalanceRegistration: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce(snapshot)
            .mockResolvedValueOnce({ version: 1, asOfDate: "2026-12-01" })
            .mockResolvedValueOnce(null)
        },
        $queryRaw: jest.fn().mockResolvedValue([
          {
            id: "acc-comp-a",
            scopeKey: "company:comp-a",
            kind: "company",
            companyEntityId: "comp-a"
          }
        ])
      };

      let callIdx = 0;
      const service = new BankFeeService(
        {
          $transaction: jest.fn(async (fn) => {
            callIdx += 1;
            if (callIdx === 1) {
              return fn({
                bankFeeRegistration: { findUnique: jest.fn().mockResolvedValue(null) }
              });
            }
            return fn(tx);
          })
        } as never,
        { confirmPassword } as never,
        { record: jest.fn() } as never,
        {
          resolveActiveRoleScopesInTransaction: jest.fn(async () => [
            "finance_director"
          ])
        } as never
      );

      await expect(
        service.registerStandalone("user-director", {
          scopeKey: "company:comp-a",
          openingTreatment: "included_in_opening",
          feeCategory: "account_management_fee",
          amountYuan: "30.00",
          occurredOn: "2026-11-30",
          evidenceReference: "历史账户管理费",
          idempotencyKey: "idem-dir-missing-pwd"
        })
      ).rejects.toThrow(BadRequestException);
      expect(confirmPassword).not.toHaveBeenCalled();
    });
  });

  describe("reverse() and cross-correction block", () => {
    it("forbids non-finance_director and enforces cross-correction block", async () => {
      const nonDirectorService = new BankFeeService(
        { $transaction: jest.fn(async (fn) => fn({})) } as never,
        { confirmPassword: jest.fn() } as never,
        { record: jest.fn() } as never,
        {
          resolveActiveRoleScopesInTransaction: jest.fn(async () => ["finance_staff"])
        } as never
      );

      await expect(
        nonDirectorService.reverse("user-cashier", "fee-1", {
          expectedRegistrationId: "reg-v2",
          idempotencyKey: "rev-1",
          reason: "误录冲销",
          confirmationPassword: "secret"
        })
      ).rejects.toThrow(ForbiddenException);

      // Now director hits a subsequent confirmed correction -> ConflictException
      const lockedFee = {
        id: "fee-1",
        code: "SXF20261214-001",
        status: "confirmed",
        revision: 1,
        entryMode: "standalone",
        openingTreatment: "post_opening_deduct",
        accountId: "acc-comp-a",
        amountCents: 1500n,
        createdByUserId: "user-cashier",
        confirmedByUserId: "user-cashier",
        reviewNote: "ok",
        evidenceFileId: null,
        registrationId: "reg-v2",
        reversalRegistrationId: null,
        reversalIdempotencyKey: null,
        reversalReason: null
      };
      const snapshotV3 = makeConfirmedAccountSnapshot({ regId: "reg-v3", version: 3 });

      const tx: Record<string, unknown> = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([lockedFee])
          .mockResolvedValueOnce([
            {
              id: "acc-comp-a",
              scopeKey: "company:comp-a",
              kind: "company",
              companyEntityId: "comp-a"
            }
          ]),
        companyEntity: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ id: "comp-a", name: "建工甲公司", isActive: true })
        },
        registeredFundAccount: { update: jest.fn() },
        fundAccountBalanceRegistration: {
          findFirst: jest
            .fn()
            // loadAccountSnapshot
            .mockResolvedValueOnce(snapshotV3)
            .mockResolvedValueOnce({ version: 3, asOfDate: "2026-12-01" })
            .mockResolvedValueOnce(null)
            // loadAccountReversalContexts (confirmed, pending, maxCorrection)
            .mockResolvedValueOnce(snapshotV3)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ version: 3 }),
          findMany: jest.fn().mockResolvedValue([
            { id: "reg-v1", version: 1 },
            { id: "reg-v2", version: 2 },
            { id: "reg-v3", version: 3 }
          ])
        },
        fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
        bankFeeSourceAllocation: {
          findMany: jest
            .fn()
            .mockResolvedValue([{ sourceBatchId: "batch-daily", amountYuan: D("15.0000") }])
        }
      };

      const directorService = new BankFeeService(
        { $transaction: jest.fn(async (fn) => fn(tx)) } as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
        { record: jest.fn() } as never,
        {
          resolveActiveRoleScopesInTransaction: jest.fn(async () => [
            "finance_director"
          ])
        } as never
      );

      await expect(
        directorService.reverse("user-dir", "fee-1", {
          expectedRegistrationId: "reg-v3",
          idempotencyKey: "rev-blocked",
          reason: "尝试跨更正冲销",
          confirmationPassword: "secret"
        })
      ).rejects.toThrow(new ConflictException(BANK_FEE_CORRECTION_BLOCKED_MESSAGE));
    });
  });

  describe("Batch 2 attached hooks: recordAttachedInTransaction & reverseAttachedInTransaction", () => {
    it("returns null with zero DB operations when bankFeeCents is null/undefined/0", async () => {
      const resolveRoles = jest.fn();
      const tx = {
        bankFeeRegistration: { findUnique: jest.fn() }
      } as never;
      const service = new BankFeeService(
        {} as never,
        {} as never,
        { record: jest.fn() } as never,
        { resolveActiveRoleScopesInTransaction: resolveRoles } as never
      );

      await expect(
        service.recordAttachedInTransaction(tx, {
          actorId: "user-cashier",
          accountId: "acc-comp-a",
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "exec-100",
          bankFeeCents: null,
          occurredOn: todayChina(),
          idempotencyKey: "att-zero-1"
        })
      ).resolves.toBeNull();

      await expect(
        service.recordAttachedInTransaction(tx, {
          actorId: "user-cashier",
          accountId: "acc-comp-a",
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "exec-100",
          bankFeeCents: "0",
          occurredOn: todayChina(),
          idempotencyKey: "att-zero-2"
        })
      ).resolves.toBeNull();

      expect(resolveRoles).not.toHaveBeenCalled();
    });

    it("records attached_to_payment post_opening_deduct preserving coveredExecutionIds and respecting primaryPaymentAllocations + preferredSourceBatchIds", async () => {
      const snapshot = makeConfirmedAccountSnapshot({
        regId: "reg-v1",
        coveredExecutionIds: ["exec-001", "exec-002"]
      });
      const detail = makeDetailRecord({
        entryMode: "attached_to_payment",
        sourceBusinessType: "contract_payment_execution",
        sourceBusinessId: "exec-999",
        sourceBusinessCodeSnapshot: "FK-20261214-009"
      });
      const auditRecord = jest.fn();

      const tx: Record<string, unknown> = {
        bankFeeRegistration: {
          findUnique: jest.fn().mockResolvedValueOnce(null),
          findUniqueOrThrow: jest.fn().mockResolvedValueOnce(detail),
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockResolvedValue(detail)
        },
        companyEntity: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ id: "comp-a", name: "建工甲公司", isActive: true })
        },
        registeredFundAccount: { update: jest.fn() },
        fundAccountBalanceRegistration: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce(snapshot)
            .mockResolvedValueOnce({ version: 1, asOfDate: "2026-12-01" })
            .mockResolvedValueOnce(null),
          findMany: jest.fn().mockResolvedValue([{ id: "reg-v1", version: 1 }]),
          create: jest.fn().mockResolvedValue({ id: "reg-v2" })
        },
        fundAccountSourceBatch: {
          findMany: jest.fn().mockResolvedValue([]),
          createMany: jest.fn().mockResolvedValue({ count: 3 })
        },
        bankFeeSourceAllocation: {
          createMany: jest.fn().mockResolvedValue({ count: 2 })
        },
        $queryRaw: jest.fn().mockResolvedValue([
          {
            id: "acc-comp-a",
            scopeKey: "company:comp-a",
            kind: "company",
            companyEntityId: "comp-a"
          }
        ]),
        $executeRaw: jest.fn().mockResolvedValue(0)
      };
      makeAvailableBalanceMocks(tx);

      const service = new BankFeeService(
        {} as never,
        {} as never,
        { record: auditRecord } as never,
        {
          resolveActiveRoleScopesInTransaction: jest.fn(async () => ["finance_staff"])
        } as never
      );

      // Suppose primary payment already committed/pending-used 280 from company_daily,
      // leaving 20 in daily + 200 in pending; fee is 50 -> 20 from daily + 30 from pending
      const created = await service.recordAttachedInTransaction(tx as never, {
        actorId: "user-cashier",
        accountId: "acc-comp-a",
        expectedRegistrationId: "reg-v1",
        sourceBusinessType: "contract_payment_execution",
        sourceBusinessId: "exec-999",
        sourceBusinessCodeSnapshot: "FK-20261214-009",
        bankFeeCents: 5000n,
        openingTreatment: "post_opening_deduct",
        feeCategory: "transfer_fee",
        occurredOn: todayChina(),
        primaryPaymentAllocations: [
          { sourceBatchId: "batch-daily", amountYuan: "280.0000" }
        ],
        preferredSourceBatchIds: ["batch-proj"],
        idempotencyKey: "att-exec-999"
      });

      expect(created?.entryMode).toBe("attached_to_payment");
      const createRegCall = (
        tx.fundAccountBalanceRegistration as { create: jest.Mock }
      ).create.mock.calls[0]?.[0] as {
        data: { kind: string; coveredExecutionIds: string[]; balanceYuan: string };
      };
      expect(createRegCall.data.kind).toBe("bank_fee");
      expect(createRegCall.data.coveredExecutionIds).toEqual(["exec-001", "exec-002"]);
      // Reconciled batches had 5500 total before primary pending; minus 50 fee = 5450
      expect(createRegCall.data.balanceYuan).toBe("5450.0000");

      const allocCreateCall = (
        tx.bankFeeSourceAllocation as { createMany: jest.Mock }
      ).createMany.mock.calls[0]?.[0] as {
        data: Array<{ sourceBatchId: string; amountYuan: string }>;
      };
      expect(allocCreateCall.data.map((a) => [a.sourceBatchId, a.amountYuan])).toEqual([
        ["batch-daily", "20.0000"],
        ["batch-pending", "30.0000"]
      ]);
      expect(auditRecord).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "fund_account.bank_fee.register_attached"
        })
      );
    });

    it("reverseAttachedInTransaction no-ops cleanly when parent payment has no attached bank fee", async () => {
      const tx = {
        bankFeeRegistration: { findUnique: jest.fn().mockResolvedValue(null) }
      } as never;
      const service = new BankFeeService(
        {} as never,
        {} as never,
        { record: jest.fn() } as never,
        {
          resolveActiveRoleScopesInTransaction: jest.fn(async () => [
            "finance_director"
          ])
        } as never
      );

      await expect(
        service.reverseAttachedInTransaction(tx, {
          actorId: "user-dir",
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "exec-no-fee",
          reason: "更正冲销",
          idempotencyKey: "rev-att-none"
        })
      ).resolves.toBeNull();
    });
  });
});
