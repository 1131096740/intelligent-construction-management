import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  extractCoveredTakeoverIdFromFact,
  loadUncoveredHistoricalAdvanceTakeovers
} from "../operating-projection/historical-advance-takeover-fallback";
import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  ContractTakeoverHistoricalPaymentOperatingSourceAdapter,
  simpleTakeoverOpeningPaidCorrectionSourceBusinessId,
  simpleTakeoverOpeningPaidSourceBusinessId
} from "./contract-takeover-operating-source.adapter";
import { ContractSimpleTakeoverCorrectionService } from "./contract-simple-takeover-correction.service";

const mockAssertCanBindPrivateFileInTransaction = jest.fn(async () => ({
  id: "file-bound",
  storageStatus: "active",
  uploadedByUserId: "actor",
  contentSha256: null
}));

jest.mock("../file/file-business-binding", () => ({
  assertCanBindPrivateFileInTransaction: (...args: unknown[]) =>
    mockAssertCanBindPrivateFileInTransaction(...(args as []))
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const TAKEOVER_ID = "22222222-2222-4222-8222-222222222222";
const CONTRACT_ID = "33333333-3333-4333-8333-333333333333";
const VERSION_ID = "44444444-4444-4444-8444-444444444444";
const SETTLEMENT_ID = "55555555-5555-4555-8555-555555555555";
const FILE_ID_1 = "66666666-6666-4666-8666-666666666666";
const FILE_ID_2 = "77777777-7777-4777-8777-777777777777";
const CORRECTION_ID_1 = "88888888-8888-4888-8888-888888888888";

function createHarness(options: {
  contractTypeKey?: string;
  contractRelationship?: "in_ledger" | "affiliate" | "upward";
  amountLimitType?: string;
  amountCents?: bigint;
  historicalSettledCents?: bigint;
  historicalPaidCents?: bigint;
  historicalAdvancePaidCents?: bigint;
  historicalAdvanceDeductedCents?: bigint;
  openingSettlementPaidCents?: bigint;
  openingSettlementPayableCents?: bigint;
  paymentRequests?: Array<{
    id: string;
    settlementId: string | null;
    status: string;
    requestedAmountCents: bigint;
    approvedAmountCents: bigint | null;
    paidAmountCents: bigint;
    remainingWithdrawnCents?: bigint | null;
  }>;
  advanceAccount?: {
    id: string;
    openingCents: bigint;
    balanceCents: bigint;
    revision: number;
  } | null;
  operatingLedgerEnabled?: boolean;
  existingOriginalOperatingFactId?: string | null;
  settlementMode?: "settlement_required" | "direct_payment";
  rolesByUser?: Record<string, string[]>;
  superAdminUsers?: string[];
} = {}) {
  const relationship = options.contractRelationship ?? "in_ledger";
  const contractTypeKey = options.contractTypeKey ?? "material_purchase";
  const settlementMode =
    options.settlementMode ??
    (contractTypeKey === "general_direct_payment" ? "direct_payment" : "settlement_required");
  const isSettlement = settlementMode === "settlement_required";
  const amountLimitType = options.amountLimitType ?? "capped";
  const amountCents = options.amountCents ?? 100_000_00n;
  const settledCents = isSettlement ? (options.historicalSettledCents ?? 60_000_00n) : 0n;
  const paidCents = options.historicalPaidCents ?? 40_000_00n;
  const advancePaidCents = options.historicalAdvancePaidCents ?? 0n;
  const advanceDeductedCents = options.historicalAdvanceDeductedCents ?? 0n;
  const activatedAt = new Date("2026-10-01T08:00:00.000Z");

  const state = {
    takeover: {
      id: TAKEOVER_ID,
      projectId: PROJECT_ID,
      takeoverBatchId: null,
      contractId: CONTRACT_ID,
      contractVersionId: VERSION_ID,
      paymentTermsVersionId: "ptv-1",
      takeoverLevel: "A",
      takeoverStatus: "confirmed",
      activatedAt,
      activatedByUserId: "contract-director-1",
      confirmedByUserId: "contract-director-1",
      confirmedAt: activatedAt,
      historicalSettledCents: settledCents,
      historicalPaidCents: paidCents,
      historicalAdvancePaidCents: advancePaidCents,
      historicalAdvanceDeductedCents: advanceDeductedCents,
      historicalInitialSettlementId: isSettlement && settledCents > 0n ? SETTLEMENT_ID : null,
      historicalBalanceConfirmedAt: activatedAt
    },
    contract: {
      id: CONTRACT_ID,
      projectId: PROJECT_ID,
      code: "HT-2026-001",
      temporaryCode: "HT-2026-001",
      name: "历史钢材采购合同",
      contractTypeKey,
      counterparty: "钢材供应商",
      companyEntityName: "我方建工公司",
      source: "historical_takeover"
    },
    version: {
      id: VERSION_ID,
      contractId: CONTRACT_ID,
      versionNo: 1,
      status: "effective",
      settlementMode,
      draftRevision: 2,
      numericProtocolVersion: 2,
      amountLimitType,
      amountCents: amountLimitType === "unlimited" ? 0n : amountCents,
      amountYuan: amountLimitType === "unlimited" ? null : new Prisma.Decimal(amountCents.toString()).div(100),
      signingSubjectType: relationship === "affiliate" ? "affiliate" : "our_company",
      companyEntityIdSnapshot: relationship === "affiliate" ? null : "comp-1",
      companyEntityVersionId: relationship === "affiliate" ? null : "comp-v1",
      companyEntityNameSnapshot: relationship === "affiliate" ? null : "我方建工公司",
      affiliateAssignmentId: relationship === "affiliate" ? "aff-assign-1" : null,
      affiliateBusinessPartyVersionId: relationship === "affiliate" ? "aff-bpv-1" : null,
      affiliateNameSnapshot: relationship === "affiliate" ? "总包施工企业" : null,
      draftData: {
        historicalTakeover: true,
        relationship: relationship === "upward" ? "upward" : relationship === "affiliate" ? "outside" : "inside",
        ...(relationship === "upward"
          ? {
              historicalUpwardAuthority: {
                affiliate: {
                  assignmentId: "aff-assign-1",
                  businessPartyVersionId: "aff-bpv-1",
                  name: "总包施工企业"
                },
                companyEntityId: "comp-1",
                companyEntityVersionId: "comp-v1",
                companyName: "我方建工公司"
              }
            }
          : {}),
        simpleForm: { contractRelationship: relationship },
        simpleTakeover: {
          entry: "simple_takeover",
          historicalSettledYuan: Number(settledCents) / 100,
          historicalPaidYuan: Number(paidCents + advancePaidCents) / 100,
          signedScanIds: ["scan-1"]
        }
      } as Record<string, unknown>
    },
    settlement:
      isSettlement && settledCents > 0n
        ? {
            id: SETTLEMENT_ID,
            payableAmountCents: options.openingSettlementPayableCents ?? settledCents,
            paidAmountCents: options.openingSettlementPaidCents ?? paidCents,
            status: "effective"
          }
        : null,
    advanceAccount:
      options.advanceAccount !== undefined
        ? options.advanceAccount
        : relationship !== "upward" && isSettlement && advancePaidCents > 0n
          ? {
              id: "bal-acc-1",
              openingCents: advancePaidCents,
              balanceCents: advancePaidCents - advanceDeductedCents,
              revision: 1
            }
          : null,
    balanceEntries: [] as Array<Record<string, unknown>>,
    corrections: [] as Array<Record<string, unknown>>,
    operatingFacts: new Map<string, { id: string; projectId: string; entryKind: string }>(),
    appendedOperatingCalls: [] as Array<{ input: unknown; entryKind: string; actorUserId: string }>,
    auditCalls: [] as Array<{ action: string; metadata?: Record<string, unknown> }>,
    independentApprovals: [] as Array<Record<string, unknown>>,
    rejectedNotices: [] as Array<Record<string, unknown>>,
    dutyNotices: [] as Array<Record<string, unknown>>,
    fundAccountMutations: 0
  };

  if (options.existingOriginalOperatingFactId) {
    state.operatingFacts.set(
      `${CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE}:${simpleTakeoverOpeningPaidSourceBusinessId(TAKEOVER_ID)}`,
      {
        id: options.existingOriginalOperatingFactId,
        projectId: PROJECT_ID,
        entryKind: "original"
      }
    );
  }

  const rolesByUser: Record<string, string[]> = {
    "finance-staff-1": ["finance_staff"],
    "finance-director-1": ["finance_director"],
    "finance-accountant-1": ["finance_accountant"],
    "contract-staff-1": ["contract_staff"],
    "super-admin-1": ["super_admin"],
    ...(options.rolesByUser ?? {})
  };
  const superAdmins = new Set(options.superAdminUsers ?? ["super-admin-1"]);

  const tx: Record<string, unknown> = {
    $queryRaw: jest.fn(async (sql: { strings?: readonly string[]; values?: readonly unknown[] }) => {
      const text = (sql?.strings ?? []).join(" ");
      if (text.includes('FROM "ContractTakeoverCorrection"')) {
        const id = sql.values?.[0];
        const found = state.corrections.find((item) => item.id === id);
        return found ? [found] : [];
      }
      if (text.includes('FROM "Settlement"')) {
        return state.settlement ? [state.settlement] : [];
      }
      if (text.includes('FROM "ContractTakeoverBalanceAccount"')) {
        return state.advanceAccount ? [state.advanceAccount] : [];
      }
      return [{ id: TAKEOVER_ID }];
    }),
    project: {
      findUnique: jest.fn(async () => ({
        id: PROJECT_ID,
        operatingLedgerEffectiveDate: options.operatingLedgerEnabled
          ? new Date("2026-09-01T00:00:00.000Z")
          : null
      }))
    },
    projectAffiliateAssignment: {
      findFirst: jest.fn(async () => ({
        id: "aff-assign-1",
        businessPartyVersionId: "aff-bpv-1",
        affiliateNameSnapshot: "总包施工企业",
        affiliateCreditCodeSnapshot: "91530100AFF0001"
      }))
    },
    contractTakeover: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === TAKEOVER_ID ? state.takeover : null
      ),
      findFirst: jest.fn(async ({ where }: { where: { id?: string } }) =>
        !where.id || where.id === TAKEOVER_ID ? state.takeover : null
      ),
      updateMany: jest.fn(
        async ({
          data
        }: {
          data: { historicalPaidCents: bigint; historicalAdvancePaidCents: bigint };
        }) => {
          state.takeover = { ...state.takeover, ...data };
          return { count: 1 };
        }
      )
    },
    contract: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === CONTRACT_ID ? state.contract : null
      )
    },
    contractVersion: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === VERSION_ID ? state.version : null
      ),
      update: jest.fn(async ({ data }: { data: { draftData: Record<string, unknown> } }) => {
        state.version = { ...state.version, draftData: data.draftData };
        return state.version;
      })
    },
    contractSignedChange: {
      findMany: jest.fn(async () => [])
    },
    contractPartySnapshot: {
      findFirst: jest.fn(async () => ({
        businessPartyVersionId: "party-b-v1",
        snapshot: { name: "钢材供应商" }
      }))
    },
    settlement: {
      findUnique: jest.fn(async () => state.settlement),
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(
        async ({ data }: { data: { paidAmountCents: bigint; status: string } }) => {
          if (!state.settlement) return { count: 0 };
          state.settlement = { ...state.settlement, ...data };
          return { count: 1 };
        }
      )
    },
    paymentRequest: {
      findMany: jest.fn(async () => options.paymentRequests ?? [])
    },
    projectProxyPayment: {
      findMany: jest.fn(async () => [])
    },
    contractProxyExecution: {
      findMany: jest.fn(async () => [])
    },
    temporaryContractAdvance: {
      findMany: jest.fn(async () => [])
    },
    contractTakeoverBalanceAccount: {
      findUnique: jest.fn(async () => state.advanceAccount),
      create: jest.fn(
        async ({
          data
        }: {
          data: { openingCents: bigint; balanceCents: bigint };
        }) => {
          state.advanceAccount = {
            id: "bal-acc-created",
            openingCents: data.openingCents,
            balanceCents: data.balanceCents,
            revision: 1
          };
          return { id: state.advanceAccount.id };
        }
      ),
      updateMany: jest.fn(
        async ({
          data
        }: {
          data: { balanceCents: bigint; revision: { increment: number } };
        }) => {
          if (!state.advanceAccount) return { count: 0 };
          state.advanceAccount = {
            ...state.advanceAccount,
            balanceCents: data.balanceCents,
            revision: state.advanceAccount.revision + data.revision.increment
          };
          return { count: 1 };
        }
      )
    },
    contractTakeoverBalanceEntry: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.balanceEntries.push(data);
        return { id: `bal-entry-${state.balanceEntries.length}` };
      })
    },
    contractTakeoverCorrection: {
      findUnique: jest.fn(
        async ({ where }: { where: { id?: string; applicationIdempotencyKey?: string } }) =>
          state.corrections.find(
            (item) =>
              (where.id && item.id === where.id) ||
              (where.applicationIdempotencyKey &&
                item.applicationIdempotencyKey === where.applicationIdempotencyKey)
          ) ?? null
      ),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
        const found = state.corrections.find((item) => item.id === where.id);
        if (!found) throw new Error("not found");
        return found;
      }),
      findFirst: jest.fn(
        async ({ where }: { where: { status?: string; takeoverId?: string } }) =>
          state.corrections.find(
            (item) =>
              (!where.takeoverId || item.takeoverId === where.takeoverId) &&
              (!where.status || item.status === where.status)
          ) ?? null
      ),
      findMany: jest.fn(
        async ({ where }: { where?: { status?: string; takeoverId?: string } }) =>
          state.corrections.filter(
            (item) =>
              (!where?.takeoverId || item.takeoverId === where.takeoverId) &&
              (!where?.status || item.status === where.status)
          )
      ),
      count: jest.fn(
        async ({ where }: { where?: { status?: string } }) =>
          state.corrections.filter(
            (item) => !where?.status || item.status === where.status
          ).length
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const created = {
          id: state.corrections.length === 0 ? CORRECTION_ID_1 : `corr-${state.corrections.length + 1}`,
          createdAt: new Date("2026-10-10T10:00:00.000Z"),
          reviewedByUserId: null,
          reviewedAt: null,
          reviewComment: null,
          appliedByUserId: null,
          appliedAt: null,
          ...data
        };
        state.corrections.push(created);
        return created;
      }),
      updateMany: jest.fn(
        async ({
          where,
          data
        }: {
          where: { id: string; status: string };
          data: Record<string, unknown>;
        }) => {
          const item = state.corrections.find(
            (row) => row.id === where.id && row.status === where.status
          );
          if (!item) return { count: 0 };
          Object.assign(item, data);
          return { count: 1 };
        }
      )
    },
    operatingFact: {
      findUnique: jest.fn(
        async ({
          where
        }: {
          where: { sourceType_sourceBusinessId: { sourceType: string; sourceBusinessId: string } };
        }) => {
          const key = `${where.sourceType_sourceBusinessId.sourceType}:${where.sourceType_sourceBusinessId.sourceBusinessId}`;
          return state.operatingFacts.get(key) ?? null;
        }
      )
    },
    approvalInstance: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.independentApprovals.push(data);
        return { id: "app-inst-1" };
      }),
      update: jest.fn(async () => ({ id: "app-inst-1" }))
    },
    approvalNodeTask: {
      create: jest.fn(async () => ({ id: "task-1" }))
    },
    approvalActionLog: {
      create: jest.fn(async () => ({ id: "log-1" }))
    },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: where.id,
        isActive: true,
        signatureFileId: null,
        passwordHash: "hash"
      })),
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({ id, name: `用户-${id}`, phone: "13800000000" }))
      )
    },
    position: {
      findUnique: jest.fn(async ({ where }: { where: { key: string } }) => ({
        id: `pos-${where.key}`,
        key: where.key
      })),
      findMany: jest.fn(async ({ where }: { where: { id?: { in: string[] } } }) =>
        (where.id?.in ?? []).map((id) => ({ id, key: id.replace(/^pos-/u, "") }))
      )
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where?: { userId?: string; positionId?: string } }) => {
        if (where?.userId) {
          return (rolesByUser[where.userId] ?? []).map((role) => ({
            positionId: `pos-${role}`,
            position: { key: role }
          }));
        }
        return [{ userId: "finance-director-1" }];
      }),
      findFirst: jest.fn(async ({ where }: { where?: { userId?: string } }) =>
        where?.userId && superAdmins.has(where.userId) ? { id: "sa-pos" } : null
      )
    },
    projectMember: {
      findMany: jest.fn(async () => [])
    },
    fileObject: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({ id, originalName: `依据-${id.slice(0, 6)}.pdf` }))
      )
    },
    registeredFundAccount: {
      update: jest.fn(async () => {
        state.fundAccountMutations += 1;
        throw new Error("严禁触碰当前资金账户");
      })
    },
    fundAccountBalanceRegistration: {
      create: jest.fn(async () => {
        state.fundAccountMutations += 1;
        throw new Error("严禁写入资金账户余额流水");
      })
    }
  };

  const prisma = {
    ...tx,
    $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
  };

  const visibleProjectsByUser: Record<string, string[]> = {
    "other-project-director": ["99999999-9999-4999-8999-999999999999"]
  };
  const rolesWithExtras: Record<string, string[]> = {
    ...rolesByUser,
    "finance-director-2": ["finance_director"],
    "other-project-director": ["finance_director"]
  };
  const visibility = {
    visibleProjectIds: jest.fn(async (userId: string) => visibleProjectsByUser[userId] ?? [PROJECT_ID]),
    visibleProjectIdsInTransaction: jest.fn(
      async (_tx: unknown, userId: string) => visibleProjectsByUser[userId] ?? [PROJECT_ID]
    ),
    businessProjectIdsInTransaction: jest.fn(
      async (_tx: unknown, userId: string) => visibleProjectsByUser[userId] ?? [PROJECT_ID]
    ),
    effectiveRoleKeys: jest.fn(async (userId: string) => rolesWithExtras[userId] ?? []),
    effectiveRoleScopesInTransaction: jest.fn(async (_tx: unknown, userId: string) => ({
      globalRoleKeys: rolesWithExtras[userId] ?? [],
      projectRoleKeys: []
    }))
  };
  const files = {
    getFileBuffer: jest.fn(async () => ({ buffer: Buffer.from("%PDF-1.4") }))
  };
  const audit = {
    record: jest.fn(async (_tx: unknown, payload: { action: string; metadata?: Record<string, unknown> }) => {
      state.auditCalls.push(payload);
    })
  };
  const freeze = {
    assertCanWrite: jest.fn()
  };
  const auth = {
    confirmPassword: jest.fn(async (_userId: string, password: string) => {
      if (password !== "correct-pass") {
        throw new BadRequestException("当前登录密码不正确");
      }
    }),
    verifyPasswordOutOfTx: jest.fn(async (_userId: string, password: string) => {
      if (password !== "correct-pass") {
        throw new BadRequestException("当前登录密码不正确");
      }
      return { verifiedAt: new Date() };
    })
  };
  const operatingLedger = {
    appendConfirmedSourceInTransaction: jest.fn(
      async (_tx: unknown, input: { sourceBusinessId: string }, actorUserId: string, entryKind: string) => {
        state.appendedOperatingCalls.push({ input, entryKind, actorUserId });
        state.operatingFacts.set(
          `${CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE}:${input.sourceBusinessId}`,
          {
            id: `op-fact-${state.appendedOperatingCalls.length}`,
            projectId: PROJECT_ID,
            entryKind
          }
        );
        return { id: `op-fact-${state.appendedOperatingCalls.length}` };
      }
    )
  };
  const independentNotices = {
    queueDuty: jest.fn(async (_tx: unknown, payload: Record<string, unknown>) => {
      state.dutyNotices.push(payload);
    }),
    queueRejection: jest.fn(async (_tx: unknown, payload: Record<string, unknown>) => {
      state.rejectedNotices.push(payload);
    }),
    afterCommit: jest.fn(async () => undefined)
  };

  const service = new ContractSimpleTakeoverCorrectionService(
    prisma as never,
    visibility as never,
    files as never,
    audit as never,
    freeze as never,
    auth as never,
    operatingLedger as never,
    independentNotices as never
  );

  return { service, state, tx, files, auth, operatingLedger };
}

describe("ContractSimpleTakeoverCorrectionService", () => {
  it("严格拦截会计、技术管理员和非财务岗发起，以及非财务主管复核", async () => {
    const { service } = createHarness();
    const dto = {
      correctedHistoricalPaidCents: "5000000",
      reason: "漏记一笔历史银行付款",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-perm-check-0001"
    };

    await expect(service.submit(TAKEOVER_ID, "finance-accountant-1", dto)).rejects.toThrow(
      ForbiddenException
    );
    await expect(service.submit(TAKEOVER_ID, "super-admin-1", dto)).rejects.toThrow(
      ForbiddenException
    );
    await expect(service.submit(TAKEOVER_ID, "contract-staff-1", dto)).rejects.toThrow(
      ForbiddenException
    );

    const submitted = await service.submit(TAKEOVER_ID, "finance-staff-1", dto);
    expect(submitted.status).toBe("submitted");

    await expect(
      service.review(TAKEOVER_ID, submitted.id, "finance-staff-1", {
        decision: "approve",
        confirmationPassword: "correct-pass"
      })
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.review(TAKEOVER_ID, submitted.id, "finance-accountant-1", {
        decision: "reject",
        reviewComment: "会计不得复核"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("支持财务主管自审（必填自审原因与登录密码），也支持驳回并允许重提", async () => {
    const { service, state } = createHarness();
    const submitted = await service.submit(TAKEOVER_ID, "finance-director-1", {
      correctedHistoricalPaidCents: "4500000",
      reason: "核对银行回单后调增历史已付",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-self-review-0001"
    });

    // 自审缺自审原因 -> 拦截
    await expect(
      service.review(TAKEOVER_ID, submitted.id, "finance-director-1", {
        decision: "approve",
        confirmationPassword: "correct-pass"
      })
    ).rejects.toThrow(BadRequestException);

    // 驳回后释放待复核占位
    const rejected = await service.review(TAKEOVER_ID, submitted.id, "finance-director-1", {
      decision: "reject",
      reviewComment: "附件模糊请重传"
    });
    expect(rejected.status).toBe("rejected");
    expect(state.rejectedNotices).toHaveLength(1);

    // 重新发起并携带自审原因 + 密码复核通过
    const resubmitted = await service.submit(TAKEOVER_ID, "finance-director-1", {
      correctedHistoricalPaidCents: "4500000",
      reason: "补传清晰银行回单",
      attachmentFileId: FILE_ID_2,
      applicationIdempotencyKey: "idem-self-review-0002"
    });
    const approved = await service.review(TAKEOVER_ID, resubmitted.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass",
      selfReviewReason: "财务主管直接核账自审确认"
    });
    expect(approved.status).toBe("confirmed");
    expect(state.takeover.historicalPaidCents).toBe(45_000_00n);
    expect(state.fundAccountMutations).toBe(0);
  });

  it("拦截超固定总价合同上限（含系统内已付/在途）与超 HT-OPEN 期初结算可付上限，并同步重算 HT-OPEN 状态", async () => {
    const { service, state } = createHarness({
      amountCents: 100_000_00n,
      historicalSettledCents: 60_000_00n,
      historicalPaidCents: 30_000_00n,
      openingSettlementPaidCents: 40_000_00n, // 30k historical + 10k system paid on HT-OPEN
      paymentRequests: [
        {
          id: "pr-1",
          settlementId: SETTLEMENT_ID,
          status: "partially_paid",
          requestedAmountCents: 20_000_00n,
          approvedAmountCents: 20_000_00n,
          paidAmountCents: 10_000_00n // 10k paid + 10k in-flight on HT-OPEN
        }
      ]
    });

    // HT-OPEN payable=60k, systemPaid=10k, inFlight=10k => max normal is 40k.
    // Trying 45k -> newNormal=45k => 45k + 10k + 10k = 65k > 60k => blocked!
    await expect(
      service.submit(TAKEOVER_ID, "finance-staff-1", {
        correctedHistoricalPaidCents: "4500000",
        reason: "尝试超期初结算上限",
        attachmentFileId: FILE_ID_1,
        applicationIdempotencyKey: "idem-ht-open-over-001"
      })
    ).rejects.toThrow("超过历史期初结算可付总额");

    // 40k is right on the boundary: nextSettlementPaid = 40k + 10k = 50k (< 60k payable, +10k inFlight = 60k) -> allowed!
    const ok = await service.submit(TAKEOVER_ID, "finance-staff-1", {
      correctedHistoricalPaidCents: "4000000",
      reason: "核对后调整至边界内",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-ht-open-ok-001"
    });
    await service.review(TAKEOVER_ID, ok.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(state.settlement?.paidAmountCents).toBe(50_000_00n);
    expect(state.settlement?.status).toBe("partially_paid");
  });

  it("结算类超结形成/调减历史预付时同步维护 BalanceAccount 与正数流水，且严禁调低至已抵扣预付以下", async () => {
    const { service, state } = createHarness({
      amountCents: 200_000_00n,
      historicalSettledCents: 60_000_00n,
      historicalPaidCents: 50_000_00n,
      historicalAdvancePaidCents: 0n,
      historicalAdvanceDeductedCents: 0n,
      existingOriginalOperatingFactId: "orig-fact-1",
      operatingLedgerEnabled: true
    });

    // 1. 调增 50k -> 80k：normal 50k->60k (+10k)，advance 0->20k (+20k，新建 BalanceAccount + 正数流水)
    const sub1 = await service.submit(TAKEOVER_ID, "finance-staff-1", {
      correctedHistoricalPaidCents: "8000000",
      reason: "补录超结历史预付款",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-adv-create-0001"
    });
    await service.review(TAKEOVER_ID, sub1.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(state.takeover.historicalPaidCents).toBe(60_000_00n);
    expect(state.takeover.historicalAdvancePaidCents).toBe(20_000_00n);
    expect(state.settlement?.status).toBe("paid");
    expect(state.advanceAccount).toMatchObject({
      openingCents: 20_000_00n,
      balanceCents: 20_000_00n
    });
    expect(state.balanceEntries).toHaveLength(1);
    expect(state.balanceEntries[0]).toMatchObject({
      entryKind: "correction",
      amountCents: 20_000_00n
    });
    expect(state.appendedOperatingCalls).toHaveLength(1);
    expect(state.appendedOperatingCalls[0]).toMatchObject({
      entryKind: "correction",
      actorUserId: "finance-director-1",
      input: expect.objectContaining({
        amountCents: 30_000_00n,
        direction: "outflow",
        impacts: [
          expect.objectContaining({
            impactKind: "payable_decrease",
            amountCents: 10_000_00n,
            direction: "decrease"
          })
        ],
        sourceSnapshot: expect.objectContaining({
          normalDeltaCents: "1000000",
          advanceDeltaCents: "2000000",
          bookingDeltaCents: "3000000"
        })
      })
    });

    // 2. 模拟后续结算抵扣了 15k 历史预付（剩余 balanceCents = 5k）
    state.takeover.historicalAdvanceDeductedCents = 15_000_00n;
    state.advanceAccount!.balanceCents = 5_000_00n;

    // 尝试调减总已付至 70k（新预付 10k < 已抵扣 15k）-> 硬拦截！
    await expect(
      service.submit(TAKEOVER_ID, "finance-staff-1", {
        correctedHistoricalPaidCents: "7000000",
        reason: "尝试低于已抵扣预付",
        attachmentFileId: FILE_ID_2,
        applicationIdempotencyKey: "idem-adv-under-0001"
      })
    ).rejects.toThrow("不能低于后续结算已抵扣的预付款金额");

    // 调减至 75k（新预付 15k == 已抵扣 15k，balanceCents -> 0）-> 允许，流水存正数 5k
    const sub2 = await service.submit(TAKEOVER_ID, "finance-staff-1", {
      correctedHistoricalPaidCents: "7500000",
      reason: "调减未抵扣的历史预付部分",
      attachmentFileId: FILE_ID_2,
      applicationIdempotencyKey: "idem-adv-reduce-0001"
    });
    await service.review(TAKEOVER_ID, sub2.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(state.takeover.historicalAdvancePaidCents).toBe(15_000_00n);
    expect(state.advanceAccount?.balanceCents).toBe(0n);
    expect(state.balanceEntries).toHaveLength(2);
    expect(state.balanceEntries[1]).toMatchObject({
      entryKind: "correction",
      amountCents: 5_000_00n // 满足 DB CHECK amountCents > 0
    });
    // P1-B #1: normalDelta 为 0 但 advanceDelta = -5k 时必须补写 advance_opening_paid_notice 经营更正事实，防历史已付漂移
    expect(state.appendedOperatingCalls).toHaveLength(2);
    expect(state.appendedOperatingCalls[1]).toMatchObject({
      entryKind: "correction",
      actorUserId: "finance-director-1",
      input: expect.objectContaining({
        amountCents: 5_000_00n,
        direction: "inflow",
        factKind: "downstream_payment",
        impacts: [
          expect.objectContaining({
            impactKind: "evidence_gap_notice",
            direction: "notice",
            amountCents: 5_000_00n
          })
        ],
        sourceSnapshot: expect.objectContaining({
          normalDeltaCents: "0",
          advanceDeltaCents: "-500000",
          bookingDeltaCents: "-500000"
        })
      })
    });
  });

  it("历史直接付款合同（legacy other + settlementMode=direct_payment）归档期初为 0 时首次调增写入 original 经营成本事实，二次调减写入 decrease 成本更正并保持重放一致", async () => {
    const { service, state, tx } = createHarness({
      contractTypeKey: "other",
      settlementMode: "direct_payment",
      contractRelationship: "in_ledger",
      amountCents: 100_000_00n,
      historicalSettledCents: 0n,
      historicalPaidCents: 0n,
      operatingLedgerEnabled: true,
      existingOriginalOperatingFactId: null
    });

    // 1. 0 -> 30k：首次产生原事实（entryKind: "original", confirmed_cost/increase）
    const sub1 = await service.submit(TAKEOVER_ID, "finance-staff-1", {
      correctedHistoricalPaidCents: "3000000",
      reason: "接管时漏填通用合同历史已付",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-generic-zero-up-1"
    });
    await service.review(TAKEOVER_ID, sub1.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(state.appendedOperatingCalls).toHaveLength(1);
    expect(state.appendedOperatingCalls[0].entryKind).toBe("original");
    const firstInput = state.appendedOperatingCalls[0].input as {
      sourceBusinessId: string;
      impacts: Array<{ impactKind: string; direction: string; amountCents: bigint }>;
    };
    expect(firstInput.sourceBusinessId).toBe(
      simpleTakeoverOpeningPaidCorrectionSourceBusinessId(sub1.id)
    );
    expect(firstInput.impacts[0]).toMatchObject({
      impactKind: "confirmed_cost",
      direction: "increase",
      amountCents: 30_000_00n
    });

    // 2. 30k -> 18k：二次更正（entryKind: "correction", adjustsFactId 指向首次事实，confirmed_cost/decrease）
    const sub2 = await service.submit(TAKEOVER_ID, "finance-staff-1", {
      correctedHistoricalPaidCents: "1800000",
      reason: "扣除多计的一笔历史付款",
      attachmentFileId: FILE_ID_2,
      applicationIdempotencyKey: "idem-generic-down-2"
    });
    await service.review(TAKEOVER_ID, sub2.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(state.appendedOperatingCalls).toHaveLength(2);
    expect(state.appendedOperatingCalls[1].entryKind).toBe("correction");
    const secondInput = state.appendedOperatingCalls[1].input as {
      adjustsFactId: string;
      impacts: Array<{ impactKind: string; direction: string; amountCents: bigint }>;
    };
    expect(secondInput.adjustsFactId).toBe("op-fact-1");
    expect(secondInput.impacts[0]).toMatchObject({
      impactKind: "confirmed_cost",
      direction: "decrease",
      amountCents: 12_000_00n
    });

    // 3. 验证适配器重放：原 simple-opening-paid:<takeoverId> 扣回累计差额(+30k-12k=+18k) 后还原为 0，返回 null（绝不重复计入）
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const origSnap = await adapter.readSourceSnapshot(tx as never, {
      projectId: PROJECT_ID,
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId(TAKEOVER_ID)
    });
    expect(origSnap).toBeNull();
  });

  it("对上结算合同调减历史已收时正确写入 receivable_increase（恢复内部应收）且不建 BalanceAccount", async () => {
    const { service, state } = createHarness({
      contractTypeKey: "material_purchase",
      contractRelationship: "upward",
      amountCents: 100_000_00n,
      historicalSettledCents: 80_000_00n,
      historicalPaidCents: 50_000_00n,
      operatingLedgerEnabled: true,
      existingOriginalOperatingFactId: "orig-upward-fact-1"
    });

    const sub = await service.submit(TAKEOVER_ID, "finance-staff-1", {
      correctedHistoricalPaidCents: "3500000",
      reason: "对上历史已收多记 1.5 万",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-upward-down-001"
    });
    await service.review(TAKEOVER_ID, sub.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });

    expect(state.takeover.historicalPaidCents).toBe(35_000_00n);
    expect(state.advanceAccount).toBeNull();
    expect(state.appendedOperatingCalls).toHaveLength(1);
    const input = state.appendedOperatingCalls[0].input as {
      operatingLevel: string;
      direction: string;
      adjustsFactId: string;
      impacts: Array<{ impactKind: string; direction: string; amountCents: bigint }>;
    };
    expect(input.operatingLevel).toBe("participating_company");
    expect(input.direction).toBe("outflow");
    expect(input.adjustsFactId).toBe("orig-upward-fact-1");
    expect(input.impacts[0]).toMatchObject({
      impactKind: "receivable_increase",
      direction: "increase",
      amountCents: 15_000_00n
    });
  });

  it("同幂等键重复提交与重复复核均幂等返回，冲突幂等键拒绝", async () => {
    const { service } = createHarness();
    const payload = {
      correctedHistoricalPaidCents: "4800000",
      reason: "核对银行回单补录",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-replay-check-001"
    };
    const first = await service.submit(TAKEOVER_ID, "finance-staff-1", payload);
    expect(first.repeated).toBe(false);
    const replay = await service.submit(TAKEOVER_ID, "finance-staff-1", payload);
    expect(replay.repeated).toBe(true);
    expect(replay.id).toBe(first.id);

    await expect(
      service.submit(TAKEOVER_ID, "finance-staff-1", {
        ...payload,
        correctedHistoricalPaidCents: "4900000"
      })
    ).rejects.toThrow(ConflictException);

    const approved1 = await service.review(TAKEOVER_ID, first.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(approved1.repeated).toBe(false);
    const approved2 = await service.review(TAKEOVER_ID, first.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(approved2.repeated).toBe(true);
  });

  it("严格防止幂等重放越权：无本项目权限财务主管重放被 403 拦截，不同复核人/发起人重放返回 409", async () => {
    const { service } = createHarness();
    const payload = {
      correctedHistoricalPaidCents: "4800000",
      reason: "核对银行回单补录",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-idor-guard-001"
    };
    const first = await service.submit(TAKEOVER_ID, "finance-staff-1", payload);
    expect(first.repeated).toBe(false);

    // 无本项目权限的他项目财务主管携带他人幂等键提交 -> 403
    await expect(
      service.submit(TAKEOVER_ID, "other-project-director", payload)
    ).rejects.toThrow(ForbiddenException);

    // 本项目另一合法财务人员携带他人幂等键提交 -> 409
    await expect(
      service.submit(TAKEOVER_ID, "finance-director-1", payload)
    ).rejects.toThrow(ConflictException);

    // 财务主管 1 复核通过
    const approved = await service.review(TAKEOVER_ID, first.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(approved.status).toBe("confirmed");

    // 无本项目权限的他项目财务主管重放已通过更正（无论 approve 还是 reject）-> 403
    await expect(
      service.review(TAKEOVER_ID, first.id, "other-project-director", {
        decision: "approve"
      })
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.review(TAKEOVER_ID, first.id, "other-project-director", {
        decision: "reject",
        reviewComment: "试探越权"
      })
    ).rejects.toThrow(ForbiddenException);

    // 本项目另一位财务主管重复 approve 已由他人复核的单据 -> 409
    await expect(
      service.review(TAKEOVER_ID, first.id, "finance-director-2", {
        decision: "approve",
        confirmationPassword: "correct-pass"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("P1-B #1: 零结算纯预付合同（historicalSettledCents=0）首次更正与二次调增均写入 advance_opening_paid 经营事实", async () => {
    const { service, state } = createHarness({
      historicalSettledCents: 0n,
      historicalPaidCents: 0n,
      historicalAdvancePaidCents: 0n,
      existingOriginalOperatingFactId: null,
      operatingLedgerEnabled: true
    });

    const sub1 = await service.submit(TAKEOVER_ID, "finance-staff-1", {
      correctedHistoricalPaidCents: "2000000",
      reason: "补录零结算历史纯预付 2 万",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-zero-settle-adv-1"
    });
    await service.review(TAKEOVER_ID, sub1.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(state.takeover.historicalPaidCents).toBe(0n);
    expect(state.takeover.historicalAdvancePaidCents).toBe(20_000_00n);
    expect(state.appendedOperatingCalls).toHaveLength(1);
    expect(state.appendedOperatingCalls[0]).toMatchObject({
      entryKind: "original",
      input: expect.objectContaining({
        amountCents: 20_000_00n,
        direction: "outflow",
        factKind: "downstream_payment",
        impacts: [
          expect.objectContaining({
            impactKind: "evidence_gap_notice",
            direction: "notice",
            amountCents: 20_000_00n
          })
        ],
        sourceSnapshot: expect.objectContaining({
          simpleOpeningPaidCorrectionMode: "advance_opening_paid",
          bookingDeltaCents: "2000000"
        })
      })
    });

    const sub2 = await service.submit(TAKEOVER_ID, "finance-staff-1", {
      correctedHistoricalPaidCents: "3500000",
      reason: "调增零结算历史纯预付至 3.5 万",
      attachmentFileId: FILE_ID_2,
      applicationIdempotencyKey: "idem-zero-settle-adv-2"
    });
    await service.review(TAKEOVER_ID, sub2.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });
    expect(state.takeover.historicalAdvancePaidCents).toBe(35_000_00n);
    expect(state.appendedOperatingCalls).toHaveLength(2);
    expect(state.appendedOperatingCalls[1]).toMatchObject({
      entryKind: "correction",
      input: expect.objectContaining({
        amountCents: 15_000_00n,
        direction: "outflow",
        impacts: [
          expect.objectContaining({
            impactKind: "evidence_gap_notice",
            direction: "notice",
            amountCents: 15_000_00n
          })
        ]
      })
    });
  });

  it("P1-B #1 / Pre-Wave-3A 实库兜底：更正存量零结算纯预付合同（has_of=false, 102k->80k）时先幂等补写原事实再追加更正事实，且只读兜底自动让位不双算", async () => {
    const { service, state, tx } = createHarness({
      amountCents: 200_000_00n,
      historicalSettledCents: 0n,
      historicalPaidCents: 0n,
      historicalAdvancePaidCents: 102_000_00n,
      existingOriginalOperatingFactId: null,
      operatingLedgerEnabled: true
    });

    // 模拟线上 CHYB-材-2026-025（102,000 -> 80,000，原 OperatingFact 不存在）
    const sub = await service.submit(TAKEOVER_ID, "finance-staff-1", {
      correctedHistoricalPaidCents: "8000000",
      reason: "核对银行回单调减存量零结算纯预付",
      attachmentFileId: FILE_ID_1,
      applicationIdempotencyKey: "idem-pre-w3a-pure-adv-102k-to-80k"
    });
    await service.review(TAKEOVER_ID, sub.id, "finance-director-1", {
      decision: "approve",
      confirmationPassword: "correct-pass"
    });

    expect(state.takeover.historicalPaidCents).toBe(0n);
    expect(state.takeover.historicalAdvancePaidCents).toBe(80_000_00n);
    expect(state.advanceAccount?.balanceCents).toBe(80_000_00n);

    // 必须按顺序先后写入 2 条经营事实：1) 补齐缺失的 original (102,000)；2) 追加本次 correction (-22,000)
    expect(state.appendedOperatingCalls).toHaveLength(2);
    expect(state.appendedOperatingCalls[0]).toMatchObject({
      entryKind: "original",
      input: expect.objectContaining({
        sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId(TAKEOVER_ID),
        amountCents: 102_000_00n,
        direction: "outflow",
        factKind: "downstream_payment",
        impacts: [
          expect.objectContaining({
            impactKind: "evidence_gap_notice",
            direction: "notice",
            amountCents: 102_000_00n
          })
        ],
        sourceSnapshot: expect.objectContaining({
          simpleOpeningPaidMode: "advance_opening_paid",
          advancePaidCents: "10200000",
          totalHistoricalPaidCents: "10200000"
        })
      })
    });
    expect(state.appendedOperatingCalls[1]).toMatchObject({
      entryKind: "correction",
      input: expect.objectContaining({
        sourceBusinessId: simpleTakeoverOpeningPaidCorrectionSourceBusinessId(sub.id),
        adjustsFactId: "op-fact-1",
        amountCents: 22_000_00n,
        direction: "inflow",
        factKind: "downstream_payment",
        impacts: [
          expect.objectContaining({
            impactKind: "evidence_gap_notice",
            direction: "notice",
            amountCents: 22_000_00n
          })
        ],
        sourceSnapshot: expect.objectContaining({
          simpleOpeningPaidCorrectionMode: "advance_opening_paid",
          bookingDeltaCents: "-2200000"
        })
      })
    });

    // 验证只读兜底在 original 事实补齐后自动让位（extractCoveredTakeoverIdFromFact 命中 -> 返回空数组，绝不双算）
    const originalFactInput = state.appendedOperatingCalls[0].input as {
      sourceType: string;
      sourceBusinessId: string;
      sourceSnapshot: unknown;
    };
    const coveredId = extractCoveredTakeoverIdFromFact({
      sourceType: originalFactInput.sourceType,
      sourceBusinessId: originalFactInput.sourceBusinessId,
      entryKind: "original",
      evidenceLevel: "A",
      sourceSnapshot: originalFactInput.sourceSnapshot
    });
    expect(coveredId).toBe(TAKEOVER_ID);
    const fallbackRows = await loadUncoveredHistoricalAdvanceTakeovers(
      {
        contractTakeover: { findMany: jest.fn(async () => [state.takeover]) },
        contractVersion: { findMany: jest.fn(async () => [state.version]) },
        contract: { findMany: jest.fn(async () => [state.contract]) }
      } as never,
      [PROJECT_ID],
      new Date("2026-12-30T00:00:00.000Z"),
      new Date("2026-12-30T00:00:00.000Z"),
      new Set(coveredId ? [coveredId] : [])
    );
    expect(fallbackRows).toEqual([]);

    // 验证 Layer 5 重放适配器对原事实与更正事实均无漂移
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const replayedOriginal = await adapter.readSourceSnapshot(tx as never, {
      projectId: PROJECT_ID,
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId(TAKEOVER_ID)
    });
    expect(replayedOriginal).not.toBeNull();
    expect(adapter.toOperatingFactInput(replayedOriginal!).input.amountCents).toBe(102_000_00n);
    const replayedCorrection = await adapter.readSourceSnapshot(tx as never, {
      projectId: PROJECT_ID,
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: simpleTakeoverOpeningPaidCorrectionSourceBusinessId(sub.id)
    });
    expect(replayedCorrection).not.toBeNull();
    expect(adapter.toOperatingFactInput(replayedCorrection!).input.amountCents).toBe(22_000_00n);
  });
});
