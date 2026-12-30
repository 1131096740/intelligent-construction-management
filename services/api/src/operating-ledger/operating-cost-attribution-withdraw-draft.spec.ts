import { ConflictException, ForbiddenException } from "@nestjs/common";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { OperatingCostAttributionController } from "./operating-cost-attribution.controller";
import { OperatingCostAttributionService } from "./operating-cost-attribution.service";

const linkId = "expense-cash-link-1";
const factId = "fact-1";
const projectId = "project-1";
const requester = "requester-1";
const otherRequester = "requester-2";
const reviewer = "reviewer-1";
const occurredAt = new Date("2026-11-20T08:00:00.000Z");

function createFixture(options?: { linked?: boolean; linkAmount?: bigint }) {
  const linked = options?.linked ?? true;
  const linkAmount = options?.linkAmount ?? 500n;
  let row: Record<string, unknown> | null = null;
  const expenseExecution = {
    expenseClaimId: "expense-1",
    refunds: [] as Array<{ amountCents: bigint; receivedAt: Date }>
  };
  const evidence = {
    id: linkId,
    amountCents: linkAmount,
    costImpact: {
      id: "cost-impact-1",
      factId,
      description: "公共现金报销分摊",
      fact: {
        sourceType: "expense_claim_approval",
        sourceBusinessCode: "BX-2026-001",
        sourceBusinessId: "expense-1",
        occurredAt
      }
    },
    operationalPayment: {
      amountCents: linkAmount,
      expenseExecution,
      expensePublicCashCosts: [{ id: linkId }]
    }
  };
  const companies = new Map([
    [
      "company-a",
      {
        companyEntityId: "company-a",
        companyEntityVersionId: "company-a-v1",
        companyNameSnapshot: "甲公司",
        companyCreditCodeSnapshot: "91520000A"
      }
    ],
    [
      "company-b",
      {
        companyEntityId: "company-b",
        companyEntityVersionId: "company-b-v1",
        companyNameSnapshot: "乙公司",
        companyCreditCodeSnapshot: "91520000B"
      }
    ]
  ]);
  const tx = {
    project: { findFirst: jest.fn(async () => ({ id: projectId })) },
    $queryRaw: jest.fn(async () => [{ id: "locked-1" }]),
    operatingFact: {
      findFirst: jest.fn(async () => ({
        id: factId,
        projectId,
        sourceType: "expense_claim_approval",
        sourceBusinessId: "expense-1",
        sourceBusinessCode: "BX-2026-001",
        sourceSnapshot: null,
        occurredAt,
        amountCents: linkAmount,
        impacts: [{ amountCents: linkAmount, direction: "increase", description: "成本" }]
      })),
      findMany: jest.fn(async () => [])
    },
    operatingImpactEntry: {
      findFirst: jest.fn(async () => ({ id: "cash-impact-1" }))
    },
    expensePublicCashCostLink: {
      findFirst: jest.fn(async () => evidence),
      findMany: jest.fn(async () => (linked ? [evidence] : []))
    },
    operatingCostAttributionConfirmation: {
      findUnique: jest.fn(async ({ where }: { where: { idempotencyKey?: string } }) =>
        row && row.idempotencyKey === where.idempotencyKey ? row : null
      ),
      findUniqueOrThrow: jest.fn(async () => {
        if (!row) throw new Error("missing");
        return row;
      }),
      findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (!row) return null;
        if (where.id && typeof where.id === "object" && "not" in (where.id as Record<string, unknown>)) {
          if (row.id === (where.id as { not: string }).not) return null;
        }
        if (where.activeKey !== undefined && row.activeKey !== where.activeKey) return null;
        if (where.status !== undefined && row.status !== where.status) return null;
        return row;
      }),
      findMany: jest.fn(async () => (row ? [row] : [])),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        row = {
          ...data,
          id: "confirm-1",
          revision: 1,
          requestedAt: occurredAt,
          reviewedByUserId: null,
          reviewedAt: null,
          reviewReason: null
        };
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!row) return { count: 0 };
        if (where.status && row.status !== where.status) return { count: 0 };
        if (where.revision !== undefined && row.revision !== where.revision) return { count: 0 };
        const nextRevision =
          typeof data.revision === "object" && data.revision !== null && "increment" in data.revision
            ? Number(row.revision) + Number((data.revision as { increment: number }).increment)
            : (data.revision ?? row.revision);
        row = { ...row, ...data, revision: nextRevision };
        return { count: 1 };
      })
    },
    projectParticipatingCompany: {
      findFirst: jest.fn(async ({ where }: { where: { AND?: Array<{ OR?: Array<{ companyEntityId?: string; companyEntityVersionId?: string }> }> } }) => {
        const orList = where.AND?.[0]?.OR ?? [];
        const requestedId = orList[0]?.companyEntityVersionId ?? orList[1]?.companyEntityId ?? "company-a";
        for (const company of companies.values()) {
          if (company.companyEntityId === requestedId || company.companyEntityVersionId === requestedId) {
            return company;
          }
        }
        return null;
      })
    }
  };
  const prisma = {
    ...tx,
    $transaction: async (execute: (client: typeof tx) => Promise<unknown>) => execute(tx)
  };
  const visibility = {
    effectiveRoleKeysByProjectInTransaction: jest.fn(async (_tx: unknown, userId: string) =>
      new Map([
        [
          projectId,
          userId === requester || userId === otherRequester
            ? ["comprehensive_director"]
            : userId === reviewer
              ? ["finance_director"]
              : ["employee"]
        ]
      ])
    )
  };
  const audit = { record: jest.fn() };
  const service = new OperatingCostAttributionService(
    prisma as never,
    visibility as never,
    audit as never,
    {} as never
  );
  return {
    service,
    tx,
    audit,
    expenseExecution,
    getRow: () => row,
    setRow: (next: Record<string, unknown>) => {
      row = next;
    }
  };
}

describe("OperatingCostAttributionService Wave 3 withdraw/draft/resubmit/abandon", () => {
  it("allows original requester to withdraw pending_review to draft without mutating core columns, then edit and resubmit with revision+1", async () => {
    const { service, tx, audit, expenseExecution, getRow } = createFixture({ linked: true, linkAmount: 500n });
    const created = await service.request(
      projectId,
      factId,
      {
        companyEntityId: "company-a",
        reason: "初始归属甲公司",
        idempotencyKey: "req-1",
        expenseCashCostLinkId: linkId
      },
      requester
    );
    expect(created).toMatchObject({ status: "pending_review", revision: 1, canWithdraw: true });

    const withdrawn = await service.withdraw(
      projectId,
      created.id,
      { revision: 1, reason: "选错承担公司" },
      requester
    );
    expect(withdrawn).toMatchObject({
      status: "draft",
      statusLabel: "草稿",
      revision: 2,
      canWithdraw: false,
      canEditDraft: true,
      canResubmit: true,
      canAbandon: true
    });
    expect(getRow()?.activeKey).toBeNull();
    // Ensure withdraw updateMany only changed status, activeKey, revision
    const withdrawUpdateArg = tx.operatingCostAttributionConfirmation.updateMany.mock.calls[0]![0];
    expect(Object.keys(withdrawUpdateArg.data).sort()).toEqual(["activeKey", "revision", "status"]);
    expect(audit.record).toHaveBeenLastCalledWith(
      tx,
      expect.objectContaining({
        action: "operating_cost_attribution.withdrawn",
        actorUserId: requester,
        metadata: expect.objectContaining({
          confirmationId: created.id,
          previousStatus: "pending_review",
          nextStatus: "draft",
          reason: "选错承担公司"
        })
      })
    );

    // Edit draft to switch bearing company and reason
    const edited = await service.updateDraft(
      projectId,
      created.id,
      { companyEntityId: "company-b", reason: "更正归属乙公司", revision: 2 },
      requester
    );
    expect(edited).toMatchObject({
      status: "draft",
      companyEntityId: "company-b",
      companyName: "乙公司",
      reason: "更正归属乙公司",
      revision: 3
    });
    expect(getRow()?.activeKey).toBeNull();
    expect(getRow()?.expenseCashCostLinkId).toBe(linkId);
    expect(getRow()?.idempotencyKey).toBe("req-1");

    // Partial refund reduces available net amount to 400 before resubmit
    expenseExecution.refunds.push({ amountCents: 100n, receivedAt: occurredAt });
    const resubmitted = await service.resubmit(projectId, created.id, { revision: 3 }, requester);
    expect(resubmitted).toMatchObject({
      status: "pending_review",
      companyEntityId: "company-b",
      attributedAmountCents: "400",
      revision: 4,
      canWithdraw: true,
      canEditDraft: false
    });
    expect(getRow()?.activeKey).toBe(`cash:${linkId}`);
  });

  it("supports non-linked public cash fact draft edit, resubmit with activeKey='active', and abandon", async () => {
    const { service, getRow, audit } = createFixture({ linked: false });
    const created = await service.request(
      projectId,
      factId,
      { companyEntityId: "company-a", reason: "非分摊归属", idempotencyKey: "req-nonlinked" },
      requester
    );
    const withdrawn = await service.withdraw(projectId, created.id, {}, requester);
    expect(withdrawn.status).toBe("draft");
    expect(getRow()?.activeKey).toBeNull();

    const resubmitted = await service.resubmit(
      projectId,
      created.id,
      { companyEntityId: "company-b", reason: "改归属乙公司", revision: 2 },
      requester
    );
    expect(resubmitted).toMatchObject({
      status: "pending_review",
      companyEntityId: "company-b",
      revision: 3
    });
    expect(getRow()?.activeKey).toBe("active");

    // Withdraw again and abandon
    await service.withdraw(projectId, created.id, { revision: 3 }, requester);
    const abandoned = await service.abandon(
      projectId,
      created.id,
      { revision: 4, reason: "不再需要归属" },
      requester
    );
    expect(abandoned).toMatchObject({
      status: "abandoned",
      statusLabel: "已放弃",
      revision: 5,
      canWithdraw: false,
      canEditDraft: false,
      canAbandon: false
    });
    expect(getRow()?.activeKey).toBeNull();
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "operating_cost_attribution.abandoned",
        metadata: expect.objectContaining({
          previousStatus: "draft",
          nextStatus: "abandoned",
          reason: "不再需要归属"
        })
      })
    );
  });

  it("rejects non-requester with 403 and already-confirmed or invalid-state records with 409", async () => {
    const { service } = createFixture({ linked: true });
    const created = await service.request(
      projectId,
      factId,
      {
        companyEntityId: "company-a",
        reason: "归属确认",
        idempotencyKey: "req-auth",
        expenseCashCostLinkId: linkId
      },
      requester
    );

    // Non-requester (even with comprehensive_director or finance_director) -> 403
    await expect(service.withdraw(projectId, created.id, {}, otherRequester)).rejects.toThrow(
      ForbiddenException
    );
    await expect(service.withdraw(projectId, created.id, {}, reviewer)).rejects.toThrow(
      ForbiddenException
    );

    // Cannot edit or abandon while pending_review -> 409
    await expect(
      service.updateDraft(
        projectId,
        created.id,
        { companyEntityId: "company-b", reason: "改原因" },
        requester
      )
    ).rejects.toThrow(ConflictException);
    await expect(service.abandon(projectId, created.id, {}, requester)).rejects.toThrow(
      ConflictException
    );

    // Confirm by reviewer -> withdraw must fail with 409
    await service.review(projectId, created.id, { decision: "confirm", revision: 1 }, reviewer);
    await expect(service.withdraw(projectId, created.id, {}, requester)).rejects.toThrow(
      ConflictException
    );
  });

  it("protects new controller endpoints with comprehensive_director and finance_director roles", () => {
    for (const method of ["withdraw", "updateDraft", "resubmit", "abandon"] as const) {
      expect(
        Reflect.getMetadata(REQUIRED_POSITIONS_KEY, OperatingCostAttributionController.prototype[method])
      ).toEqual(["comprehensive_director", "finance_director"]);
    }
  });

  it("P1-G: rejects return or stale revision on already-confirmed non-linked rows and blocks duplicate sourceDedupKey confirmation under advisory lock", async () => {
    const { service, tx, setRow } = createFixture({ linked: false });
    const executeRaw = jest.fn(async () => 1);
    (tx as Record<string, unknown>).$executeRaw = executeRaw;

    // 1. Non-linked already-confirmed row MUST reject decision="return" and stale revision (never silently return 200)
    setRow({
      id: "confirm-nonlinked-1",
      projectId,
      operatingFactId: factId,
      operatingFactProjectId: projectId,
      sourceDedupKey: "dedup-key-1",
      expenseCashCostLinkId: null,
      attributedAmountCents: null,
      status: "confirmed",
      activeKey: "active",
      companyEntityId: "company-a",
      companyEntityVersionId: "company-a-v1",
      companyNameSnapshot: "甲公司",
      companyCreditCodeSnapshot: "91520000A",
      reason: "归属确认",
      requestedByUserId: requester,
      requestedAt: occurredAt,
      reviewedByUserId: reviewer,
      reviewedAt: occurredAt,
      reviewReason: null,
      revision: 2
    });

    await expect(
      service.review(
        projectId,
        "confirm-nonlinked-1",
        { decision: "return", revision: 1, reason: "误退回已确认行" },
        reviewer
      )
    ).rejects.toThrow("该成本归属已确认，不能退回");

    await expect(
      service.review(
        projectId,
        "confirm-nonlinked-1",
        { decision: "confirm", revision: 99 },
        reviewer
      )
    ).rejects.toThrow("已确认归属的复核凭据与本次提交不同");

    // Exact idempotent replay still succeeds cleanly
    await expect(
      service.review(
        projectId,
        "confirm-nonlinked-1",
        { decision: "confirm", revision: 1 },
        reviewer
      )
    ).resolves.toMatchObject({ id: "confirm-nonlinked-1", status: "confirmed", revision: 2 });

    // 2. Concurrent double confirmation on same sourceDedupKey for another operatingFactId -> acquires advisory lock & throws 409
    setRow({
      id: "confirm-dup-2",
      projectId,
      operatingFactId: "fact-2",
      operatingFactProjectId: projectId,
      sourceDedupKey: "dedup-key-1",
      expenseCashCostLinkId: null,
      attributedAmountCents: null,
      status: "pending_review",
      activeKey: "active",
      companyEntityId: "company-a",
      companyEntityVersionId: "company-a-v1",
      companyNameSnapshot: "甲公司",
      companyCreditCodeSnapshot: "91520000A",
      reason: "并发双确认测试",
      requestedByUserId: requester,
      requestedAt: occurredAt,
      reviewedByUserId: null,
      reviewedAt: null,
      reviewReason: null,
      revision: 1
    });
    tx.operatingCostAttributionConfirmation.findFirst.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        if (where.sourceDedupKey === "dedup-key-1" && where.status === "confirmed") {
          return { id: "confirm-nonlinked-1" };
        }
        return where.id === "confirm-dup-2"
          ? {
              id: "confirm-dup-2",
              projectId,
              operatingFactId: "fact-2",
              operatingFactProjectId: projectId,
              sourceDedupKey: "dedup-key-1",
              expenseCashCostLinkId: null,
              attributedAmountCents: null,
              status: "pending_review",
              activeKey: "active",
              companyEntityId: "company-a",
              companyEntityVersionId: "company-a-v1",
              companyNameSnapshot: "甲公司",
              companyCreditCodeSnapshot: "91520000A",
              reason: "并发双确认测试",
              requestedByUserId: requester,
              requestedAt: occurredAt,
              reviewedByUserId: null,
              reviewedAt: null,
              reviewReason: null,
              revision: 1
            }
          : null;
      }
    );

    await expect(
      service.review(projectId, "confirm-dup-2", { decision: "confirm", revision: 1 }, reviewer)
    ).rejects.toThrow("同一合同版本的同一结算期次已确认归属到其他成本事实");
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });
});
