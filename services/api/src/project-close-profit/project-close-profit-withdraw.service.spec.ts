import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ProjectCloseProfitService } from "./project-close-profit.service";

const SUBMISSION_ID = "11111111-1111-4111-8111-111111111111";

function makeFixture(overrides: {
  decisionKind?: "final_profit" | "distribution";
  submittedByUserId?: string;
  alreadyConfirmed?: boolean;
  alreadyWithdrawn?: boolean;
  roles?: string[];
} = {}) {
  const decisionKind = overrides.decisionKind ?? "final_profit";
  const submission = {
    id: SUBMISSION_ID,
    projectId: "project-1",
    decisionKind,
    revision: 1,
    previousSubmissionId: null,
    prerequisiteStageVersionIds: [],
    profitConfirmationId: decisionKind === "distribution" ? "pc-1" : null,
    profitStageVersionId: decisionKind === "distribution" ? "sv-1" : null,
    projectionReadAt: new Date("2026-12-20T08:00:00.000Z"),
    projectionCutoffAt: new Date("2026-12-20T08:00:00.000Z"),
    projectionFingerprint: "fp-1",
    amountSnapshot: {},
    stateSnapshot: {},
    participantsSnapshot: [],
    proposalSnapshot: { finalProfitCents: "500000" },
    basisSnapshot: { summary: "盈亏核定依据", evidenceFileIds: [] },
    preparedByUserId: overrides.submittedByUserId ?? "finance-dir-1",
    preparedAt: new Date("2026-12-20T08:00:00.000Z"),
    submittedByUserId: overrides.submittedByUserId ?? "finance-dir-1",
    submittedAt: new Date("2026-12-20T08:00:00.000Z")
  };

  let withdrawn = Boolean(overrides.alreadyWithdrawn);
  const queryRaw = jest.fn().mockResolvedValue([{ projectId: "project-1" }]);
  const auditRecord = jest.fn().mockImplementation(async () => {
    withdrawn = true;
  });

  const tx = {
    $queryRaw: queryRaw,
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "u", isActive: true, globalRoleKeys: [] }),
      findFirst: jest.fn().mockResolvedValue(null)
    },
    userPosition: {
      findFirst: jest.fn().mockResolvedValue(null)
    },
    project: {
      findUnique: jest.fn().mockResolvedValue({ id: "project-1" })
    },
    projectCloseAggregate: {
      upsert: jest.fn().mockResolvedValue({ projectId: "project-1" })
    },
    projectCloseDecisionSubmission: {
      findUnique: jest.fn().mockResolvedValue(submission)
    },
    projectCloseProfitConfirmation: {
      findFirst: jest.fn().mockResolvedValue(
        decisionKind === "final_profit" && overrides.alreadyConfirmed ? { id: "conf-1" } : null
      )
    },
    projectCloseDistribution: {
      findFirst: jest.fn().mockResolvedValue(
        decisionKind === "distribution" && overrides.alreadyConfirmed ? { id: "dist-1" } : null
      )
    },
    auditLog: {
      findFirst: jest.fn().mockImplementation(async () => (withdrawn ? { id: "audit-w-1" } : null))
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
    readProjectInTransaction: jest.fn()
  };

  const service = new ProjectCloseProfitService(
    prisma as never,
    projections as never,
    visibility as never,
    { record: auditRecord } as never
  );

  return { service, tx, queryRaw, auditRecord };
}

describe("ProjectCloseProfitService.withdrawDecisionSubmission", () => {
  it("withdraws pending final_profit submission under aggregate FOR UPDATE lock and writes audit log", async () => {
    const { service, queryRaw, auditRecord } = makeFixture({ decisionKind: "final_profit" });

    const result = await service.withdrawDecisionSubmission(
      "finance-dir-1",
      "project-1",
      SUBMISSION_ID,
      { reason: "补充成本依据" }
    );

    expect(queryRaw).toHaveBeenCalled();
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
  });

  it("withdraws pending distribution submission cleanly", async () => {
    const { service } = makeFixture({ decisionKind: "distribution" });
    const result = await service.withdrawDecisionSubmission("finance-dir-1", "project-1", SUBMISSION_ID);
    expect(result.decisionKind).toBe("distribution");
    expect(result.status).toBe("withdrawn");
  });

  it("rejects non-submitter finance director with 403 Forbidden", async () => {
    const { service } = makeFixture({ submittedByUserId: "finance-dir-1" });
    await expect(
      service.withdrawDecisionSubmission("finance-dir-2", "project-1", SUBMISSION_ID)
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects withdrawal with 409 Conflict once confirmed or already withdrawn", async () => {
    const { service: s1 } = makeFixture({ alreadyConfirmed: true });
    await expect(
      s1.withdrawDecisionSubmission("finance-dir-1", "project-1", SUBMISSION_ID)
    ).rejects.toBeInstanceOf(ConflictException);

    const { service: s2 } = makeFixture({ alreadyWithdrawn: true });
    await expect(
      s2.withdrawDecisionSubmission("finance-dir-1", "project-1", SUBMISSION_ID)
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
