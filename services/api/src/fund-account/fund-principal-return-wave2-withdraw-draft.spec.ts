import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { FundPrincipalReturnService } from "./fund-principal-return.service";
import { principalReturnDuties } from "./fund-principal-return-state";
import { FundAccountService } from "./fund-account.service";

const APP_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_ID_2 = "33333333-3333-4333-8333-333333333333";

function createPrincipalReturnHarness(options?: {
  status?: string;
  approvedFirst?: boolean;
}) {
  const status = options?.status ?? "pending";
  const approvedFirst = options?.approvedFirst ?? false;

  const duties = principalReturnDuties(null).map((d, idx) => ({
    ...d,
    approvedRoleKeys: approvedFirst && idx === 0 ? ["comprehensive_director"] : []
  }));

  let app = {
    id: APP_ID,
    sourceKind: "advance_receipt",
    sourceId: SOURCE_ID,
    projectId: null,
    contributorName: "张老板",
    requestedYuan: new Prisma.Decimal("5000.0000"),
    approvedYuan: null,
    paidYuan: new Prisma.Decimal("0.0000"),
    reason: "归还垫资本金",
    status,
    revision: 1,
    approvalInstanceId: "pr-round-1",
    createdByUserId: "cd-1",
    createdAt: new Date("2026-12-23T01:00:00Z"),
    payments: []
  };

  const rounds = new Map<string, Record<string, unknown>>([
    [
      "pr-round-1",
      {
        id: "pr-round-1",
        businessType: "registered_principal_return",
        flowType: "registered_principal_return",
        businessId: APP_ID,
        status: status === "pending" ? "in_progress" : "withdrawn",
        currentNodeIndex: approvedFirst ? 1 : 0,
        applicantUserId: "cd-1",
        frozenNodes: duties
      }
    ]
  ]);
  const commands = new Map<string, Record<string, unknown>>();
  const actionLogs: Array<Record<string, unknown>> = approvedFirst
    ? [{ id: "pr-log-1", approvalInstanceId: "pr-round-1", action: "approve", actorUserId: "cd-1" }]
    : [];

  const receipts = [
    {
      id: SOURCE_ID,
      code: "DZ-001",
      projectId: null,
      amountYuan: new Prisma.Decimal("10000.0000"),
      historicalRepaidYuan: new Prisma.Decimal("0.0000"),
      historicalRepaymentStatus: "unrepaid",
      openingTreatment: "post_opening_add",
      receivedOn: "2026-10-01",
      status: "confirmed",
      reversedAt: null,
      companyOwned: null,
      contributorKind: "person",
      contributorId: "person:张老板",
      contributorKey: "person:张老板",
      contributorNameSnapshot: "张老板",
      account: { kind: "company", company: { name: "主公司" } },
      createdAt: new Date("2026-10-01T00:00:00Z")
    },
    {
      id: SOURCE_ID_2,
      code: "DZ-002",
      projectId: null,
      amountYuan: new Prisma.Decimal("8000.0000"),
      historicalRepaidYuan: new Prisma.Decimal("0.0000"),
      historicalRepaymentStatus: "unrepaid",
      openingTreatment: "post_opening_add",
      receivedOn: "2026-10-02",
      status: "confirmed",
      reversedAt: null,
      companyOwned: null,
      contributorKind: "person",
      contributorId: "person:张老板",
      contributorKey: "person:张老板",
      contributorNameSnapshot: "张老板",
      account: { kind: "company", company: { name: "主公司" } },
      createdAt: new Date("2026-10-02T00:00:00Z")
    }
  ];

  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([{ id: APP_ID }]),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true
      }))
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId?: string; projectId?: unknown } }) => {
        if (where?.projectId && typeof where.projectId === "object") return [];
        if (where?.userId === "outsider-1") return [{ positionId: "pos-emp" }];
        return [{ positionId: "pos-cd" }];
      })
    },
    position: {
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] }; key?: string } }) => {
        if (where?.key === "project_manager") return [{ id: "pos-pm", key: "project_manager" }];
        const ids = where?.id?.in ?? [];
        const all = [
          { id: "pos-cd", key: "comprehensive_director" },
          { id: "pos-emp", key: "employee" },
          { id: "pos-pm", key: "project_manager" }
        ];
        return ids.length ? all.filter((p) => ids.includes(p.id)) : all;
      })
    },
    registeredFundAdvanceReceipt: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        receipts.find((r) => r.id === where.id) ?? null
      ),
      findMany: jest.fn(async () => receipts)
    },
    registeredPaymentProjectAdvance: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredPaymentProjectAdvanceAdjustment: {
      findMany: jest.fn().mockResolvedValue([])
    },
    interEntityRelationshipEntry: {
      findMany: jest.fn().mockResolvedValue([])
    },
    principalRepaymentBackfillRecord: {
      findMany: jest.fn().mockResolvedValue([])
    },
    loanBilateralOffsetRecord: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredFundAccount: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredPrincipalReturnApplication: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === APP_ID ? { ...app } : null
      ),
      findMany: jest.fn(async () => [{ ...app }]),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const revInc =
          data.revision && typeof data.revision === "object" && "increment" in data.revision
            ? Number((data.revision as { increment: number }).increment)
            : 0;
        app = {
          ...app,
          ...data,
          ...(typeof data.requestedYuan === "string"
            ? { requestedYuan: new Prisma.Decimal(data.requestedYuan) }
            : {}),
          revision: revInc
            ? app.revision + revInc
            : typeof data.revision === "number"
              ? data.revision
              : app.revision
        };
        return { ...app };
      })
    },
    registeredPrincipalReturnCommand: {
      findUnique: jest.fn(async ({ where }: { where: { idempotencyKey: string } }) =>
        commands.get(where.idempotencyKey) ?? null
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        commands.set(String(data.idempotencyKey), { ...data, paymentId: data.paymentId ?? null });
        return data;
      })
    },
    approvalInstance: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rounds.get(where.id) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
        const found = rounds.get(where.id);
        if (!found) throw new Error(`missing round ${where.id}`);
        return found;
      }),
      findMany: jest.fn(async () =>
        [...rounds.values()].filter((r) => ["in_progress", "approval_pending"].includes(String(r.status)))
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        rounds.set(String(data.id), { ...data });
        return data;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const next = { ...(rounds.get(where.id) ?? {}), ...data };
        rounds.set(where.id, next);
        return next;
      })
    },
    approvalActionLog: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        actionLogs.push({ id: `pr-log-${actionLogs.length + 1}`, ...data });
        return actionLogs[actionLogs.length - 1];
      }),
      findFirst: jest.fn(async ({ where }: { where: { approvalInstanceId: string; action: string } }) => {
        return (
          actionLogs.find(
            (l) => l.approvalInstanceId === where.approvalInstanceId && l.action === where.action
          ) ?? null
        );
      }),
      findMany: jest.fn(async ({ where }: { where?: { approvalInstanceId?: { in?: string[] } | string; action?: string } }) => {
        return actionLogs.filter((l) => {
          if (where?.action && l.action !== where.action) return false;
          if (typeof where?.approvalInstanceId === "string") {
            return l.approvalInstanceId === where.approvalInstanceId;
          }
          if (where?.approvalInstanceId && typeof where.approvalInstanceId === "object") {
            return (where.approvalInstanceId.in ?? []).includes(String(l.approvalInstanceId));
          }
          return true;
        });
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  };
  const service = new FundPrincipalReturnService(
    prisma as never,
    { confirmPassword: jest.fn() } as never,
    { record: jest.fn().mockResolvedValue(undefined) } as never
  );

  return { service, getApp: () => app, rounds, actionLogs };
}

describe("Wave 2: RegisteredPrincipalReturn withdraw -> draft -> edit/resubmit/abandon", () => {
  it("withdraws before first approval into draft (releasing principal occupancy), edits, resubmits with cap check, re-withdraws, and abandons", async () => {
    const h = createPrincipalReturnHarness();

    // 1. Withdraw without password or reason -> draft
    const wRes = await h.service.act("cd-1", APP_ID, {
      action: "withdraw",
      expectedRevision: 1,
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"
    });
    expect(wRes.status).toBe("recorded");
    expect(h.getApp().status).toBe("draft");
    expect(h.getApp().revision).toBe(2);
    expect(h.rounds.get("pr-round-1")?.status).toBe("withdrawn");

    // Verify list view exposes draft edit/resubmit/abandon flags and null approvalInstanceId
    const list1 = await h.service.list("cd-1");
    const draftApp = (list1.items as Array<{ applications: Array<Record<string, unknown>> }>)
      .flatMap((i) => i.applications)
      .find((a) => a.id === APP_ID);
    expect(draftApp?.status).toBe("draft");
    expect(draftApp?.approvalInstanceId).toBeNull();
    expect(draftApp?.canEditDraft).toBe(true);
    expect(draftApp?.canResubmit).toBe(true);
    expect(draftApp?.canAbandon).toBe(true);

    // 2. Non-initiator cannot edit or abandon
    await expect(
      h.service.act("outsider-1", APP_ID, {
        action: "edit_draft",
        expectedRevision: 2,
        amountYuan: "3000.00",
        reason: "越权修改",
        idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2"
      })
    ).rejects.toThrow(ForbiddenException);

    // 3. Edit draft (including changing sourceId and amountYuan)
    await h.service.act("cd-1", APP_ID, {
      action: "edit_draft",
      expectedRevision: 2,
      sourceKind: "advance_receipt",
      sourceId: SOURCE_ID_2,
      amountYuan: "4500.00",
      reason: "改用第二笔垫资归还",
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3"
    });
    expect(h.getApp().status).toBe("draft");
    expect(h.getApp().revision).toBe(3);
    expect(h.getApp().sourceId).toBe(SOURCE_ID_2);
    expect(h.getApp().requestedYuan.toFixed(4)).toBe("4500.0000");

    // 4. Resubmit exceeding origin principal cap (8000) fails with 409
    await expect(
      h.service.act("cd-1", APP_ID, {
        action: "resubmit",
        expectedRevision: 3,
        amountYuan: "9500.00",
        reason: "超额重提",
        idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4"
      })
    ).rejects.toThrow(ConflictException);

    // 5. Resubmit within cap opens a brand-new ApprovalInstance
    await h.service.act("cd-1", APP_ID, {
      action: "resubmit",
      expectedRevision: 3,
      amountYuan: "6000.00",
      reason: "核对后重新提交",
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5"
    });
    expect(h.getApp().status).toBe("pending");
    expect(h.getApp().revision).toBe(4);
    expect(h.getApp().approvalInstanceId).not.toBe("pr-round-1");
    const round2Id = h.getApp().approvalInstanceId;

    // 6. Can withdraw again before first approval in new round, then abandon
    await h.service.act("cd-1", APP_ID, {
      action: "withdraw",
      expectedRevision: 4,
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6"
    });
    expect(h.getApp().status).toBe("draft");
    expect(h.rounds.get(round2Id)?.status).toBe("withdrawn");

    await h.service.act("cd-1", APP_ID, {
      action: "abandon",
      expectedRevision: 5,
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7"
    });
    expect(h.getApp().status).toBe("abandoned");
    expect(h.getApp().revision).toBe(6);
  });

  it("blocks withdrawal with 409 after first approval", async () => {
    const h = createPrincipalReturnHarness({ approvedFirst: true });

    await expect(
      h.service.act("cd-1", APP_ID, {
        action: "withdraw",
        expectedRevision: 1,
        idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9"
      })
    ).rejects.toThrow(ConflictException);
  });
});

describe("Wave 2: FundAccountService.withdrawCorrection passwordless & optional reason", () => {
  it("withdraws pending_review balance correction without requiring confirmationPassword or reviewNote", async () => {
    const confirmPassword = jest.fn();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "fin-1", isActive: true })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fs" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-fs", key: "finance_staff" }])
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "acc-1",
          scopeKey: "company:co-1",
          kind: "company",
          companyEntityId: "co-1"
        })
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({ id: "co-1", name: "主公司" })
      },
      fundAccountBalanceRegistration: {
        findUnique: jest.fn().mockResolvedValue({
          id: "reg-2",
          accountId: "acc-1",
          version: 2,
          kind: "correction",
          status: "pending_review",
          previousRegistrationId: "reg-1",
          balanceYuan: new Prisma.Decimal("50000.0000"),
          approvalInstanceId: "corr-round-1",
          reason: "更正原因",
          createdByUserId: "fin-1",
          sources: []
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "reg-1", version: 1, status: "confirmed" }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "corr-round-1",
          businessType: "fund_account_balance_registration",
          businessId: "reg-2",
          flowType: "fund_account_balance_correction",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "fin-1",
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "serial",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: [],
              roleScopesByRole: { finance_director: "global" }
            }
          ]
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: "log-w-1" })
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: "audit-1" })
      }
    };

    const prisma = {
      $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
    };
    const service = new FundAccountService(
      prisma as never,
      { confirmPassword } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never
    );

    const receipt = await service.withdrawCorrection("fin-1", "reg-2", {
      expectedApprovalInstanceId: "corr-round-1",
      idempotencyKey: "idem-corr-1"
    });

    expect(receipt?.status).toBe("draft");
    expect(confirmPassword).not.toHaveBeenCalled();
    expect(tx.fundAccountBalanceRegistration.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "reg-2", status: "pending_review" },
        data: expect.objectContaining({ status: "draft", approvalInstanceId: null, closeReason: null })
      })
    );
  });
});
