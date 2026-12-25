import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ProjectCloseProfitService } from "./project-close-profit.service";

const SUBMISSION_ID = "11111111-1111-4111-8111-111111111111";
const READ_AT = new Date("2026-12-20T08:00:00.000Z");

function makeSubmission(overrides: {
  id?: string;
  decisionKind?: "final_profit" | "distribution";
  revision?: number;
  status?: "submitted" | "withdrawn" | "confirmed";
  withdrawnAt?: Date | null;
  withdrawnByUserId?: string | null;
  withdrawReason?: string | null;
  submittedByUserId?: string;
  prerequisiteStageVersionIds?: string[];
  profitConfirmationId?: string | null;
  profitStageVersionId?: string | null;
} = {}) {
  const decisionKind = overrides.decisionKind ?? "final_profit";
  const submittedByUserId = overrides.submittedByUserId ?? "finance-dir-1";
  return {
    id: overrides.id ?? SUBMISSION_ID,
    projectId: "project-1",
    decisionKind,
    revision: overrides.revision ?? 1,
    previousSubmissionId: null,
    prerequisiteStageVersionIds:
      overrides.prerequisiteStageVersionIds ??
      (decisionKind === "final_profit"
        ? ["stage-1", "stage-2", "stage-3", "stage-4"]
        : []),
    profitConfirmationId:
      overrides.profitConfirmationId !== undefined
        ? overrides.profitConfirmationId
        : decisionKind === "distribution"
          ? "pc-1"
          : null,
    profitStageVersionId:
      overrides.profitStageVersionId !== undefined
        ? overrides.profitStageVersionId
        : decisionKind === "distribution"
          ? "stage-5"
          : null,
    projectionReadAt: READ_AT,
    projectionCutoffAt: READ_AT,
    projectionFingerprint: "fp-1",
    amountSnapshot: {},
    stateSnapshot: {},
    participantsSnapshot: [],
    proposalSnapshot:
      decisionKind === "final_profit"
        ? { finalProfitCents: "500000" }
        : {
            totalProfitCents: "500000",
            lines: [{ projectParticipatingCompanyId: "participant-1", finalShareCents: "500000" }]
          },
    basisSnapshot: { summary: "盈亏核定依据", evidenceFileIds: [] },
    preparedByUserId: submittedByUserId,
    preparedAt: READ_AT,
    submittedByUserId,
    submittedAt: READ_AT,
    status: overrides.status ?? "submitted",
    withdrawnAt: overrides.withdrawnAt ?? null,
    withdrawnByUserId: overrides.withdrawnByUserId ?? null,
    withdrawReason: overrides.withdrawReason ?? null
  };
}

function makeFixture(overrides: {
  decisionKind?: "final_profit" | "distribution";
  submittedByUserId?: string;
  status?: "submitted" | "withdrawn" | "confirmed";
  withdrawnAt?: Date | null;
  withdrawReason?: string | null;
  alreadyConfirmed?: boolean;
  submissions?: ReturnType<typeof makeSubmission>[];
  roles?: string[];
  stageCompleted?: boolean;
} = {}) {
  const decisionKind = overrides.decisionKind ?? "final_profit";
  const submission = makeSubmission({
    decisionKind,
    submittedByUserId: overrides.submittedByUserId,
    status: overrides.status ?? "submitted",
    withdrawnAt: overrides.withdrawnAt ?? (overrides.status === "withdrawn" ? READ_AT : null),
    withdrawnByUserId: overrides.status === "withdrawn" ? (overrides.submittedByUserId ?? "finance-dir-1") : null,
    withdrawReason: overrides.withdrawReason ?? null
  });

  const queryRaw = jest.fn().mockResolvedValue([{ projectId: "project-1" }]);
  const submissionUpdate = jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(submission, data);
    return submission;
  });
  const auditRecord = jest.fn().mockResolvedValue(undefined);
  const auditFindFirst = jest.fn().mockResolvedValue(null);
  const auditFindMany = jest.fn().mockResolvedValue([]);

  const stageKeys =
    decisionKind === "distribution" || overrides.stageCompleted
      ? [
          "construction_completed",
          "owner_settlement_completed",
          "downstream_cost_confirmed",
          "tax_and_enterprise_clearing_completed",
          "final_profit_confirmed"
        ]
      : [
          "construction_completed",
          "owner_settlement_completed",
          "downstream_cost_confirmed",
          "tax_and_enterprise_clearing_completed"
        ];
  const stageVersions = stageKeys.map((stageKey, index) => ({
    id: `stage-${index + 1}`,
    stageKey,
    revision: 1,
    status: "completed",
    projectionReadAt: READ_AT,
    projectionCutoffAt: READ_AT,
    projectionFingerprint: "fp-1",
    prerequisiteStageVersionIds: [],
    amountSnapshot: {},
    stateSnapshot: {},
    basisSnapshot: {},
    confirmedByUserId: "actor-1",
    confirmedAt: READ_AT
  }));

  const profitConfirmationRow =
    decisionKind === "distribution" || overrides.alreadyConfirmed
      ? {
          id: "pc-1",
          stageVersionId: "stage-5",
          submissionId: decisionKind === "final_profit" ? submission.id : "other-profit-sub",
          revision: 1,
          finalProfitCents: 500000n,
          projectionFingerprint: "fp-1",
          formulaVersion: "v1",
          basisSnapshot: {},
          confirmedByUserId: "chairman-1",
          confirmedAt: READ_AT
        }
      : null;

  const tx = {
    $queryRaw: queryRaw,
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "u", isActive: true, globalRoleKeys: [] }),
      findFirst: jest.fn().mockResolvedValue(null)
    },
    userPosition: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true })
    },
    projectCloseAggregate: {
      upsert: jest.fn().mockResolvedValue({ projectId: "project-1" }),
      update: jest.fn().mockResolvedValue({ projectId: "project-1" })
    },
    projectCloseCommandReceipt: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: "receipt-1" })
    },
    projectCloseStageVersion: {
      findMany: jest.fn().mockResolvedValue(stageVersions),
      create: jest.fn()
    },
    projectCloseProfessionalAttestation: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectCloseDecisionSubmission: {
      findUnique: jest.fn().mockImplementation(async () => ({ ...submission })),
      findMany: jest.fn().mockImplementation(async () => overrides.submissions ?? [{ ...submission }]),
      update: submissionUpdate
    },
    projectCloseProfitConfirmation: {
      findFirst: jest.fn().mockResolvedValue(
        decisionKind === "final_profit" && overrides.alreadyConfirmed ? profitConfirmationRow :
          decisionKind === "distribution" ? profitConfirmationRow : null
      ),
      findMany: jest.fn().mockResolvedValue(profitConfirmationRow ? [profitConfirmationRow] : []),
      create: jest.fn()
    },
    projectCloseDistribution: {
      findFirst: jest.fn().mockResolvedValue(
        decisionKind === "distribution" && overrides.alreadyConfirmed ? { id: "dist-1" } : null
      ),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn()
    },
    projectParticipatingCompany: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "participant-1",
          projectId: "project-1",
          companyEntityId: "company-1",
          companyEntityVersionId: "cv-1",
          companyNameSnapshot: "甲公司",
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          endedAt: null
        }
      ])
    },
    projectTemporaryProfitDistribution: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectProfitDistributionAuthorization: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectCloseImpact: {
      findMany: jest.fn().mockResolvedValue([])
    },
    auditLog: {
      findFirst: auditFindFirst,
      findMany: auditFindMany
    }
  };

  const prisma = {
    $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
  };
  const visibility = {
    effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
      new Map([["project-1", overrides.roles ?? ["finance_director"]]])
    )
  };
  const projections = {
    readProjectInTransaction: jest.fn().mockResolvedValue({
      readAt: READ_AT,
      cutoffAt: READ_AT,
      fingerprint: "fp-1",
      aggregate: {},
      projection: {
        profitAndLoss: { currentEstimatedProfitCents: "500000" },
        details: []
      }
    })
  };

  const service = new ProjectCloseProfitService(
    prisma as never,
    projections as never,
    visibility as never,
    { record: auditRecord } as never
  );

  return {
    service,
    submission,
    tx,
    queryRaw,
    submissionUpdate,
    auditRecord,
    auditFindFirst,
    auditFindMany
  };
}

describe("ProjectCloseProfitService explicit submission status machine", () => {
  it("withdraws pending final_profit submission by persisting status='withdrawn' directly and recording audit log", async () => {
    const { service, submission, queryRaw, submissionUpdate, auditRecord, auditFindFirst } = makeFixture({
      decisionKind: "final_profit"
    });

    const result = await service.withdrawDecisionSubmission(
      "finance-dir-1",
      "project-1",
      SUBMISSION_ID,
      { reason: "补充成本依据" }
    );

    expect(queryRaw).toHaveBeenCalled();
    expect(submissionUpdate).toHaveBeenCalledWith({
      where: { id: SUBMISSION_ID },
      data: {
        status: "withdrawn",
        withdrawnAt: expect.any(Date),
        withdrawnByUserId: "finance-dir-1",
        withdrawReason: "补充成本依据"
      }
    });
    expect(submission.status).toBe("withdrawn");
    expect(submission.withdrawReason).toBe("补充成本依据");
    expect(auditFindFirst).not.toHaveBeenCalled();
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorUserId: "finance-dir-1",
        action: "project_close.submission.withdraw",
        businessType: "project_close_decision_submission",
        businessId: SUBMISSION_ID,
        metadata: expect.objectContaining({
          projectId: "project-1",
          decisionKind: "final_profit",
          revision: 1,
          reason: "补充成本依据"
        })
      })
    );
    expect(result).toEqual({
      id: SUBMISSION_ID,
      projectId: "project-1",
      decisionKind: "final_profit",
      revision: 1,
      status: "withdrawn",
      reason: "补充成本依据"
    });

    // Re-withdrawing the same withdrawn submission fails with 409 even with empty AuditLog
    await expect(
      service.withdrawDecisionSubmission("finance-dir-1", "project-1", SUBMISSION_ID)
    ).rejects.toThrow("该确认单已撤回，请勿重复操作");
    expect(auditFindFirst).not.toHaveBeenCalled();
  });

  it("withdraws pending distribution submission cleanly", async () => {
    const { service, submissionUpdate, auditFindFirst } = makeFixture({ decisionKind: "distribution" });
    const result = await service.withdrawDecisionSubmission("finance-dir-1", "project-1", SUBMISSION_ID);
    expect(submissionUpdate).toHaveBeenCalledWith({
      where: { id: SUBMISSION_ID },
      data: expect.objectContaining({ status: "withdrawn", withdrawnByUserId: "finance-dir-1", withdrawReason: null })
    });
    expect(result.decisionKind).toBe("distribution");
    expect(result.status).toBe("withdrawn");
    expect(auditFindFirst).not.toHaveBeenCalled();
  });

  it("rejects non-submitter finance director with 403 Forbidden", async () => {
    const { service } = makeFixture({ submittedByUserId: "finance-dir-1" });
    await expect(
      service.withdrawDecisionSubmission("finance-dir-2", "project-1", SUBMISSION_ID)
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects withdrawal with 409 Conflict once confirmed (via status or confirmation row) or already withdrawn", async () => {
    const { service: sConfirmedRow } = makeFixture({ alreadyConfirmed: true });
    await expect(
      sConfirmedRow.withdrawDecisionSubmission("finance-dir-1", "project-1", SUBMISSION_ID)
    ).rejects.toThrow("该最终盈亏确认单已完成最终确认，不可撤回");

    const { service: sConfirmedStatus, auditFindFirst: f1 } = makeFixture({ status: "confirmed" });
    await expect(
      sConfirmedStatus.withdrawDecisionSubmission("finance-dir-1", "project-1", SUBMISSION_ID)
    ).rejects.toThrow("该最终盈亏确认单已完成最终确认，不可撤回");
    expect(f1).not.toHaveBeenCalled();

    const { service: sWithdrawn, auditFindFirst: f2 } = makeFixture({ status: "withdrawn" });
    await expect(
      sWithdrawn.withdrawDecisionSubmission("finance-dir-1", "project-1", SUBMISSION_ID)
    ).rejects.toThrow(ConflictException);
    await expect(
      sWithdrawn.withdrawDecisionSubmission("finance-dir-1", "project-1", SUBMISSION_ID)
    ).rejects.toThrow("该确认单已撤回，请勿重复操作");
    expect(f2).not.toHaveBeenCalled();
  });

  it("blocks confirmFinalProfit and confirmDistribution on withdrawn or confirmed submissions even with empty AuditLog", async () => {
    const withdrawnFinal = makeFixture({
      decisionKind: "final_profit",
      status: "withdrawn",
      roles: ["chairman"]
    });
    await expect(
      withdrawnFinal.service.confirmFinalProfit("chairman-1", "project-1", {
        expectedProjectionFingerprint: "fp-1",
        idempotencyKey: "22222222-2222-4222-8222-222222222222",
        submissionId: SUBMISSION_ID
      })
    ).rejects.toThrow("该确认单已被提交人撤回，不可确认，请等待财务重新提交");
    expect(withdrawnFinal.tx.projectCloseProfitConfirmation.create).not.toHaveBeenCalled();
    expect(withdrawnFinal.auditFindFirst).not.toHaveBeenCalled();

    const confirmedFinal = makeFixture({
      decisionKind: "final_profit",
      status: "confirmed",
      roles: ["chairman"]
    });
    await expect(
      confirmedFinal.service.confirmFinalProfit("chairman-1", "project-1", {
        expectedProjectionFingerprint: "fp-1",
        idempotencyKey: "33333333-3333-4333-8333-333333333333",
        submissionId: SUBMISSION_ID
      })
    ).rejects.toThrow("该确认单已完成最终确认，请勿重复确认");
    expect(confirmedFinal.tx.projectCloseProfitConfirmation.create).not.toHaveBeenCalled();

    const withdrawnDist = makeFixture({
      decisionKind: "distribution",
      status: "withdrawn",
      roles: ["general_manager"]
    });
    await expect(
      withdrawnDist.service.confirmDistribution("gm-1", "project-1", {
        expectedProjectionFingerprint: "fp-1",
        idempotencyKey: "44444444-4444-4444-8444-444444444444",
        submissionId: SUBMISSION_ID
      })
    ).rejects.toThrow("该确认单已被提交人撤回，不可确认，请等待财务重新提交");
    expect(withdrawnDist.tx.projectCloseDistribution.create).not.toHaveBeenCalled();
    expect(withdrawnDist.auditFindFirst).not.toHaveBeenCalled();

    const confirmedDist = makeFixture({
      decisionKind: "distribution",
      status: "confirmed",
      roles: ["general_manager"]
    });
    await expect(
      confirmedDist.service.confirmDistribution("gm-1", "project-1", {
        expectedProjectionFingerprint: "fp-1",
        idempotencyKey: "55555555-5555-4555-8555-555555555555",
        submissionId: SUBMISSION_ID
      })
    ).rejects.toThrow("该确认单已完成最终确认，请勿重复确认");
    expect(confirmedDist.tx.projectCloseDistribution.create).not.toHaveBeenCalled();
  });

  it("derives getWorkbench submission state strictly from submission.status without reading AuditLog", async () => {
    const withdrawnAt = new Date("2026-12-21T09:30:00.000Z");
    const withdrawnSub = makeSubmission({
      id: "sub-withdrawn",
      decisionKind: "final_profit",
      revision: 1,
      status: "withdrawn",
      withdrawnAt,
      withdrawnByUserId: "finance-dir-1",
      withdrawReason: "调整税金金额"
    });
    const activeSub = makeSubmission({
      id: "sub-active",
      decisionKind: "final_profit",
      revision: 2,
      status: "submitted"
    });
    const confirmedDistSub = makeSubmission({
      id: "sub-dist-confirmed",
      decisionKind: "distribution",
      revision: 1,
      status: "confirmed"
    });

    const { service, auditFindMany } = makeFixture({
      decisionKind: "distribution",
      roles: ["finance_director"],
      submissions: [activeSub, withdrawnSub, confirmedDistSub]
    });

    const state = await service.getWorkbench("finance-dir-1", "project-1");
    expect(auditFindMany).not.toHaveBeenCalled();

    // Active submitted final_profit is selected (withdrawn is excluded) and canWithdraw=true
    expect(state.currentDecisionSubmissions.finalProfit).toMatchObject({
      id: "sub-active",
      status: "submitted",
      canWithdraw: false // stage-5 is already completed in this distribution fixture
    });
    // Confirmed distribution remains visible in currentDecisionSubmissions with canWithdraw=false
    expect(state.currentDecisionSubmissions.distribution).toMatchObject({
      id: "sub-dist-confirmed",
      status: "confirmed",
      canWithdraw: false
    });
    // History carries withdrawnAt & withdrawReason straight from DB columns even with empty AuditLog
    expect(state.history.decisionSubmissions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "sub-withdrawn",
          status: "withdrawn",
          withdrawnAt: withdrawnAt.toISOString(),
          withdrawReason: "调整税金金额"
        }),
        expect.objectContaining({
          id: "sub-active",
          status: "submitted"
        }),
        expect.objectContaining({
          id: "sub-dist-confirmed",
          status: "confirmed"
        })
      ])
    );

    // When final_profit stage is not yet completed, canWithdraw is true for submitting finance_director
    const pendingFixture = makeFixture({
      decisionKind: "final_profit",
      roles: ["finance_director"],
      submissions: [activeSub, withdrawnSub]
    });
    const pendingState = await pendingFixture.service.getWorkbench("finance-dir-1", "project-1");
    expect(pendingState.currentDecisionSubmissions.finalProfit).toMatchObject({
      id: "sub-active",
      status: "submitted",
      canWithdraw: true
    });
    expect(pendingFixture.auditFindMany).not.toHaveBeenCalled();

    // When only a withdrawn submission exists, currentDecisionSubmissions.finalProfit is null
    const withdrawnOnlyFixture = makeFixture({
      decisionKind: "final_profit",
      roles: ["finance_director"],
      submissions: [withdrawnSub]
    });
    const withdrawnOnlyState = await withdrawnOnlyFixture.service.getWorkbench("finance-dir-1", "project-1");
    expect(withdrawnOnlyState.currentDecisionSubmissions.finalProfit).toBeNull();
    expect(withdrawnOnlyFixture.auditFindMany).not.toHaveBeenCalled();
  });
});
