import { ConflictException, ForbiddenException } from "@nestjs/common";
import { CompanyTransferService } from "./company-transfer.service";
import { CompanyTransferReadService } from "./company-transfer-read.service";
import { companyTransferV2Duties } from "./company-transfer.domain";

function createCompanyTransferHarness(options?: {
  status?: string;
  protocolVersion?: number;
  approvedFirst?: boolean;
}) {
  const status = options?.status ?? "submitted";
  const protocolVersion = options?.protocolVersion ?? 2;
  const approvedFirst = options?.approvedFirst ?? false;

  const duties = companyTransferV2Duties().map((d, idx) => ({
    ...d,
    approvedRoleKeys: approvedFirst && idx === 0 ? ["finance_director"] : []
  }));

  let transfer = {
    id: "ct-1",
    code: "HZ-20261223-AAAA1111",
    kind: "loan",
    protocolVersion,
    accountRemark: "工行尾号1234",
    sourceCompanyId: "co-1",
    destinationCompanyId: "co-2",
    repaymentDebtorCompanyId: null,
    sourceProjectId: null,
    destinationProjectId: null,
    sourceAccountHash: null,
    destinationAccountHash: null,
    sourceAccountLast4: null,
    destinationAccountLast4: null,
    amountCents: 100000n,
    originalTransferId: null,
    originalProxyId: null,
    originalFundMovementRelationshipId: null,
    originalInterEntityRelationshipId: null,
    originalOperationalPaymentId: null,
    reason: "初始互转借款",
    evidenceFileId: null,
    evidenceSha256: null,
    frozenParties: {
      source: { id: "co-1", name: "甲公司", creditCode: "91110000000000001A" },
      destination: { id: "co-2", name: "乙公司", creditCode: "91110000000000002B" }
    },
    status,
    requiresParallelRepaymentApproval: false,
    approvalInstanceId: status === "draft" || status === "abandoned" ? null : "ct-round-1",
    applicantUserId: "fin-1",
    approvedByUserId: null,
    approvedAt: null,
    idempotencyKey: "ct-idem-1",
    requestFingerprint: "ct-fp-1",
    createdAt: new Date("2026-12-23T01:00:00Z")
  };

  const rounds = new Map<string, Record<string, unknown>>([
    [
      "ct-round-1",
      {
        id: "ct-round-1",
        flowType: "company_transfer.approve",
        businessType: "company_transfer",
        businessId: "ct-1",
        status: status === "submitted" ? "in_progress" : "withdrawn",
        currentNodeIndex: approvedFirst ? 1 : 0,
        frozenNodes: duties,
        applicantUserId: "fin-1"
      }
    ]
  ]);
  let nextRoundSeq = 2;
  const actionLogs: Array<Record<string, unknown>> = approvedFirst
    ? [{ id: "log-1", approvalInstanceId: "ct-round-1", action: "approve", actorUserId: "fd-1" }]
    : [];

  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(async (query: unknown) => {
      const sql = Array.isArray(query)
        ? query.join(" ")
        : typeof query === "object" && query !== null && "strings" in query && Array.isArray((query as { strings: unknown[] }).strings)
          ? (query as { strings: string[] }).strings.join(" ")
          : String(query ?? "");
      if (sql.includes("finance_director") && sql.includes("chairman")) {
        return [
          { id: "fd-1", key: "finance_director" },
          { id: "gm-1", key: "general_manager" }
        ];
      }
      return [{ key: "finance_staff" }];
    }),
    companyEntity: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: where.id === "co-3" ? "丙公司" : where.id === "co-2" ? "乙公司" : "甲公司",
        isActive: true,
        unifiedSocialCreditCode: `911100000000000${where.id}`
      })),
      findMany: jest.fn(async () => [
        { id: "co-1", name: "甲公司" },
        { id: "co-2", name: "乙公司" },
        { id: "co-3", name: "丙公司" }
      ])
    },
    project: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectParticipatingCompany: {
      findFirst: jest.fn().mockResolvedValue({ id: "part-1" }),
      findMany: jest.fn().mockResolvedValue([])
    },
    companyTransfer: {
      findUnique: jest.fn(async ({ where }: { where: { id?: string } }) =>
        where.id === transfer.id ? { ...transfer } : null
      ),
      findUniqueOrThrow: jest.fn(async () => ({ ...transfer })),
      findMany: jest.fn(async () => [{ ...transfer }]),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        transfer = { ...transfer, ...data };
        return { ...transfer };
      })
    },
    companyTransferEvent: {
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
    },
    registeredCompanyTransferExecution: {
      findMany: jest.fn().mockResolvedValue([])
    },
    companyTransferOriginalDebtCorrection: {
      findMany: jest.fn().mockResolvedValue([])
    },
    contractProxyExecution: {
      findMany: jest.fn().mockResolvedValue([])
    },
    fundMovementRelationshipEntry: {
      findMany: jest.fn().mockResolvedValue([])
    },
    interEntityRelationshipEntry: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredOperationalPayment: {
      findMany: jest.fn().mockResolvedValue([])
    },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: "测试用户",
        isActive: true
      })),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: "测试用户"
      })),
      findMany: jest.fn().mockResolvedValue([{ id: "fin-1", name: "财务出纳" }])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([])
    },
    approvalInstance: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rounds.get(where.id) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
        const found = rounds.get(where.id);
        if (!found) throw new Error(`missing round ${where.id}`);
        return found;
      }),
      findMany: jest.fn(async () => [...rounds.values()]),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = `ct-round-${nextRoundSeq++}`;
        const created = { id, ...data };
        rounds.set(id, created);
        return created;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const next = { ...(rounds.get(where.id) ?? {}), ...data };
        rounds.set(where.id, next);
        return next;
      })
    },
    approvalActionLog: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        actionLogs.push({ id: `ct-log-${actionLogs.length + 1}`, createdAt: new Date(), ...data });
        return actionLogs[actionLogs.length - 1];
      }),
      findFirst: jest.fn(async ({ where }: { where: { approvalInstanceId: string; action: string } }) => {
        return (
          actionLogs.find(
            (l) => l.approvalInstanceId === where.approvalInstanceId && l.action === where.action
          ) ?? null
        );
      }),
      findMany: jest.fn(async ({ where }: { where?: { approvalInstanceId?: { in?: string[] } | string } }) => {
        if (!where?.approvalInstanceId) return actionLogs;
        if (typeof where.approvalInstanceId === "string") {
          return actionLogs.filter((l) => l.approvalInstanceId === where.approvalInstanceId);
        }
        const ids = new Set(where.approvalInstanceId.in ?? []);
        return actionLogs.filter((l) => ids.has(String(l.approvalInstanceId)));
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  };
  const visibility = {
    visibleProjectIdsInTransaction: jest.fn().mockResolvedValue([]),
    effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map())
  };
  const auth = {
    confirmPassword: jest.fn().mockResolvedValue(undefined),
    preparePasswordConfirmation: jest.fn().mockResolvedValue({ passwordHash: "h" }),
    assertConfirmedPasswordInTransaction: jest.fn().mockResolvedValue(undefined)
  };
  const service = new CompanyTransferService(
    prisma as never,
    visibility as never,
    auth as never,
    { record: jest.fn().mockResolvedValue(undefined) } as never,
    { lockFundingContext: jest.fn().mockResolvedValue(undefined) } as never,
    { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) } as never
  );
  const reader = new CompanyTransferReadService(prisma as never, visibility as never);

  return { service, reader, auth, getTransfer: () => transfer, rounds, actionLogs };
}

describe("Wave 2: CompanyTransfer withdraw -> draft -> edit/resubmit/abandon", () => {
  it("withdraws before first approval without password or required comment, sets draft and clears approvalInstanceId", async () => {
    const h = createCompanyTransferHarness();

    const result = await h.service.decide("fin-1", "ct-1", {
      action: "withdraw"
    });

    expect(result).toEqual({ id: "ct-1", status: "draft" });
    expect(h.getTransfer().status).toBe("draft");
    expect(h.getTransfer().approvalInstanceId).toBeNull();
    expect(h.rounds.get("ct-round-1")?.status).toBe("withdrawn");
    expect(h.auth.confirmPassword).not.toHaveBeenCalled();
    expect(h.auth.preparePasswordConfirmation).not.toHaveBeenCalled();

    const row = await h.reader.detail("fin-1", "ct-1");
    expect(row.status).toBe("draft");
    expect(row.statusLabel).toBe("草稿");
    expect(row.canEditDraft).toBe(true);
    expect(row.canResubmit).toBe(true);
    expect(row.canAbandon).toBe(true);
    expect(row.canWithdraw).toBe(false);
  });

  it("blocks withdrawal with 409 once an approver has approved", async () => {
    const h = createCompanyTransferHarness({ approvedFirst: true });

    await expect(
      h.service.decide("fin-1", "ct-1", { action: "withdraw" })
    ).rejects.toThrow(ConflictException);
  });

  it("edits all fields in draft, resubmits into a new approval round, allows withdrawing again, and abandons cleanly", async () => {
    const h = createCompanyTransferHarness();
    await h.service.decide("fin-1", "ct-1", { action: "withdraw" });

    // Non-applicant cannot edit/resubmit/abandon
    await expect(
      h.service.updateDraft("other-user", "ct-1", {
        kind: "storage",
        sourceCompanyId: "co-1",
        destinationCompanyId: "co-3",
        amountCents: "250000",
        reason: "越权修改"
      })
    ).rejects.toThrow(ForbiddenException);

    // Edit draft business fields
    const saved = await h.service.updateDraft("fin-1", "ct-1", {
      kind: "storage",
      sourceCompanyId: "co-1",
      destinationCompanyId: "co-3",
      accountRemark: "建行新备注",
      amountCents: "250000",
      reason: "调整为转存至丙公司"
    });
    expect(saved).toEqual({ id: "ct-1", code: "HZ-20261223-AAAA1111", status: "draft" });
    expect(h.getTransfer().kind).toBe("storage");
    expect(h.getTransfer().destinationCompanyId).toBe("co-3");
    expect(h.getTransfer().amountCents).toBe(250000n);
    expect(h.getTransfer().accountRemark).toBe("建行新备注");

    // Resubmit starts a brand-new ApprovalInstance
    const resubmitted = await h.service.resubmit("fin-1", "ct-1", {
      amountCents: "300000",
      reason: "确认后重新提交审批"
    });
    expect(resubmitted.status).toBe("submitted");
    expect(resubmitted.approvalInstanceId).toBe("ct-round-2");
    expect(h.getTransfer().approvalInstanceId).toBe("ct-round-2");
    expect(h.getTransfer().amountCents).toBe(300000n);

    // Withdraw again before first approval in new round
    const withdrawnAgain = await h.service.decide("fin-1", "ct-1", { action: "withdraw" });
    expect(withdrawnAgain).toEqual({ id: "ct-1", status: "draft" });
    expect(h.rounds.get("ct-round-2")?.status).toBe("withdrawn");

    // Abandon draft -> abandoned
    const abandoned = await h.service.abandon("fin-1", "ct-1", { reason: "不再需要互转" });
    expect(abandoned).toEqual({ id: "ct-1", code: "HZ-20261223-AAAA1111", status: "abandoned" });
    expect(h.getTransfer().status).toBe("abandoned");

    const row = await h.reader.detail("fin-1", "ct-1");
    expect(row.status).toBe("abandoned");
    expect(row.statusLabel).toBe("已放弃");
    expect(row.canEditDraft).toBe(false);
    expect(row.canAbandon).toBe(false);
  });

  it("keeps historical withdrawn records readable with statusLabel 已撤回", async () => {
    const h = createCompanyTransferHarness({ status: "withdrawn" });
    const row = await h.reader.detail("fin-1", "ct-1");
    expect(row.status).toBe("withdrawn");
    expect(row.statusLabel).toBe("已撤回");
    expect(row.canEditDraft).toBe(false);
  });

  it("P2-8: does not snapshot handwritten signature on withdraw, reject, or return_to_previous", async () => {
    const signatureModule = await import("../approval/approval-signature-snapshot");
    const snapshotSpy = jest.spyOn(signatureModule, "snapshotApprovalSignature");
    try {
      // 1. withdraw -> no signature snapshot
      const withdrawH = createCompanyTransferHarness();
      await withdrawH.service.decide("fin-1", "ct-1", { action: "withdraw" });
      const withdrawLog = withdrawH.actionLogs.find((l) => l.action === "withdraw");
      expect(withdrawLog).toMatchObject({
        signatureFileIdSnapshot: null,
        signatureSha256Snapshot: null,
        signatureVersionIdSnapshot: null
      });

      // 2. return_to_previous from node 1 -> no signature snapshot
      const returnH = createCompanyTransferHarness({ approvedFirst: true });
      const gmPrisma = (returnH.service as unknown as { prisma: { $transaction: jest.Mock } }).prisma;
      const origTx = gmPrisma.$transaction.getMockImplementation()!;
      gmPrisma.$transaction.mockImplementation(async (fn: (t: { $queryRaw: jest.Mock }) => Promise<unknown>) =>
        origTx(async (tx: { $queryRaw: jest.Mock }) => {
          tx.$queryRaw.mockResolvedValue([{ key: "chairman" }]);
          return fn(tx);
        })
      );
      await returnH.service.decide("gm-1", "ct-1", {
        action: "return_to_previous",
        nodeIndex: 1,
        comment: "请财务主管补充资金来源",
        confirmationPassword: "Password123!"
      });
      const returnLog = returnH.actionLogs.find((l) => l.action === "return_to_previous");
      expect(returnLog).toMatchObject({
        signatureFileIdSnapshot: null,
        signatureSha256Snapshot: null,
        signatureVersionIdSnapshot: null
      });

      // 3. reject -> no signature snapshot
      const rejectH = createCompanyTransferHarness({ approvedFirst: false });
      const rejPrisma = (rejectH.service as unknown as { prisma: { $transaction: jest.Mock } }).prisma;
      const origRejTx = rejPrisma.$transaction.getMockImplementation()!;
      rejPrisma.$transaction.mockImplementation(async (fn: (t: { $queryRaw: jest.Mock }) => Promise<unknown>) =>
        origRejTx(async (tx: { $queryRaw: jest.Mock }) => {
          tx.$queryRaw.mockResolvedValue([{ key: "finance_director" }]);
          return fn(tx);
        })
      );
      await rejectH.service.decide("fd-1", "ct-1", {
        action: "reject",
        nodeIndex: 0,
        comment: "金额不符请修改",
        confirmationPassword: "Password123!"
      });
      const rejectLog = rejectH.actionLogs.find((l) => l.action === "return_to_applicant");
      expect(rejectLog).toMatchObject({
        signatureFileIdSnapshot: null,
        signatureSha256Snapshot: null,
        signatureVersionIdSnapshot: null
      });

      expect(snapshotSpy).not.toHaveBeenCalled();
    } finally {
      snapshotSpy.mockRestore();
    }
  });
});
