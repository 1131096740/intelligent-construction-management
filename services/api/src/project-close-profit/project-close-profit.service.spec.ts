import { randomUUID } from "node:crypto";
import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { OwnerSettlementBelowCentForCloseError } from "../operating-projection/operating-projection.service";
import {
  ProjectCloseProfitService,
  calculateExistingFundsApplied,
  calculateDistributionSettlement
} from "./project-close-profit.service";
import { resolveProjectCloseImpactPolicy } from "./project-close-impact-policy";
import { OPERATING_IMPACT_KINDS } from "@jiangkong/shared-domain";

describe("ProjectCloseProfitService", () => {
  it("shows frozen stage history without showing or authorizing an inaccurate cent snapshot", async () => {
    const priorDate = new Date("2026-09-18T08:00:00.000Z");
    const frozenStage = {
      id: "frozen-stage", stageKey: "construction_completed", revision: 1, status: "completed",
      prerequisiteStageVersionIds: [], projectionReadAt: priorDate, projectionCutoffAt: priorDate,
      projectionFingerprint: "frozen-cent-fingerprint", amountSnapshot: { confirmedIncomeCents: "123" },
      stateSnapshot: {}, basisSnapshot: {}, confirmedByUserId: "manager", confirmedAt: priorDate
    };
    const empty = { findMany: jest.fn().mockResolvedValue([]) };
    const tx = {
      projectCloseStageVersion: { findMany: jest.fn().mockResolvedValue([frozenStage]) },
      projectCloseProfessionalAttestation: empty, projectCloseProfitConfirmation: empty,
      projectCloseDistribution: empty, projectCloseDecisionSubmission: empty,
      projectParticipatingCompany: empty, projectTemporaryProfitDistribution: empty, projectCloseImpact: empty
    };
    const prisma = { $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) };
    const projections = { readProjectInTransaction: jest.fn().mockRejectedValue(new OwnerSettlementBelowCentForCloseError()) };
    const visibility = { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
      new Map([["project-1", ["finance_director"]]])
    ) };
    const service = new ProjectCloseProfitService(prisma as never, projections as never, visibility as never, {} as never);
    const result = await service.getWorkbench("finance-user", "project-1");
    expect(result).toMatchObject({
      projection: null, writeBlockedReason: expect.stringContaining("不足一分"),
      canReconcileImpacts: false, availableActions: [],
      history: { stageVersions: [expect.objectContaining({
        id: frozenStage.id, amountSnapshot: frozenStage.amountSnapshot
      })] }
    });
    expect(result.stages.every(stage => stage.availableActions.length === 0)).toBe(true);
  });

  it("returns the first ready stage and only the current role's server action", async () => {
    const tx = {
      projectCloseStageVersion: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectCloseProfessionalAttestation: { findMany: jest.fn().mockResolvedValue([]) },
      projectCloseProfitConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
      projectCloseDistribution: { findMany: jest.fn().mockResolvedValue([]) },
      projectCloseDecisionSubmission: { findMany: jest.fn().mockResolvedValue([
        {
          id: "stale-final-profit-submission",
          projectId: "project-1",
          decisionKind: "final_profit",
          revision: 1,
          previousSubmissionId: null,
          projectionFingerprint: "projection-fingerprint",
          prerequisiteStageVersionIds: ["stale-stage-1"],
          profitConfirmationId: null,
          profitStageVersionId: null,
          projectionReadAt: new Date("2026-09-18T08:00:00.000Z"),
          projectionCutoffAt: new Date("2026-09-17T16:00:00.000Z"),
          amountSnapshot: {},
          stateSnapshot: {},
          participantsSnapshot: [],
          proposalSnapshot: {},
          basisSnapshot: {},
          preparedByUserId: "finance-user",
          preparedAt: new Date("2026-09-18T08:00:00.000Z"),
          submittedByUserId: "finance-user",
          submittedAt: new Date("2026-09-18T08:00:00.000Z"),
          status: "submitted",
          withdrawnAt: null,
          withdrawnByUserId: null,
          withdrawReason: null
        },
        {
          id: "stale-distribution-submission",
          projectId: "project-1",
          decisionKind: "distribution",
          revision: 1,
          previousSubmissionId: null,
          projectionFingerprint: "projection-fingerprint",
          prerequisiteStageVersionIds: [],
          profitConfirmationId: "stale-profit-confirmation",
          profitStageVersionId: "stale-stage-5",
          projectionReadAt: new Date("2026-09-18T08:00:00.000Z"),
          projectionCutoffAt: new Date("2026-09-17T16:00:00.000Z"),
          amountSnapshot: {},
          stateSnapshot: {},
          participantsSnapshot: [],
          proposalSnapshot: {},
          basisSnapshot: {},
          preparedByUserId: "finance-user",
          preparedAt: new Date("2026-09-18T08:00:00.000Z"),
          submittedByUserId: "finance-user",
          submittedAt: new Date("2026-09-18T08:00:00.000Z"),
          status: "submitted",
          withdrawnAt: null,
          withdrawnByUserId: null,
          withdrawReason: null
        }
      ]) },
      projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
      projectTemporaryProfitDistribution: { findMany: jest.fn().mockResolvedValue([]) },
      projectCloseImpact: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: {
        findMany: jest.fn().mockResolvedValue([{
          id: "downstream-settlement-fact-1",
          sourceSnapshot: { contractVersionId: "contract-version-1" }
        }])
      },
      $queryRaw: jest.fn().mockResolvedValue([{
        contractVersionId: "contract-version-1",
        contractId: "contract-1",
        ownerUserId: "contract-owner-1",
        isActive: true
      }])
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const projections = {
      readProjectInTransaction: jest.fn().mockResolvedValue({
        projection: {
          details: [{
            factId: "downstream-settlement-fact-1",
            factKind: "downstream_settlement"
          }]
        },
        aggregate: { profitAndLoss: {}, distribution: {} },
        readAt: new Date("2026-09-18T08:00:00.000Z"),
        cutoffAt: new Date("2026-09-17T16:00:00.000Z"),
        fingerprint: "projection-fingerprint"
      })
    };
    const visibility = {
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["project_manager"]]])
      )
    };
    const audit = { record: jest.fn() };

    const service = new ProjectCloseProfitService(
      prisma as never,
      projections as never,
      visibility as never,
      audit as never
    );

    const result = await service.getWorkbench("user-1", "project-1");
    expect(result).toMatchObject({
      schema: "project_close_profit/V1",
      projectId: "project-1",
      projection: {
        readAt: "2026-09-18T08:00:00.000Z",
        cutoffAt: "2026-09-17T16:00:00.000Z",
        fingerprint: "projection-fingerprint"
      }
    });
    expect(result.canReconcileImpacts).toBe(false);
    expect(result.stages[0]).toMatchObject({
      key: "construction_completed",
      label: "工程完工",
      status: "ready",
      availableActions: ["complete"]
    });
    expect(result.stages[1]).toMatchObject({
      key: "owner_settlement_completed",
      status: "pending",
      availableActions: []
    });
    expect(result.stages.slice(1).every((stage) => stage.availableActions.length === 0)).toBe(true);
    expect(result.currentDecisionSubmissions).toEqual({
      finalProfit: null,
      distribution: null
    });
    expect(projections.readProjectInTransaction).toHaveBeenCalledWith(
      tx,
      "user-1",
      { projectId: "project-1" }
    );
  });

  it("completes the first stage in the same projection transaction and stores an immutable receipt", async () => {
    const stageVersion = {
      id: "stage-version-1",
      stageKey: "construction_completed",
      revision: 1,
      status: "completed",
      confirmedAt: new Date("2026-09-18T08:10:00.000Z")
    };
    const tx = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([{ projectId: "project-1" }]),
      projectCloseAggregate: {
        upsert: jest.fn().mockResolvedValue({ projectId: "project-1", revision: 0 }),
        update: jest.fn().mockResolvedValue({ projectId: "project-1", revision: 1 })
      },
      projectCloseCommandReceipt: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "receipt-1" })
      },
      projectCloseStageVersion: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue(stageVersion)
      }
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const projections = {
      readProjectInTransaction: jest.fn().mockResolvedValue({
        projection: {
          operating: { confirmedIncomeCents: "10000", confirmedCostCents: "4000" },
          actualFunds: { nonNegativeUsableCashStartCents: "6000" },
          restrictions: {},
          profitAndLoss: { currentOperatingProfitCents: "6000" },
          distribution: {}
        },
        aggregate: {},
        readAt: new Date("2026-09-18T08:00:00.000Z"),
        cutoffAt: new Date("2026-09-17T16:00:00.000Z"),
        fingerprint: "projection-fingerprint"
      })
    };
    const visibility = {
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["project_manager"]]])
      )
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectCloseProfitService(
      prisma as never,
      projections as never,
      visibility as never,
      audit as never
    );

    await expect(service.completeStage("user-1", "project-1", {
      stageKey: "construction_completed",
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "2a648f91-5085-4dad-b6fb-d5b9aac5d9f7",
      basis: { summary: "工程已按合同范围完成", evidenceFileIds: [] }
    })).resolves.toEqual({
      stageVersionId: "stage-version-1",
      stageKey: "construction_completed",
      revision: 1,
      status: "completed",
      confirmedAt: "2026-09-18T08:10:00.000Z"
    });
    expect(projections.readProjectInTransaction).toHaveBeenCalledWith(
      tx,
      "user-1",
      { projectId: "project-1" }
    );
    expect(tx.projectCloseStageVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        projectId: "project-1",
        stageKey: "construction_completed",
        projectionFingerprint: "projection-fingerprint",
        confirmedByUserId: "user-1"
      })
    }));
    expect(tx.projectCloseCommandReceipt.create).toHaveBeenCalled();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.projectCloseAggregate.upsert.mock.invocationCallOrder[0]
    );
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "project_close.stage.complete",
      businessType: "project_close_stage",
      businessId: "stage-version-1"
    }));
  });

  it("does not expose the generic completion action for stages with dedicated business contracts", async () => {
    const completedAt = new Date("2026-09-18T08:00:00.000Z");
    const tx = {
      projectCloseStageVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-version-2",
            stageKey: "owner_settlement_completed",
            revision: 1,
            status: "completed",
            projectionReadAt: completedAt,
            projectionCutoffAt: completedAt,
            projectionFingerprint: "projection-fingerprint",
            amountSnapshot: {},
            stateSnapshot: {},
            basisSnapshot: {},
            confirmedByUserId: "user-2",
            confirmedAt: completedAt
          },
          {
            id: "stage-version-1",
            stageKey: "construction_completed",
            revision: 1,
            status: "completed",
            projectionReadAt: completedAt,
            projectionCutoffAt: completedAt,
            projectionFingerprint: "projection-fingerprint",
            amountSnapshot: {},
            stateSnapshot: {},
            basisSnapshot: {},
            confirmedByUserId: "user-1",
            confirmedAt: completedAt
          }
        ])
      },
      projectCloseProfessionalAttestation: { findMany: jest.fn().mockResolvedValue([]) },
      projectCloseProfitConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
      projectCloseDistribution: { findMany: jest.fn().mockResolvedValue([]) },
      projectCloseDecisionSubmission: { findMany: jest.fn().mockResolvedValue([]) },
      projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
      projectTemporaryProfitDistribution: { findMany: jest.fn().mockResolvedValue([]) },
      projectCloseImpact: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: {
        findMany: jest.fn().mockResolvedValue([{
          id: "downstream-settlement-fact-1",
          sourceSnapshot: { contractVersionId: "contract-version-1" }
        }])
      },
      $queryRaw: jest.fn().mockResolvedValue([{
        contractVersionId: "contract-version-1",
        contractId: "contract-1",
        ownerUserId: "contract-owner-1",
        isActive: true
      }])
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const projections = {
      readProjectInTransaction: jest.fn().mockResolvedValue({
        projection: {
          details: [{
            factId: "downstream-settlement-fact-1",
            factKind: "downstream_settlement"
          }]
        },
        aggregate: {},
        readAt: completedAt,
        cutoffAt: completedAt,
        fingerprint: "projection-fingerprint"
      })
    };
    const visibility = {
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["contract_director"]]])
      )
    };
    const service = new ProjectCloseProfitService(
      prisma as never,
      projections as never,
      visibility as never,
      { record: jest.fn() } as never
    );

    const result = await service.getWorkbench("user-3", "project-1");

    expect(result.stages[2]).toMatchObject({
      key: "downstream_cost_confirmed",
      status: "ready",
      availableActions: ["attest_contract_cost"]
    });

    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([["project-1", ["contract_staff"]]])
    );
    const contractStaffView = await service.getWorkbench("contract-owner-1", "project-1");
    expect(contractStaffView.stages[2]).toMatchObject({
      key: "downstream_cost_confirmed",
      status: "ready",
      availableActions: ["attest_contract_cost"]
    });

    tx.$queryRaw.mockResolvedValueOnce([{
      contractVersionId: "contract-version-1",
      contractId: "contract-1",
      ownerUserId: "another-contract-owner",
      isActive: true
    }]);
    const unrelatedContractStaffView = await service.getWorkbench(
      "contract-owner-1",
      "project-1"
    );
    expect(unrelatedContractStaffView.stages[2]).toMatchObject({
      key: "downstream_cost_confirmed",
      status: "ready",
      availableActions: []
    });
  });

  it.each([
    "downstream_cost_confirmed",
    "final_profit_confirmed",
    "profit_distribution_completed"
  ])("fails closed when %s is sent through the generic completion command", async (stageKey) => {
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectCloseProfitService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never
    );

    await expect(service.completeStage("user-1", "project-1", {
      stageKey,
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "2a648f91-5085-4dad-b6fb-d5b9aac5d9f7",
      basis: { summary: "不应通过通用命令", evidenceFileIds: [] }
    })).rejects.toThrow("该项目收口阶段必须使用专用确认操作");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("freezes the second downstream-cost specialty attestation and completes stage 3", async () => {
    const readAt = new Date("2026-09-18T09:00:00.000Z");
    const precedingVersions = [
      { stageKey: "construction_completed", revision: 1, status: "completed" },
      { stageKey: "owner_settlement_completed", revision: 1, status: "completed" }
    ];
    const tx = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([{ projectId: "project-1" }]),
      projectCloseAggregate: {
        upsert: jest.fn().mockResolvedValue({ projectId: "project-1" }),
        update: jest.fn().mockResolvedValue({ projectId: "project-1", revision: 1 })
      },
      projectCloseCommandReceipt: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "receipt-3" })
      },
      projectCloseStageVersion: {
        findMany: jest.fn().mockResolvedValue(precedingVersions),
        create: jest.fn().mockResolvedValue({
          id: "stage-version-3",
          stageKey: "downstream_cost_confirmed",
          revision: 1,
          status: "completed",
          confirmedAt: readAt
        })
      },
      projectCloseProfessionalAttestation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "attestation-contract",
            specialty: "contract",
            revision: 1,
            projectionFingerprint: "projection-fingerprint"
          }
        ]),
        create: jest.fn().mockResolvedValue({
          id: "attestation-finance",
          specialty: "finance",
          revision: 1,
          attestedAt: readAt
        })
      },
      projectCloseStageAttestationLink: {
        findUnique: jest.fn().mockResolvedValue(null),
        createMany: jest.fn().mockResolvedValue({ count: 2 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const projections = {
      readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt))
    };
    const visibility = {
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["finance_director"]]])
      )
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectCloseProfitService(
      prisma as never,
      projections as never,
      visibility as never,
      audit as never
    );

    await expect(service.attestDownstreamCost("finance-user", "project-1", {
      specialty: "finance",
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "6b2568f2-d303-4708-9ca0-04b3e594225f",
      basis: { summary: "工资、费用、扣费和应付款已核清", evidenceFileIds: [] }
    })).resolves.toMatchObject({
      attestationId: "attestation-finance",
      specialty: "finance",
      stageCompleted: true,
      stageVersionId: "stage-version-3"
    });
    expect(tx.projectCloseStageAttestationLink.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ specialty: "contract", attestationId: "attestation-contract" }),
        expect.objectContaining({ specialty: "finance", attestationId: "attestation-finance" })
      ])
    });
  });

  it("allows the active owner of every exact referenced contract to attest contract costs", async () => {
    const readAt = new Date("2026-09-18T09:05:00.000Z");
    const projection = completeProjection(readAt);
    projection.projection.details = [{
      factId: "downstream-settlement-fact-1",
      factKind: "downstream_settlement"
    } as never];
    const tx = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true }) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{
          contractVersionId: "contract-version-1",
          contractId: "contract-1",
          ownerUserId: "contract-owner-1",
          isActive: true
        }])
        .mockResolvedValueOnce([{ locked: "1" }])
        .mockResolvedValueOnce([{ id: "project-1" }])
        .mockResolvedValueOnce([{ projectId: "project-1" }])
        .mockResolvedValueOnce([{
          contractVersionId: "contract-version-1",
          contractId: "contract-1",
          ownerUserId: "contract-owner-1",
          isActive: true
        }]),
      projectCloseAggregate: {
        upsert: jest.fn().mockResolvedValue({ projectId: "project-1" }),
        update: jest.fn()
      },
      projectCloseCommandReceipt: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      },
      projectCloseStageVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "stage-1", stageKey: "construction_completed", revision: 1, status: "completed" },
          { id: "stage-2", stageKey: "owner_settlement_completed", revision: 1, status: "completed" }
        ]),
        create: jest.fn()
      },
      projectCloseProfessionalAttestation: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({
          id: "attestation-contract-owner",
          specialty: "contract",
          revision: 1,
          attestedAt: readAt
        })
      },
      projectCloseStageAttestationLink: {
        findUnique: jest.fn(),
        createMany: jest.fn()
      },
      operatingFact: {
        findMany: jest.fn().mockResolvedValue([{
          id: "downstream-settlement-fact-1",
          sourceSnapshot: { contractVersionId: "contract-version-1" }
        }])
      }
    };
    const audit = { record: jest.fn() };
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(projection) } as never,
      { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["contract_staff"]]])
      ) } as never,
      audit as never
    );

    await expect(service.attestDownstreamCost("contract-owner-1", "project-1", {
      specialty: "contract",
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "7b2568f2-d303-4708-9ca0-04b3e594225f",
      basis: { summary: "本人负责合同结算已逐项核清", evidenceFileIds: [] }
    })).resolves.toMatchObject({
      attestationId: "attestation-contract-owner",
      specialty: "contract",
      stageCompleted: false
    });
    expect(tx.operatingFact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: { in: ["downstream-settlement-fact-1"] },
        projectId: "project-1",
        status: "confirmed"
      })
    }));
    expect(tx.projectCloseProfessionalAttestation.create).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "project_close.downstream_cost.attest"
    }));
  });

  it("does not reuse a specialty attestation already frozen into an earlier stage version", async () => {
    const readAt = new Date("2026-09-18T09:10:00.000Z");
    const tx = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([{ projectId: "project-1" }]),
      projectCloseAggregate: {
        upsert: jest.fn().mockResolvedValue({ projectId: "project-1" }),
        update: jest.fn()
      },
      projectCloseCommandReceipt: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "receipt-4" })
      },
      projectCloseStageVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "stage-1", stageKey: "construction_completed", revision: 1, status: "completed" },
          { id: "stage-2", stageKey: "owner_settlement_completed", revision: 1, status: "completed" },
          {
            id: "stage-3-reopen",
            stageKey: "downstream_cost_confirmed",
            revision: 2,
            status: "needs_reconfirmation"
          }
        ]),
        create: jest.fn()
      },
      projectCloseProfessionalAttestation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "attestation-finance-old",
            specialty: "finance",
            revision: 1,
            projectionFingerprint: "projection-fingerprint"
          }
        ]),
        create: jest.fn().mockResolvedValue({
          id: "attestation-contract-new",
          specialty: "contract",
          revision: 1,
          attestedAt: readAt
        })
      },
      projectCloseStageAttestationLink: {
        findUnique: jest.fn().mockResolvedValue({
          stageVersionId: "stage-3-old",
          attestationId: "attestation-finance-old"
        }),
        createMany: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const service = new ProjectCloseProfitService(
      prisma as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["contract_director"]]])
        )
      } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never
    );

    await expect(service.attestDownstreamCost("contract-user", "project-1", {
      specialty: "contract",
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "8b2568f2-d303-4708-9ca0-04b3e594225f",
      basis: { summary: "合同专业重新确认成本", evidenceFileIds: [] }
    })).resolves.toMatchObject({
      attestationId: "attestation-contract-new",
      specialty: "contract",
      stageCompleted: false,
      stageVersionId: null
    });
    expect(tx.projectCloseStageVersion.create).not.toHaveBeenCalled();
    expect(tx.projectCloseStageAttestationLink.createMany).not.toHaveBeenCalled();
  });

  it("fails closed when final profit is confirmed from an incomplete money projection", async () => {
    const readAt = new Date("2026-09-18T09:30:00.000Z");
    const tx = finalConfirmationTx(readAt);
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const projection = completeProjection(readAt);
    projection.projection.integrity.moneyComplete = false;
    const service = new ProjectCloseProfitService(
      prisma as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(projection) } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["finance_director"]]])
        )
      } as never,
      { record: jest.fn() } as never
    );

    await expect(service.submitFinalProfit("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "99aa72f6-e48c-4907-ae1b-5cd85c734a78",
      basis: { summary: "确认最终盈亏", evidenceFileIds: [] }
    })).rejects.toThrow("经营金额或来源仍不完整");
    expect(tx.projectCloseProfitConfirmation.create).not.toHaveBeenCalled();
  });

  it("freezes the finance submission before a chairman confirms the exact version", async () => {
    const readAt = new Date("2026-09-18T09:40:00.000Z");
    const tx = finalConfirmationTx(readAt);
    const submission = {
      id: "3a648f91-5085-4dad-b6fb-d5b9aac5d9f7",
      projectId: "project-1",
      decisionKind: "final_profit",
      revision: 1,
      previousSubmissionId: null,
      projectionReadAt: readAt,
      projectionCutoffAt: readAt,
      projectionFingerprint: "projection-fingerprint",
      prerequisiteStageVersionIds: ["stage-1", "stage-2", "stage-3", "stage-4"],
      profitConfirmationId: null,
      profitStageVersionId: null,
      amountSnapshot: {},
      stateSnapshot: {},
      participantsSnapshot: [],
      proposalSnapshot: { finalProfitCents: "6000" },
      basisSnapshot: { summary: "财务复核完成", evidenceFileIds: [] },
      preparedByUserId: "finance-user",
      preparedAt: readAt,
      submittedByUserId: "finance-user",
      submittedAt: readAt,
      status: "submitted",
      withdrawnAt: null,
      withdrawnByUserId: null,
      withdrawReason: null
    };
    tx.projectCloseDecisionSubmission.create.mockResolvedValue(submission);
    tx.projectCloseDecisionSubmission.findUnique.mockResolvedValue(submission);
    tx.projectCloseStageVersion.create.mockResolvedValue({
      id: "stage-5",
      stageKey: "final_profit_confirmed",
      revision: 1,
      status: "completed",
      confirmedAt: readAt
    });
    tx.projectCloseProfitConfirmation.create.mockResolvedValue({
      id: "confirmation-1",
      revision: 1,
      finalProfitCents: 6000n,
      confirmedAt: readAt
    });
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn()
          .mockResolvedValueOnce(new Map([["project-1", ["finance_director"]]]))
          .mockResolvedValueOnce(new Map([["project-1", ["chairman"]]]))
      } as never,
      { record: jest.fn() } as never
    );

    await expect(service.submitFinalProfit("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "4a648f91-5085-4dad-b6fb-d5b9aac5d9f7",
      basis: submission.basisSnapshot
    })).resolves.toMatchObject({
      id: submission.id,
      decisionKind: "final_profit",
      submittedByUserId: "finance-user"
    });
    await expect(service.confirmFinalProfit("chairman-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "5a648f91-5085-4dad-b6fb-d5b9aac5d9f7",
      submissionId: submission.id
    })).resolves.toMatchObject({
      confirmationId: "confirmation-1",
      stageVersionId: "stage-5",
      finalProfitCents: "6000"
    });
    expect(tx.projectCloseDecisionSubmission.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        preparedByUserId: "finance-user",
        submittedByUserId: "finance-user",
        proposalSnapshot: { finalProfitCents: "6000" },
        prerequisiteStageVersionIds: ["stage-1", "stage-2", "stage-3", "stage-4"],
        basisSnapshot: submission.basisSnapshot
      })
    });
    expect(tx.projectCloseProfitConfirmation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        submissionId: submission.id,
        confirmedByUserId: "chairman-user",
        basisSnapshot: submission.basisSnapshot
      }),
      select: expect.any(Object)
    });
  });

  it("rejects a company distribution whose signed lines do not conserve final profit", async () => {
    const readAt = new Date("2026-09-18T10:00:00.000Z");
    const tx = distributionTx(readAt);
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const service = new ProjectCloseProfitService(
      prisma as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["finance_director"]]])
        )
      } as never,
      { record: jest.fn() } as never
    );

    await expect(service.submitDistribution("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "8a4526fd-d5a1-423e-b417-784759d2a7f2",
      basis: { summary: "确认公司分配", evidenceFileIds: [] },
      lines: [
        { projectParticipatingCompanyId: "participant-1", finalShareCents: "5999" }
      ]
    })).rejects.toThrow("公司分配合计必须精确等于最终盈亏");
    expect(tx.projectCloseDistribution.create).not.toHaveBeenCalled();
  });

  it.each([
    ["9223372036854775808", "-9223372036854769808"],
    ["-9223372036854775809", "9223372036854781809"]
  ])(
    "rejects an out-of-range company share before a conserving proposal can write (%s)",
    async (outOfRangeShare, balancingShare) => {
      const readAt = new Date("2026-09-18T10:01:00.000Z");
      const tx = distributionTx(readAt);
      const prisma = {
        $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
      };
      const audit = { record: jest.fn() };
      const service = new ProjectCloseProfitService(
        prisma as never,
        { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
        { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["finance_director"]]])
        ) } as never,
        audit as never
      );

      await expect(service.submitDistribution("finance-user", "project-1", {
        expectedProjectionFingerprint: "projection-fingerprint",
        idempotencyKey: "884526fd-d5a1-423e-b417-784759d2a7f2",
        basis: { summary: "确认公司分配", evidenceFileIds: [] },
        lines: [
          { projectParticipatingCompanyId: "participant-1", finalShareCents: outOfRangeShare },
          { projectParticipatingCompanyId: "participant-2", finalShareCents: balancingShare }
        ]
      })).rejects.toThrow("公司分配金额超出系统可保存范围");
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.projectCloseDecisionSubmission.create).not.toHaveBeenCalled();
      expect(tx.projectCloseCommandReceipt.create).not.toHaveBeenCalled();
      expect(tx.projectCloseStageVersion.create).not.toHaveBeenCalled();
      expect(tx.projectCloseDistribution.create).not.toHaveBeenCalled();
      expect(tx.projectCloseDistributionLine.createMany).not.toHaveBeenCalled();
      expect(tx.projectProfitDistributionAuthorization.createMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it("rejects a final-profit submission bound to stale prerequisite stages", async () => {
    const readAt = new Date("2026-09-18T09:50:00.000Z");
    const tx = finalConfirmationTx(readAt);
    tx.projectCloseDecisionSubmission.findUnique.mockResolvedValue({
      id: "3a648f91-5085-4dad-b6fb-d5b9aac5d9f7",
      projectId: "project-1",
      decisionKind: "final_profit",
      revision: 1,
      previousSubmissionId: null,
      prerequisiteStageVersionIds: ["stage-1", "stage-2", "stage-3", "stale-stage-4"],
      profitConfirmationId: null,
      profitStageVersionId: null,
      projectionReadAt: readAt,
      projectionCutoffAt: readAt,
      projectionFingerprint: "projection-fingerprint",
      amountSnapshot: {},
      stateSnapshot: {},
      participantsSnapshot: [],
      proposalSnapshot: { finalProfitCents: "6000" },
      basisSnapshot: { summary: "财务复核完成" },
      preparedByUserId: "finance-user",
      preparedAt: readAt,
      submittedByUserId: "finance-user",
      submittedAt: readAt,
      status: "submitted",
      withdrawnAt: null,
      withdrawnByUserId: null,
      withdrawReason: null
    });
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["chairman"]]])
      ) } as never,
      { record: jest.fn() } as never
    );

    await expect(service.confirmFinalProfit("chairman-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "6a648f91-5085-4dad-b6fb-d5b9aac5d9f7",
      submissionId: "3a648f91-5085-4dad-b6fb-d5b9aac5d9f7"
    })).rejects.toThrow("财务提交绑定的前置收口版本已过期");
    expect(tx.projectCloseProfitConfirmation.create).not.toHaveBeenCalled();
  });

  it("requires distribution lines for every company effective at the projection cutoff", async () => {
    const readAt = new Date("2026-09-18T10:05:00.000Z");
    const tx = distributionTx(readAt);
    tx.projectParticipatingCompany.findMany.mockResolvedValue([
      ...(await tx.projectParticipatingCompany.findMany()),
      {
        id: "participant-2",
        projectId: "project-1",
        companyEntityId: "company-2",
        companyEntityVersionId: "company-version-2",
        companyNameSnapshot: "乙公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        endedAt: null
      }
    ]);
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["finance_director"]]])
      ) } as never,
      { record: jest.fn() } as never
    );

    await expect(service.submitDistribution("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "9a4526fd-d5a1-423e-b417-784759d2a7f2",
      basis: { summary: "确认公司分配", evidenceFileIds: [] },
      lines: [{ projectParticipatingCompanyId: "participant-1", finalShareCents: "6000" }]
    })).rejects.toThrow("公司分配必须覆盖截止日全部有效参与公司");
    expect(tx.projectCloseDistribution.create).not.toHaveBeenCalled();
  });

  it("freezes pre-existing company funds separately from confirmed profit transfers", async () => {
    const readAt = new Date("2026-09-18T10:10:00.000Z");
    const tx = distributionTx(readAt);
    tx.projectCloseStageVersion.create.mockResolvedValue({
      id: "stage-6",
      stageKey: "profit_distribution_completed",
      revision: 1,
      status: "completed",
      confirmedAt: readAt
    });
    tx.projectCloseDistribution.create.mockResolvedValue({
      id: "distribution-1",
      revision: 1,
      confirmedAt: readAt
    });
    tx.projectProfitDistributionAuthorization.findMany.mockResolvedValue([{
      companyEntityId: "company-1",
      movements: [{ paymentAmountCents: 1000n }]
    }]);
    const lockedProjection = completeProjection(readAt);
    lockedProjection.projection.details = [{
      subjectKind: "participating_company",
      subjectId: "company-1",
      impactKind: "company_project_funds_increase",
      signedImpactCents: "2500"
    }];
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(lockedProjection) } as never,
      { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["general_manager"]]])
      ) } as never,
      { record: jest.fn() } as never
    );

    await service.confirmDistribution("gm-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "0aa4526f-d5a1-423e-b417-784759d2a7f2",
      submissionId: "5a648f91-5085-4dad-b6fb-d5b9aac5d9f7"
    });

    expect(tx.projectCloseDistributionLine.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        existingFundsAppliedCents: 2500n,
        actualTransferCents: 1000n,
        toReceiveCents: 2500n,
        toReturnCents: 0n
      })]
    });
    expect(tx.projectProfitDistributionAuthorization.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ authorizedAmountCents: 2500n })]
    });
  });

  it("rejects a distribution submission bound to a stale profit confirmation", async () => {
    const readAt = new Date("2026-09-18T10:15:00.000Z");
    const tx = distributionTx(readAt);
    const submission = await tx.projectCloseDecisionSubmission.findUnique();
    tx.projectCloseDecisionSubmission.findUnique.mockResolvedValue({
      ...submission,
      profitConfirmationId: "stale-profit-confirmation"
    });
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["general_manager"]]])
      ) } as never,
      { record: jest.fn() } as never
    );

    await expect(service.confirmDistribution("gm-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "1aa4526f-d5a1-423e-b417-784759d2a7f2",
      submissionId: "5a648f91-5085-4dad-b6fb-d5b9aac5d9f7"
    })).rejects.toThrow("财务提交绑定的最终盈亏版本已过期");
    expect(tx.projectCloseDistribution.create).not.toHaveBeenCalled();
  });

  it("calculates receive, return and loss bearing from confirmed transfers only", () => {
    expect(calculateDistributionSettlement(6000n, 1000n)).toEqual({
      toReceiveCents: 5000n,
      toReturnCents: 0n,
      additionalBearingCents: 0n
    });
    expect(calculateDistributionSettlement(6000n, 7000n)).toEqual({
      toReceiveCents: 0n,
      toReturnCents: 1000n,
      additionalBearingCents: 0n
    });
    expect(calculateDistributionSettlement(-5000n, 1000n)).toEqual({
      toReceiveCents: 0n,
      toReturnCents: 1000n,
      additionalBearingCents: 5000n
    });
  });

  it("applies only pre-existing positive company funds that are not already confirmed transfers", () => {
    expect(calculateExistingFundsApplied(6000n, 2500n, 1000n)).toBe(2500n);
    expect(calculateExistingFundsApplied(6000n, 500n, 1000n)).toBe(500n);
    expect(calculateExistingFundsApplied(6000n, 9000n, 7000n)).toBe(0n);
    expect(calculateExistingFundsApplied(-5000n, 3000n, 0n)).toBe(0n);
    expect(() => calculateExistingFundsApplied(6000n, 2500n, -1n))
      .toThrow("已确认实际资金转移金额无效");
  });

  it("fails closed on unknown impact kinds while allowing explicit notice-only kinds", () => {
    for (const kind of OPERATING_IMPACT_KINDS) {
      expect(() => resolveProjectCloseImpactPolicy(kind)).not.toThrow();
    }
    expect(
      resolveProjectCloseImpactPolicy("construction_enterprise_funds_freeze").affectedStages
    ).toEqual([
      "final_profit_confirmed",
      "profit_distribution_completed",
      "project_funds_cleared"
    ]);
    expect(
      resolveProjectCloseImpactPolicy("non_operating_income").affectedStages
    ).toEqual([
      "final_profit_confirmed",
      "profit_distribution_completed",
      "project_funds_cleared"
    ]);
    expect(
      resolveProjectCloseImpactPolicy("final_profit_distribution").affectedStages
    ).toEqual(["profit_distribution_completed", "project_funds_cleared"]);
    expect(resolveProjectCloseImpactPolicy("invoice_reference").affectedStages).toEqual([]);
    expect(() => resolveProjectCloseImpactPolicy("unknown_future_impact"))
      .toThrow("发现未知经营影响类型");
  });

  it("reconcileImpacts detects post-close project cash return and non-operating income confirm/reverse events and marks stages needs_reconfirmation (#689)", async () => {
    const closeCutoff = new Date("2026-12-08T10:00:00.000Z");
    const reconcileAt = new Date("2026-12-09T12:00:00.000Z");
    const cashConfirmedAt = new Date("2026-12-09T08:00:00.000Z");
    const noiReversedAt = new Date("2026-12-09T09:30:00.000Z");

    const tx = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([{ projectId: "project-1" }]),
      projectCloseAggregate: {
        upsert: jest.fn().mockResolvedValue({ projectId: "project-1", revision: 1 }),
        update: jest.fn().mockResolvedValue({ projectId: "project-1", revision: 3 })
      },
      projectCloseCommandReceipt: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "receipt-rec-1" })
      },
      projectCloseStageVersion: {
        findMany: jest.fn().mockResolvedValue([
          "construction_completed",
          "owner_settlement_completed",
          "downstream_cost_confirmed",
          "tax_and_enterprise_clearing_completed",
          "final_profit_confirmed"
        ].map((stageKey, idx) => ({
          id: `stage-${idx + 1}`,
          stageKey,
          revision: 1,
          status: "completed",
          projectionReadAt: closeCutoff,
          projectionCutoffAt: closeCutoff,
          projectionFingerprint: "fp-old",
          amountSnapshot: {},
          stateSnapshot: {}
        }))),
        create: jest.fn().mockResolvedValue({ id: "stage-reopen-1" })
      },
      operatingImpactEntry: { findMany: jest.fn().mockResolvedValue([]) },
      projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
      projectCloseImpact: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: "close-impact-rec-1" })
      },
      projectCashReturnRegistration: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cr-post-close",
            projectId: "project-1",
            openingTreatment: "post_opening_add",
            grossReturnedAmountCents: 1_000_000n,
            handlingFeeAmountCents: 20_000n,
            netCashReceivedCents: 980_000n,
            reduceOriginalCost: true,
            confirmedAt: cashConfirmedAt,
            reversedAt: null
          }
        ])
      },
      nonOperatingIncomeRegistration: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "noi-post-close",
            projectId: "project-1",
            openingTreatment: "post_opening_add",
            accountKind: "public_cash",
            companyEntityId: null,
            amountCents: 500_000n,
            confirmedAt: new Date("2026-12-08T08:00:00.000Z"),
            reversedAt: noiReversedAt
          }
        ])
      }
    };

    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(reconcileAt)) } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["finance_director"]]])
        )
      } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never
    );

    const res = await service.reconcileImpacts("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: randomUUID(),
      basis: { summary: "核对结项后回流与营业外收入变动", evidenceFileIds: [] }
    });

    expect(res).toMatchObject({
      createdImpactCount: 2,
      affectedStageKeys: expect.arrayContaining([
        "downstream_cost_confirmed",
        "final_profit_confirmed"
      ])
    });
    expect(tx.projectCloseImpact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sourceType: "project_cash_return",
          sourceId: "cr-post-close:confirmed"
        })
      })
    );
    expect(tx.projectCloseImpact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sourceType: "non_operating_income",
          sourceId: "noi-post-close:reversed"
        })
      })
    );
    expect(tx.projectCloseStageVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stageKey: "final_profit_confirmed",
          status: "needs_reconfirmation"
        })
      })
    );
  });

  it("creates a temporary profit authorization from the locked distributable ceiling", async () => {
    const readAt = new Date("2026-09-18T10:30:00.000Z");
    const tx = temporaryDistributionTx(readAt);
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const ledger = { appendConfirmedSourceInTransaction: jest.fn().mockResolvedValue({}) };
    const service = new ProjectCloseProfitService(
      prisma as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["finance_director"]]])
      ) } as never,
      { record: jest.fn() } as never,
      ledger as never
    );

    await expect(service.createTemporaryDistribution("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "16a4526f-d5a1-423e-b417-784759d2a7f2",
      basis: { summary: "经营现金允许暂分", evidenceFileIds: [] },
      projectParticipatingCompanyId: "participant-1",
      amountCents: "1000"
    })).resolves.toMatchObject({
      temporaryDistributionId: "temporary-1",
      profitAuthorizationId: "authorization-1",
      amountCents: "1000"
    });
    expect(tx.projectTemporaryProfitDistribution.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountCents: 1000n,
        authorizationCeilingCents: 6000n,
        authorizedCumulativeCents: 1000n
      })
    });
    expect(ledger.appendConfirmedSourceInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        factKind: "profit_distribution",
        impacts: [expect.objectContaining({ impactKind: "temporary_profit_distribution" })]
      }),
      "finance-user"
    );
  });

  it.each([
    ["project", "40001"], ["aggregate", "40001"],
    ["project", "40P01"], ["aggregate", "40P01"],
    ["aggregate", "23505"]
  ])("handles a %s lock failure %s through distribution confirmation", async (lockStage, sqlState) => {
    const error = new Prisma.PrismaClientKnownRequestError("Raw query failed", {
      code: "P2010", clientVersion: Prisma.prismaVersion.client, meta: { code: sqlState }
    });
    const query = jest.fn().mockResolvedValueOnce([]);
    if (lockStage === "aggregate") query.mockResolvedValueOnce([]);
    query.mockRejectedValueOnce(error);
    const tx = {
      $queryRaw: query,
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectCloseAggregate: { upsert: jest.fn().mockResolvedValue({ projectId: "project-1" }) }
    };
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      {} as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["general_manager"]]])
        )
      } as never,
      {} as never
    );
    const outcome = service.confirmDistribution("gm-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "0aa4526f-d5a1-423e-b417-784759d2a7f2",
      submissionId: "5a648f91-5085-4dad-b6fb-d5b9aac5d9f7"
    });
    if (sqlState === "23505") {
      await expect(outcome).rejects.toBe(error);
    } else {
      await expect(outcome).rejects.toBeInstanceOf(ConflictException);
      await expect(outcome).rejects.toMatchObject({
        status: 409, cause: error, message: "项目结项发生并发冲突，请刷新后重试"
      });
    }
  });

  it.each(["40001", "40P01"])("reports a raw SQL %s conflict during temporary distribution as a business conflict", async (sqlState) => {
    const error = new Prisma.PrismaClientKnownRequestError("Raw query failed", {
      code: "P2010", clientVersion: Prisma.prismaVersion.client, meta: { code: sqlState }
    });
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn().mockRejectedValue(error) } as never,
      {} as never, {} as never, {} as never, {} as never
    );
    const outcome = service.createTemporaryDistribution("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "46a4526f-d5a1-423e-b417-784759d2a7f2",
      basis: { summary: "并发暂分验证", evidenceFileIds: [] },
      projectParticipatingCompanyId: "participant-1",
      amountCents: "1000"
    });
    await expect(outcome).rejects.toBeInstanceOf(ConflictException);
    await expect(outcome).rejects.toMatchObject({ cause: error, status: 409, message: "暂分利润发生并发冲突，请刷新后重试" });
  });

  it.each(["23505", undefined])("preserves an unrelated raw SQL failure %s during temporary distribution", async (sqlState) => {
    const error = new Prisma.PrismaClientKnownRequestError("Raw query failed", {
      code: "P2010", clientVersion: Prisma.prismaVersion.client,
      ...(sqlState ? { meta: { code: sqlState } } : {})
    });
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn().mockRejectedValue(error) } as never,
      {} as never, {} as never, {} as never, {} as never
    );
    await expect(service.createTemporaryDistribution("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "56a4526f-d5a1-423e-b417-784759d2a7f2",
      basis: { summary: "失败原样保留验证", evidenceFileIds: [] },
      projectParticipatingCompanyId: "participant-1",
      amountCents: "1000"
    })).rejects.toBe(error);
  });

  it("rejects a temporary distribution above the current projection ceiling", async () => {
    const readAt = new Date("2026-09-18T10:40:00.000Z");
    const tx = temporaryDistributionTx(readAt);
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const service = new ProjectCloseProfitService(
      prisma as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["finance_director"]]])
      ) } as never,
      { record: jest.fn() } as never,
      { appendConfirmedSourceInTransaction: jest.fn() } as never
    );
    await expect(service.createTemporaryDistribution("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "26a4526f-d5a1-423e-b417-784759d2a7f2",
      basis: { summary: "超限暂分", evidenceFileIds: [] },
      projectParticipatingCompanyId: "participant-1",
      amountCents: "6001"
    })).rejects.toThrow("暂分金额超过当前可分配利润");
    expect(tx.projectTemporaryProfitDistribution.create).not.toHaveBeenCalled();
  });

  it("rejects a temporary distribution outside the PostgreSQL bigint range before any write", async () => {
    const readAt = new Date("2026-09-18T10:41:00.000Z");
    const tx = temporaryDistributionTx(readAt);
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const audit = { record: jest.fn() };
    const ledger = { appendConfirmedSourceInTransaction: jest.fn() };
    const service = new ProjectCloseProfitService(
      prisma as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["project-1", ["finance_director"]]])
      ) } as never,
      audit as never,
      ledger as never
    );

    await expect(service.createTemporaryDistribution("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: "36a4526f-d5a1-423e-b417-784759d2a7f2",
      basis: { summary: "超范围暂分", evidenceFileIds: [] },
      projectParticipatingCompanyId: "participant-1",
      amountCents: "9223372036854775808"
    })).rejects.toThrow("暂分金额超出系统可保存范围");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.projectTemporaryProfitDistribution.create).not.toHaveBeenCalled();
    expect(tx.projectProfitDistributionAuthorization.create).not.toHaveBeenCalled();
    expect(tx.projectCloseCommandReceipt.create).not.toHaveBeenCalled();
    expect(tx.projectCloseStageVersion.create).not.toHaveBeenCalled();
    expect(ledger.appendConfirmedSourceInTransaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});

function completeProjection(readAt: Date) {
  return {
    projection: {
      schema: "operating_projection/V1",
      integrity: { moneyComplete: true, notices: [] },
      commitments: {},
      operating: {
        confirmedIncomeCents: "10000",
        confirmedCostCents: "4000",
        payableCents: "0"
      },
      actualFunds: {
        nonNegativeUsableCashStartCents: "6000",
        companyAdvanceForProjectCents: "0"
      },
      restrictions: {
        estimatedClearingExpenseCents: "0",
        necessaryExpenseReserveCents: "0",
        projectDisputedFundsCents: "0",
        constructionEnterpriseFrozenFundsCents: "0",
        openUncoveredReconciliationCents: "0",
        relationshipCompleteness: "complete",
        temporaryProfitDistributionCents: "0"
      },
      profitAndLoss: {
        currentOperatingProfitCents: "6000",
        currentEstimatedProfitCents: "6000"
      },
      distribution: {
        cashCeilingCents: "6000",
        projectedProfitCeilingCents: "6000",
        currentDistributableProfitCents: "6000"
      },
      evidence: { C: { factCount: 0, amountCents: "0" }, gapFactCount: 0, gapAmountCents: "0" },
      sourceReferenceTotals: [],
      details: [] as Array<{
        subjectKind: string | null;
        subjectId: string | null;
        impactKind: string;
        signedImpactCents: string | null;
      }>
    },
    aggregate: {},
    readAt,
    cutoffAt: readAt,
    fingerprint: "projection-fingerprint"
  };
}

function finalConfirmationTx(_readAt: Date) {
  void _readAt;
  return {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true }) },
    $queryRaw: jest.fn().mockResolvedValue([{ projectId: "project-1" }]),
    projectCloseAggregate: {
      upsert: jest.fn(),
      update: jest.fn()
    },
    projectCloseCommandReceipt: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn()
    },
    projectCloseStageVersion: {
      findMany: jest.fn().mockResolvedValue([
        "construction_completed",
        "owner_settlement_completed",
        "downstream_cost_confirmed",
        "tax_and_enterprise_clearing_completed"
      ].map((stageKey, index) => ({
        id: `stage-${index + 1}`,
        stageKey,
        revision: 1,
        status: "completed"
      }))),
      create: jest.fn()
    },
    projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
    projectCloseDecisionSubmission: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      create: jest.fn()
    },
    projectCloseProfitConfirmation: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn()
    }
  };
}

function distributionTx(readAt: Date) {
  return {
    ...finalConfirmationTx(readAt),
    projectCloseStageVersion: {
      findMany: jest.fn().mockResolvedValue([
        "construction_completed",
        "owner_settlement_completed",
        "downstream_cost_confirmed",
        "tax_and_enterprise_clearing_completed",
        "final_profit_confirmed"
      ].map((stageKey, index) => ({
        id: `stage-${index + 1}`,
        stageKey,
        revision: 1,
        status: "completed"
      }))),
      create: jest.fn()
    },
    projectCloseProfitConfirmation: {
      findFirst: jest.fn().mockResolvedValue({
        id: "profit-confirmation-1",
        stageVersionId: "stage-5",
        revision: 1,
        finalProfitCents: 6000n,
        projectionFingerprint: "projection-fingerprint"
      })
    },
    projectCloseDecisionSubmission: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue({
        id: "5a648f91-5085-4dad-b6fb-d5b9aac5d9f7",
        projectId: "project-1",
        decisionKind: "distribution",
        revision: 1,
        previousSubmissionId: null,
        projectionReadAt: readAt,
        projectionCutoffAt: readAt,
        projectionFingerprint: "projection-fingerprint",
        prerequisiteStageVersionIds: [],
        profitConfirmationId: "profit-confirmation-1",
        profitStageVersionId: "stage-5",
        amountSnapshot: {},
        stateSnapshot: {},
        participantsSnapshot: [],
        proposalSnapshot: {
          totalProfitCents: "6000",
          lines: [{
            projectParticipatingCompanyId: "participant-1",
            finalShareCents: "6000"
          }]
        },
        basisSnapshot: { summary: "财务已提交", evidenceFileIds: [] },
        preparedByUserId: "finance-user",
        preparedAt: readAt,
        submittedByUserId: "finance-user",
        submittedAt: readAt,
        status: "submitted",
        withdrawnAt: null,
        withdrawnByUserId: null,
        withdrawReason: null
      }),
      create: jest.fn()
    },
    projectParticipatingCompany: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "participant-1",
          projectId: "project-1",
          companyEntityId: "company-1",
          companyEntityVersionId: "company-version-1",
          companyNameSnapshot: "甲公司",
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          endedAt: null
        }
      ])
    },
    projectCloseDistribution: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn()
    },
    projectCloseDistributionLine: { createMany: jest.fn() },
    projectProfitDistributionAuthorization: {
      createMany: jest.fn(),
      findMany: jest.fn().mockResolvedValue([])
    },
    projectTemporaryProfitDistribution: { findMany: jest.fn().mockResolvedValue([]) }
  };
}

function temporaryDistributionTx(readAt: Date) {
  return {
    $queryRaw: jest.fn().mockResolvedValue([{ projectId: "project-1" }]),
    projectCloseAggregate: { upsert: jest.fn(), update: jest.fn() },
    projectCloseCommandReceipt: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn()
    },
    projectCloseStageVersion: {
      findMany: jest.fn().mockResolvedValue([
        "construction_completed",
        "owner_settlement_completed",
        "downstream_cost_confirmed",
        "tax_and_enterprise_clearing_completed"
      ].map((stageKey, index) => ({
        id: `stage-${index + 1}`,
        stageKey,
        revision: 1,
        status: "completed",
        projectionReadAt: readAt,
        projectionCutoffAt: readAt,
        projectionFingerprint: "projection-fingerprint",
        amountSnapshot: {},
        stateSnapshot: {},
        basisSnapshot: {},
        confirmedByUserId: "actor",
        confirmedAt: readAt
      }))),
      create: jest.fn()
    },
    projectParticipatingCompany: {
      findUnique: jest.fn().mockResolvedValue({
        id: "participant-1",
        projectId: "project-1",
        companyEntityId: "company-1",
        companyEntityVersionId: "company-version-1",
        companyNameSnapshot: "甲公司",
        companyCreditCodeSnapshot: "91310000TEST",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        endedAt: null
      })
    },
    projectTemporaryProfitDistribution: {
      aggregate: jest.fn().mockResolvedValue({
        _sum: { amountCents: 0n },
        _max: { revision: null }
      }),
      create: jest.fn().mockResolvedValue({ id: "temporary-1" })
    },
    projectProfitDistributionAuthorization: {
      create: jest.fn().mockResolvedValue({ id: "authorization-1" })
    },
    project: {
      findUnique: jest.fn().mockResolvedValue({
        isActive: true,
        operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z")
      })
    },
    projectAffiliateAssignment: {
      findFirst: jest.fn().mockResolvedValue({
        id: "affiliate-1",
        businessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业",
        affiliateCreditCodeSnapshot: "91310000AFFILIATE"
      })
    }
  };
}

describe("Issue #758 ProjectCloseProfit pre-auth & idempotency binding", () => {
  const baseCommand = {
    expectedProjectionFingerprint: "projection-fingerprint",
    idempotencyKey: "00000000-0000-4000-8000-000000000001",
    basis: { summary: "核验依据", evidenceFileIds: [] }
  };

  function makePreAuthGuardTx(dualSuperAdmin = false) {
    return {
      $queryRaw: jest.fn(),
      project: { findUnique: jest.fn() },
      projectCloseAggregate: { upsert: jest.fn(), update: jest.fn() },
      projectCloseCommandReceipt: { findUnique: jest.fn(), create: jest.fn() },
      operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
      ...(dualSuperAdmin
        ? {
            user: { findUnique: jest.fn().mockResolvedValue({ id: "dual-user", isActive: true }) },
            userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
            position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) }
          }
        : {})
    };
  }

  it.each([
    ["completeStage", (s: ProjectCloseProfitService, actor: string) => s.completeStage(actor, "project-1", { ...baseCommand, stageKey: "construction_completed" })],
    ["attestDownstreamCost:contract", (s: ProjectCloseProfitService, actor: string) => s.attestDownstreamCost(actor, "project-1", { ...baseCommand, specialty: "contract" })],
    ["attestDownstreamCost:finance", (s: ProjectCloseProfitService, actor: string) => s.attestDownstreamCost(actor, "project-1", { ...baseCommand, specialty: "finance" })],
    ["submitFinalProfit", (s: ProjectCloseProfitService, actor: string) => s.submitFinalProfit(actor, "project-1", baseCommand)],
    ["confirmFinalProfit", (s: ProjectCloseProfitService, actor: string) => s.confirmFinalProfit(actor, "project-1", { expectedProjectionFingerprint: baseCommand.expectedProjectionFingerprint, idempotencyKey: baseCommand.idempotencyKey, submissionId: "3a648f91-5085-4dad-b6fb-d5b9aac5d9f7" })],
    ["createTemporaryDistribution", (s: ProjectCloseProfitService, actor: string) => s.createTemporaryDistribution(actor, "project-1", { ...baseCommand, projectParticipatingCompanyId: "participant-1", amountCents: "1000" })],
    ["reconcileImpacts", (s: ProjectCloseProfitService, actor: string) => s.reconcileImpacts(actor, "project-1", baseCommand)],
    ["submitDistribution", (s: ProjectCloseProfitService, actor: string) => s.submitDistribution(actor, "project-1", { ...baseCommand, lines: [{ projectParticipatingCompanyId: "participant-1", finalShareCents: "1000" }] })],
    ["confirmDistribution", (s: ProjectCloseProfitService, actor: string) => s.confirmDistribution(actor, "project-1", { expectedProjectionFingerprint: baseCommand.expectedProjectionFingerprint, idempotencyKey: baseCommand.idempotencyKey, submissionId: "4a648f91-5085-4dad-b6fb-d5b9aac5d9f7" })]
  ] as const)(
    "blocks unauthorized caller and dual-role super_admin BEFORE any lock, upsert, or receipt replay on %s",
    async (_label, invoke) => {
      // Case A: unauthorized / cross-project actor (empty roleKeys)
      const txUnauth = makePreAuthGuardTx(false);
      const unauthService = new ProjectCloseProfitService(
        { $transaction: jest.fn(async (work: (c: typeof txUnauth) => Promise<unknown>) => work(txUnauth)) } as never,
        { readProjectInTransaction: jest.fn() } as never,
        { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map()) } as never,
        { record: jest.fn() } as never
      );
      await expect(invoke(unauthService, "outsider-1")).rejects.toThrow(/仅|当前岗位/);
      expect(txUnauth.$queryRaw).not.toHaveBeenCalled();
      expect(txUnauth.projectCloseAggregate.upsert).not.toHaveBeenCalled();
      expect(txUnauth.projectCloseCommandReceipt.findUnique).not.toHaveBeenCalled();

      // Case B: dual-role super_admin holding all business positions in visibility map
      const txDual = makePreAuthGuardTx(true);
      const dualService = new ProjectCloseProfitService(
        { $transaction: jest.fn(async (work: (c: typeof txDual) => Promise<unknown>) => work(txDual)) } as never,
        { readProjectInTransaction: jest.fn() } as never,
        {
          effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
            new Map([["project-1", ["project_manager", "contract_director", "finance_director", "chairman", "general_manager"]]])
          )
        } as never,
        { record: jest.fn() } as never
      );
      await expect(invoke(dualService, "dual-user")).rejects.toThrow(/仅|当前岗位/);
      expect(txDual.$queryRaw).not.toHaveBeenCalled();
      expect(txDual.projectCloseAggregate.upsert).not.toHaveBeenCalled();
      expect(txDual.projectCloseCommandReceipt.findUnique).not.toHaveBeenCalled();
    }
  );

  it("blocks contract_staff without contract ownership BEFORE lock, upsert, or receipt replay", async () => {
    const readAt = new Date("2026-09-18T09:05:00.000Z");
    const tx = makePreAuthGuardTx(false);
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (c: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      {
        readProjectInTransaction: jest.fn().mockResolvedValue({
          readAt,
          cutoffAt: readAt,
          fingerprint: "projection-fingerprint",
          projection: { details: [] }
        })
      } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["contract_staff"]]])
        )
      } as never,
      { record: jest.fn() } as never
    );

    await expect(
      service.completeStage("contract-staff-other", "project-1", {
        ...baseCommand,
        stageKey: "owner_settlement_completed"
      })
    ).rejects.toThrow("当前岗位不能确认该项目收口阶段");
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.projectCloseAggregate.upsert).not.toHaveBeenCalled();
    expect(tx.projectCloseCommandReceipt.findUnique).not.toHaveBeenCalled();
  });

  it("binds idempotency payloadFingerprint to actorUserId across all write commands to prevent cross-actor receipt replay", async () => {
    let storedReceipt: { projectId: string; payloadFingerprint: string; responseSnapshot: unknown } | null = null;
    const readAt = new Date("2026-09-18T09:30:00.000Z");
    const tx = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
      projectCloseAggregate: { upsert: jest.fn().mockResolvedValue({ projectId: "project-1" }), update: jest.fn() },
      projectCloseCommandReceipt: {
        findUnique: jest.fn(async () => storedReceipt),
        create: jest.fn(async ({ data }: { data: { projectId: string; payloadFingerprint: string; responseSnapshot: unknown } }) => {
          storedReceipt = {
            projectId: data.projectId,
            payloadFingerprint: data.payloadFingerprint,
            responseSnapshot: data.responseSnapshot
          };
          return { id: "receipt-1" };
        })
      },
      projectCloseStageVersion: {
        findMany: jest.fn().mockResolvedValue([
          "construction_completed",
          "owner_settlement_completed",
          "downstream_cost_confirmed",
          "tax_and_enterprise_clearing_completed"
        ].map((stageKey, index) => ({ id: `stage-${index + 1}`, stageKey, revision: 1, status: "completed" }))),
        create: jest.fn().mockResolvedValue({ id: "stage-5", stageKey: "final_profit_confirmed", revision: 1, status: "completed", confirmedAt: readAt })
      },
      projectCloseProfitConfirmation: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "conf-1", stageVersionId: "stage-5", finalProfitCents: 6000n, confirmedAt: readAt })
      },
      projectCloseDecisionSubmission: {
        findUnique: jest.fn().mockResolvedValue({
          id: "3a648f91-5085-4dad-b6fb-d5b9aac5d9f7",
          projectId: "project-1",
          decisionKind: "final_profit",
          revision: 1,
          status: "submitted",
          withdrawnAt: null,
          withdrawnByUserId: null,
          withdrawReason: null,
          projectionFingerprint: "projection-fingerprint",
          prerequisiteStageVersionIds: ["stage-1", "stage-2", "stage-3", "stage-4"],
          proposalSnapshot: { finalProfitCents: "6000" },
          basisSnapshot: baseCommand.basis
        })
      }
    };
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (c: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      {
        readProjectInTransaction: jest.fn().mockResolvedValue({
          readAt,
          cutoffAt: readAt,
          fingerprint: "projection-fingerprint",
          projection: { details: [] }
        })
      } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["chairman", "general_manager"]]])
        )
      } as never,
      { record: jest.fn() } as never
    );

    const first = await service.confirmFinalProfit("chairman-1", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: baseCommand.idempotencyKey,
      submissionId: "3a648f91-5085-4dad-b6fb-d5b9aac5d9f7"
    });
    expect(first).toMatchObject({ confirmationId: "conf-1" });

    // Same actor can replay their own idempotencyKey
    await expect(
      service.confirmFinalProfit("chairman-1", "project-1", {
        expectedProjectionFingerprint: "projection-fingerprint",
        idempotencyKey: baseCommand.idempotencyKey,
        submissionId: "3a648f91-5085-4dad-b6fb-d5b9aac5d9f7"
      })
    ).resolves.toMatchObject({ confirmationId: "conf-1" });

    // Different actor using the same idempotencyKey MUST fail with ConflictException instead of replaying receipt
    await expect(
      service.confirmFinalProfit("gm-2", "project-1", {
        expectedProjectionFingerprint: "projection-fingerprint",
        idempotencyKey: baseCommand.idempotencyKey,
        submissionId: "3a648f91-5085-4dad-b6fb-d5b9aac5d9f7"
      })
    ).rejects.toThrow("幂等键已用于不同的项目收口操作");
  });
});

describe("自营总包项目结项暂分与总包持资归集", () => {
  it("自营项目暂分利润时读取 self_operated_anchor 而非 external_affiliate，且不向结项事实泄漏外部施工企业主体", async () => {
    const readAt = new Date("2026-12-18T10:30:00.000Z");
    const tx = temporaryDistributionTx(readAt);
    tx.project.findUnique.mockResolvedValue({
      isActive: true,
      operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z"),
      contractingMode: "self_operated"
    });
    tx.projectAffiliateAssignment.findFirst.mockResolvedValue({
      id: "anchor-self-1",
      businessPartyVersionId: "company-version-1",
      affiliateNameSnapshot: "甲总包公司",
      affiliateCreditCodeSnapshot: "91310000GC"
    });
    const ledger = { appendConfirmedSourceInTransaction: jest.fn().mockResolvedValue({}) };
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["finance_director"]]])
        )
      } as never,
      { record: jest.fn() } as never,
      ledger as never
    );

    const res = await service.createTemporaryDistribution("finance-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: randomUUID(),
      basis: { summary: "自营项目允许暂分", evidenceFileIds: [] },
      projectParticipatingCompanyId: "participant-1",
      amountCents: "1000"
    });

    expect(res).toMatchObject({
      temporaryDistributionId: "temporary-1",
      profitAuthorizationId: "authorization-1",
      amountCents: "1000"
    });
    expect(tx.projectAffiliateAssignment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId: "project-1",
          assignmentKind: "self_operated_anchor",
          endedAt: null
        }
      })
    );
    expect(ledger.appendConfirmedSourceInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        affiliateAssignmentId: "anchor-self-1",
        affiliateBusinessPartyVersionId: "company-version-1",
        affiliateNameSnapshot: "甲总包公司",
        subjects: {},
        impacts: [
          expect.objectContaining({
            impactKind: "temporary_profit_distribution",
            subject: { kind: "participating_company", id: "company-1" }
          })
        ]
      }),
      "finance-user"
    );
  });

  it("自营项目缺失 self_operated_anchor 时返回准确的自营锚点冲突提示而非施工企业报错", async () => {
    const readAt = new Date("2026-12-18T10:30:00.000Z");
    const tx = temporaryDistributionTx(readAt);
    tx.project.findUnique.mockResolvedValue({
      isActive: true,
      operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z"),
      contractingMode: "self_operated"
    });
    tx.projectAffiliateAssignment.findFirst.mockResolvedValue(null);
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(completeProjection(readAt)) } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["finance_director"]]])
        )
      } as never,
      { record: jest.fn() } as never,
      { appendConfirmedSourceInTransaction: jest.fn() } as never
    );

    await expect(
      service.createTemporaryDistribution("finance-user", "project-1", {
        expectedProjectionFingerprint: "projection-fingerprint",
        idempotencyKey: randomUUID(),
        basis: { summary: "锚点缺失校验", evidenceFileIds: [] },
        projectParticipatingCompanyId: "participant-1",
        amountCents: "1000"
      })
    ).rejects.toThrow("项目经营账或自营总包锚点快照不完整，不能暂分利润");
  });

  it("自营项目结项分配按 companyEntityId 精准归集 owner_payment_to_company 持资（含冲减、下游实付与版本折叠），不重复计算且忽略外部施工企业分录", async () => {
    const readAt = new Date("2026-12-18T11:00:00.000Z");
    const tx = distributionTx(readAt);
    tx.projectCloseStageVersion.create.mockResolvedValue({
      id: "stage-self-6",
      stageKey: "profit_distribution_completed",
      revision: 1,
      status: "completed",
      confirmedAt: readAt
    });
    tx.projectCloseDistribution.create.mockResolvedValue({
      id: "distribution-self-1",
      revision: 1,
      confirmedAt: readAt
    });
    tx.projectProfitDistributionAuthorization.findMany.mockResolvedValue([]);
    const lockedProjection = completeProjection(readAt);
    lockedProjection.projection.details = [
      // 业主直接收款至我方总包公司（companyEntityId = "company-1"）：+5000
      {
        subjectKind: "participating_company",
        subjectId: "company-1",
        impactKind: "company_project_funds_increase",
        signedImpactCents: "5000"
      },
      // 业主直付对应的应收核减：不计入公司项目资金持资
      {
        subjectKind: "participating_company",
        subjectId: "company-1",
        impactKind: "receivable_decrease",
        signedImpactCents: "-5000"
      },
      // 业主直付冲减：-1000
      {
        subjectKind: "participating_company",
        subjectId: "company-1",
        impactKind: "company_project_funds_increase",
        signedImpactCents: "-1000"
      },
      // 下游实付（按 companyEntityVersionId 记账也能折叠到同一 companyEntityId）：-1500 => 净持资 2500
      {
        subjectKind: "participating_company",
        subjectId: "company-version-1",
        impactKind: "company_project_funds_decrease",
        signedImpactCents: "-1500"
      },
      // 外部施工企业分录（防御性测试）：绝不可混入总包持资
      {
        subjectKind: "construction_enterprise",
        subjectId: "company-1",
        impactKind: "construction_enterprise_funds_increase",
        signedImpactCents: "9999"
      }
    ];
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(lockedProjection) } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["general_manager"]]])
        )
      } as never,
      { record: jest.fn() } as never
    );

    await service.confirmDistribution("gm-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: randomUUID(),
      submissionId: "5a648f91-5085-4dad-b6fb-d5b9aac5d9f7"
    });

    // finalShare = 6000, currentCompanyProjectFunds = 2500 => existingFundsApplied = 2500, toReceive = 3500
    expect(tx.projectCloseDistributionLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          companyEntityId: "company-1",
          existingFundsAppliedCents: 2500n,
          actualTransferCents: 0n,
          toReceiveCents: 3500n,
          toReturnCents: 0n,
          sourceSnapshot: expect.objectContaining({
            currentCompanyProjectFundsCents: "2500"
          })
        })
      ]
    });
  });

  it("流式聚合投影 details 为空时优先从 companyProjectFundsByCompanyCents 归集总包持资（真实 PG16 路径回归）", async () => {
    const readAt = new Date("2026-12-18T10:30:00.000Z");
    const tx = distributionTx(readAt);
    tx.projectCloseStageVersion.create.mockResolvedValue({
      id: "stage-self-stream-6",
      stageKey: "profit_distribution_completed",
      revision: 1,
      status: "completed",
      confirmedAt: readAt
    });
    tx.projectCloseDistribution.create.mockResolvedValue({
      id: "distribution-self-stream-1",
      revision: 1,
      confirmedAt: readAt
    });
    tx.projectProfitDistributionAuthorization.findMany.mockResolvedValue([]);
    tx.projectTemporaryProfitDistribution.findMany.mockResolvedValue([]);
    const lockedProjection = completeProjection(readAt);
    lockedProjection.projection.details = [];
    (
      lockedProjection.projection as unknown as {
        companyProjectFundsByCompanyCents?: Record<string, string>;
      }
    ).companyProjectFundsByCompanyCents = {
      "company-1": "4000",
      "company-version-1": "-1500"
    };
    const service = new ProjectCloseProfitService(
      { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as never,
      { readProjectInTransaction: jest.fn().mockResolvedValue(lockedProjection) } as never,
      {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([["project-1", ["general_manager"]]])
        )
      } as never,
      { record: jest.fn() } as never
    );

    await service.confirmDistribution("gm-user", "project-1", {
      expectedProjectionFingerprint: "projection-fingerprint",
      idempotencyKey: randomUUID(),
      submissionId: "5a648f91-5085-4dad-b6fb-d5b9aac5d9f7"
    });

    expect(tx.projectCloseDistributionLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          companyEntityId: "company-1",
          existingFundsAppliedCents: 2500n,
          actualTransferCents: 0n,
          toReceiveCents: 3500n,
          toReturnCents: 0n,
          sourceSnapshot: expect.objectContaining({
            currentCompanyProjectFundsCents: "2500"
          })
        })
      ]
    });
  });
});
