import { Prisma } from "@prisma/client";

import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  simpleTakeoverOpeningPaidSourceBusinessId
} from "../contract-takeover/contract-takeover-operating-source.adapter";
import {
  EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
  EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE
} from "../expense-claim/expense-claim-operating-source.adapter";
import {
  OperatingSourceAdapterRegistry,
  type OperatingSourceAdapter,
  type OperatingSourceSnapshot
} from "../operating-ledger/operating-source-adapter";
import type { PrismaService } from "../database/prisma.service";
import {
  formatBackfillReportTable,
  parseBackfillCliArgs,
  runHistoricalTakeoverOperatingBackfill,
  type HistoricalTakeoverBackfillServices
} from "./backfill-historical-takeover-operating-ledger";

function makeAdapter(
  sourceType: string,
  snapshotsByProject: Record<string, OperatingSourceSnapshot[]>,
  buildFact: (snapshot: OperatingSourceSnapshot) => ReturnType<OperatingSourceAdapter["toOperatingFactInput"]>
): OperatingSourceAdapter {
  return {
    sourceType,
    async readProjectSnapshots(_tx, projectId) {
      return snapshotsByProject[projectId] ?? [];
    },
    async readSourceSnapshot(_tx, locator) {
      return (
        (snapshotsByProject[locator.projectId] ?? []).find(
          (item) => item.sourceBusinessId === locator.sourceBusinessId
        ) ?? null
      );
    },
    toOperatingFactInput(snapshot) {
      return buildFact(snapshot);
    }
  };
}

function makeSimpleSnapshot(
  projectId: string,
  sourceType: string,
  sourceBusinessId: string,
  sourceBusinessCode: string
): OperatingSourceSnapshot {
  return {
    projectId,
    sourceType,
    sourceBusinessId,
    sourceBusinessCode,
    sourceVersion: 1,
    status: "confirmed",
    sourceSnapshot: {
      formalStatus: "confirmed",
      sourceBusinessId
    } as Prisma.InputJsonObject
  };
}

function makeFakeFactInput(
  snapshot: OperatingSourceSnapshot,
  impacts: Array<{
    idempotencyKey: string;
    sourceImpactKey: string;
    impactKind: string;
    amountCents: bigint;
    direction: "increase" | "decrease" | "notice";
  }>
) {
  const now = new Date("2026-12-09T08:00:00.000Z");
  return {
    entryKind: "original" as const,
    input: {
      projectId: snapshot.projectId,
      sourceType: snapshot.sourceType,
      sourceBusinessId: snapshot.sourceBusinessId,
      sourceBusinessCode: snapshot.sourceBusinessCode,
      sourceVersion: snapshot.sourceVersion,
      idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}`,
      occurredAt: now,
      confirmedAt: now,
      confirmedByUserId: "user-director",
      factKind: "downstream_contract" as const,
      operatingLevel: "project" as const,
      evidenceLevel: "A" as const,
      amountCents: 1000n,
      currencyCode: "CNY" as const,
      direction: "neutral" as const,
      isBeforeOperatingLedgerEffectiveDate: false,
      affiliateAssignmentId: "aff-1",
      affiliateBusinessPartyVersionId: "bpv-aff-1",
      affiliateNameSnapshot: "测试施工企业",
      sourceSnapshot: snapshot.sourceSnapshot,
      subjects: {},
      impacts: impacts as never
    }
  };
}

function createHarness(options?: {
  operatingLedgerEffectiveDate?: Date | null;
  includePartyBVersionId?: string | null;
  includeUpwardTakeover?: boolean;
  hasAffiliate?: boolean;
  participants?: Array<{ effectiveFrom: Date; endedAt: Date | null }>;
  hasFinanceMember?: boolean;
  replayCreated?: boolean;
  compareDiffCount?: number;
  historicalPaidImpactKind?: string;
}) {
  const effectiveDate =
    options?.operatingLedgerEffectiveDate === undefined
      ? null
      : options.operatingLedgerEffectiveDate;
  const hasAffiliate = options?.hasAffiliate ?? true;
  const participants = options?.participants ?? [
    { effectiveFrom: new Date("2026-10-16T00:00:00.000Z"), endedAt: null }
  ];
  const hasFinanceMember = options?.hasFinanceMember ?? true;
  const replayCreated = options?.replayCreated ?? true;
  const compareDiffCount = options?.compareDiffCount ?? 0;

  let currentEffectiveDate = effectiveDate;
  const partyBSnapshots = [
    {
      id: "cps-1",
      contractVersionId: "cv-1",
      roleKey: "party_b",
      displayOrder: 0,
      businessPartyVersionId: options?.includePartyBVersionId ?? null,
      snapshot: {
        name: "云南供应材料公司",
        contactName: "张经理",
        contactPhone: "13800001111"
      }
    },
    ...(options?.includeUpwardTakeover
      ? [
          {
            id: "cps-upward",
            contractVersionId: "cv-upward",
            roleKey: "party_b",
            displayOrder: 0,
            businessPartyVersionId: null,
            snapshot: { name: "我方参与公司" }
          }
        ]
      : [])
  ];

  const takeovers = [
    {
      id: "tk-1",
      projectId: "proj-1",
      contractId: "ct-1",
      contractVersionId: "cv-1",
      historicalSettledCents: 273145208n,
      historicalPaidCents: 235685500n,
      historicalAdvancePaidCents: 0n,
      historicalInitialSettlementId: "set-1",
      activatedAt: new Date("2026-12-09T09:00:00.000Z")
    },
    ...(options?.includeUpwardTakeover
      ? [
          {
            id: "tk-upward",
            projectId: "proj-1",
            contractId: "ct-upward",
            contractVersionId: "cv-upward",
            historicalSettledCents: 50000000n,
            historicalPaidCents: 30000000n,
            historicalAdvancePaidCents: 0n,
            historicalInitialSettlementId: "set-upward",
            activatedAt: new Date("2026-12-09T09:30:00.000Z")
          }
        ]
      : [])
  ];

  const contracts = [
    {
      id: "ct-1",
      code: "HT-2026-001",
      temporaryCode: "HT-2026-001",
      name: "表外材料历史合同",
      counterparty: "云南供应材料公司",
      contractTypeKey: "material_purchase"
    },
    ...(options?.includeUpwardTakeover
      ? [
          {
            id: "ct-upward",
            code: "DS-2026-001",
            temporaryCode: "DS-2026-001",
            name: "对上历史合同",
            counterparty: "我方参与公司",
            contractTypeKey: "professional_subcontract"
          }
        ]
      : [])
  ];

  const versions = [
    {
      id: "cv-1",
      signingSubjectType: "affiliate",
      draftData: { simpleTakeover: { entry: "simple_takeover" } },
      amountCents: 300000000n,
      amountYuan: new Prisma.Decimal("3000000.0000"),
      numericProtocolVersion: 2,
      amountLimitType: "fixed"
    },
    ...(options?.includeUpwardTakeover
      ? [
          {
            id: "cv-upward",
            signingSubjectType: "upward",
            draftData: {
              historicalTakeover: true,
              relationship: "upward",
              simpleTakeover: { entry: "simple_takeover" }
            },
            amountCents: 100000000n,
            amountYuan: new Prisma.Decimal("1000000.0000"),
            numericProtocolVersion: 2,
            amountLimitType: "fixed"
          }
        ]
      : [])
  ];

  let operatingFactCount = 0;

  const projectUpdate = jest.fn(async ({ data }: { data: { operatingLedgerEffectiveDate: Date } }) => {
    currentEffectiveDate = data.operatingLedgerEffectiveDate;
    return { operatingLedgerEffectiveDate: currentEffectiveDate };
  });
  const partySnapshotUpdate = jest.fn(
    async ({ where, data }: { where: { id: string }; data: { businessPartyVersionId: string } }) => {
      const target = partyBSnapshots.find((row) => row.id === where.id);
      if (target) {
        target.businessPartyVersionId = data.businessPartyVersionId;
      }
      return target;
    }
  );
  const partySnapshotCreate = jest.fn();
  const businessPartyCreate = jest.fn(async ({ data }: { data: { name: string } }) => ({
    id: "bp-created-1",
    name: data.name,
    categories: ["material_supplier"],
    status: "active"
  }));
  const businessPartyVersionCreate = jest.fn(async () => ({
    id: "bpv-created-1",
    businessPartyId: "bp-created-1",
    versionNo: 1
  }));
  const auditRecord = jest.fn(async () => ({ id: "audit-1" }));

  const txMock = {
    $executeRaw: jest.fn(async () => 0),
    project: {
      findUnique: jest.fn(async () => ({
        id: "proj-1",
        isActive: true,
        operatingLedgerEffectiveDate: currentEffectiveDate
      })),
      update: projectUpdate
    },
    projectAffiliateAssignment: {
      findFirst: jest.fn(async () =>
        hasAffiliate ? { effectiveFrom: new Date("2026-10-16T00:00:00.000Z") } : null
      ),
      findMany: jest.fn(async () =>
        hasAffiliate
          ? [
              {
                businessPartyId: "bp-aff",
                businessPartyVersionId: "bpv-aff-1",
                affiliateNameSnapshot: "测试施工企业"
              }
            ]
          : []
      )
    },
    projectParticipatingCompany: {
      findMany: jest.fn(async () => participants)
    },
    companyEntityVersion: {
      findFirst: jest.fn(async () => null)
    },
    businessParty: {
      findUnique: jest.fn(async () => null),
      create: businessPartyCreate,
      update: jest.fn()
    },
    businessPartyVersion: {
      findFirst: jest.fn(async () => null),
      findUnique: jest.fn(async () => null),
      create: businessPartyVersionCreate
    },
    contractTakeover: {
      findMany: jest.fn(async () => takeovers)
    },
    contract: {
      findMany: jest.fn(async () => contracts)
    },
    contractVersion: {
      findMany: jest.fn(async () => versions)
    },
    contractPartySnapshot: {
      findMany: jest.fn(async () => partyBSnapshots),
      update: partySnapshotUpdate,
      create: partySnapshotCreate
    },
    contractTakeoverSettlementEvidence: {
      findMany: jest.fn(async () => [{ takeoverId: "tk-1" }])
    },
    operatingFact: {
      count: jest.fn(async () => operatingFactCount),
      findUnique: jest.fn(async () => null)
    }
  };

  const transactionSpy = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txMock));

  const expenseClaimFindMany = jest.fn(async () => [{ id: "ec-1" }]);
  const prisma = {
    $transaction: transactionSpy,
    project: {
      findMany: jest.fn(async ({ where }: { where: { code?: string } }) => {
        if (where.code && where.code !== "JGXM-001") return [];
        return [
          {
            id: "proj-1",
            code: "JGXM-001",
            name: "测试示范项目",
            isActive: true,
            operatingLedgerEffectiveDate: currentEffectiveDate
          }
        ];
      })
    },
    projectAffiliateAssignment: txMock.projectAffiliateAssignment,
    projectParticipatingCompany: txMock.projectParticipatingCompany,
    operatingFact: txMock.operatingFact,
    contractTakeover: txMock.contractTakeover,
    contract: txMock.contract,
    contractVersion: txMock.contractVersion,
    contractPartySnapshot: txMock.contractPartySnapshot,
    contractTakeoverSettlementEvidence: txMock.contractTakeoverSettlementEvidence,
    expenseClaim: {
      findMany: expenseClaimFindMany
    },
    expenseClaimPaymentExecution: {
      count: jest.fn(async () => 1)
    },
    projectMember: {
      findMany: jest.fn(async () =>
        hasFinanceMember ? [{ userId: "user-finance", positionKey: "finance_director" }] : []
      )
    },
    userPosition: {
      findMany: jest.fn(async () => [])
    },
    position: {
      findMany: jest.fn(async () => [])
    },
    user: {
      findMany: jest.fn(async () => (hasFinanceMember ? [{ id: "user-finance" }] : []))
    }
  } as unknown as PrismaService;

  const contractSnap = makeSimpleSnapshot("proj-1", "contract_version", "cv-1", "HT-2026-001");
  const settlementSnap = makeSimpleSnapshot("proj-1", "settlement", "set-1", "HT-OPEN-tk-1");
  const openingPaidSnap = makeSimpleSnapshot(
    "proj-1",
    CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
    simpleTakeoverOpeningPaidSourceBusinessId("tk-1"),
    "HT-2026-001/历史期初已付"
  );
  const expenseApprovalSnap = makeSimpleSnapshot(
    "proj-1",
    EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
    "ec-1",
    "BX-2026-001"
  );
  const expensePaidSnap = makeSimpleSnapshot(
    "proj-1",
    EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
    "ecp-1",
    "BX-2026-001/实付/ecp-1"
  );

  const adapters: OperatingSourceAdapter[] = [
    makeAdapter("contract_version", { "proj-1": [contractSnap] }, (snap) =>
      makeFakeFactInput(snap, [
        {
          idempotencyKey: "k1",
          sourceImpactKey: "contract_commitment_reference",
          impactKind: "contract_commitment_reference",
          amountCents: 300000000n,
          direction: "increase"
        }
      ])
    ),
    makeAdapter("settlement", { "proj-1": [settlementSnap] }, (snap) =>
      makeFakeFactInput(snap, [
        {
          idempotencyKey: "k2",
          sourceImpactKey: "payable_increase",
          impactKind: "payable_increase",
          amountCents: 273145208n,
          direction: "increase"
        }
      ])
    ),
    makeAdapter(
      CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      { "proj-1": [openingPaidSnap] },
      (snap) =>
        makeFakeFactInput(snap, [
          {
            idempotencyKey: "k3",
            sourceImpactKey: "payable:set-1",
            impactKind: options?.historicalPaidImpactKind ?? "payable_decrease",
            amountCents: 235685500n,
            direction: "decrease"
          }
        ])
    ),
    makeAdapter(
      EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
      { "proj-1": [expenseApprovalSnap] },
      (snap) =>
        makeFakeFactInput(snap, [
          {
            idempotencyKey: "k4",
            sourceImpactKey: "confirmed_cost",
            impactKind: "confirmed_cost",
            amountCents: 50000n,
            direction: "increase"
          }
        ])
    ),
    makeAdapter(
      EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
      { "proj-1": [expensePaidSnap] },
      (snap) =>
        makeFakeFactInput(snap, [
          {
            idempotencyKey: "k5",
            sourceImpactKey: "company_project_funds_decrease",
            impactKind: "company_project_funds_decrease",
            amountCents: 50000n,
            direction: "decrease"
          }
        ])
    )
  ];

  const registry = new OperatingSourceAdapterRegistry(
    adapters,
    adapters.map((adapter) => adapter.sourceType)
  );

  const replayFromSourceInTransaction = jest.fn(async () => {
    if (replayCreated) {
      operatingFactCount += 1;
    }
    return {
      factId: `fact-${operatingFactCount}`,
      created: replayCreated,
      impactIds: ["imp-1"]
    };
  });

  const assertProjectFinanceAccessInTransaction = jest.fn(async () => undefined);
  const compareProject = jest.fn(async () => ({
    projectId: "proj-1",
    consistent: compareDiffCount === 0,
    summary: {
      expectedFacts: 5,
      actualFacts: 5 - compareDiffCount,
      expectedImpacts: 5,
      actualImpacts: 5 - compareDiffCount,
      differenceCount: compareDiffCount
    },
    differences:
      compareDiffCount > 0
        ? [
            {
              kind: "missing_fact" as const,
              sourceType: "settlement",
              sourceBusinessId: "set-1",
              sourceBusinessCode: "HT-OPEN-tk-1",
              message: "缺少经营事实"
            }
          ]
        : []
  }));

  const getProjectView = jest.fn(async () => ({
    schema: "operating_projection/V2" as const,
    numericProtocolVersion: 2 as const,
    commitments: {
      contractCommitmentCents: "300000000",
      contractCommitmentYuan: "3000000.0000",
      knownContractCommitmentYuan: "3000000.0000",
      unknownContractCommitmentCount: 0
    },
    relationshipTotals: [
      {
        relationship: "outside" as const,
        label: "表外合同",
        contractCommitmentCents: "300000000",
        contractCommitmentYuan: "3000000.0000",
        knownContractCommitmentYuan: "3000000.0000",
        unknownContractCommitmentCount: 0
      }
    ],
    contractDrilldown: [
      {
        contractKey: "ct-1",
        settledCents: "273145208",
        paidCents: "235685500",
        unpaidCents: "37459708"
      }
    ],
    distribution: {
      cashCeilingCents: "0"
    },
    actualFunds: {
      confirmedProjectOutflowsCents: "50000",
      netProjectCashPositionCents: "-50000"
    }
  }));

  const services: HistoricalTakeoverBackfillServices = {
    operatingLedger: {
      assertProjectFinanceAccessInTransaction,
      replayFromSourceInTransaction: replayFromSourceInTransaction as never
    },
    registry,
    replayService: { compareProject },
    audit: { record: auditRecord as never },
    operatingProjection: { getProjectView: getProjectView as never }
  };

  return {
    prisma,
    services,
    spies: {
      transactionSpy,
      projectUpdate,
      partySnapshotUpdate,
      partySnapshotCreate,
      businessPartyCreate,
      businessPartyVersionCreate,
      auditRecord,
      assertProjectFinanceAccessInTransaction,
      replayFromSourceInTransaction,
      compareProject,
      getProjectView,
      expenseClaimFindMany
    },
    state: {
      partyBSnapshots
    }
  };
}

describe("backfill-historical-takeover-operating-ledger", () => {
  describe("parseBackfillCliArgs", () => {
    it("defaults to dry_run and supports --project-code and --actor-user-id", () => {
      expect(parseBackfillCliArgs([])).toEqual({
        mode: "dry_run",
        jsonOnly: false,
        help: false
      });
      expect(
        parseBackfillCliArgs([
          "--apply",
          "--project-code",
          "JGXM-001",
          "--actor-user-id=user-1",
          "--json"
        ])
      ).toEqual({
        mode: "apply",
        projectCode: "JGXM-001",
        actorUserId: "user-1",
        jsonOnly: true,
        help: false
      });
    });

    it("rejects conflicting --dry-run and --apply flags or unknown options", () => {
      expect(() => parseBackfillCliArgs(["--dry-run", "--apply"])).toThrow(
        "--dry-run 与 --apply 不能同时指定"
      );
      expect(() => parseBackfillCliArgs(["--project-code"])).toThrow(
        "参数 --project-code 缺少项目编号"
      );
      expect(() => parseBackfillCliArgs(["--unknown"])).toThrow("不支持的参数");
    });
  });

  it("defaults to strict read-only --dry-run with zero DB writes and accurate preview", async () => {
    const harness = createHarness({ includeUpwardTakeover: true });

    const report = await runHistoricalTakeoverOperatingBackfill(
      harness.prisma,
      harness.services
    );

    expect(report.mode).toBe("dry_run");
    expect(report.totals.projectsScanned).toBe(1);
    expect(report.totals.projectsApplied).toBe(0);
    expect(report.totals.projectsActivated).toBe(0);
    expect(report.totals.partyBBoundCount).toBe(0);
    expect(report.totals.factsCreated).toBe(0);

    // Zero writes in dry-run
    expect(harness.spies.transactionSpy).not.toHaveBeenCalled();
    expect(harness.spies.projectUpdate).not.toHaveBeenCalled();
    expect(harness.spies.businessPartyCreate).not.toHaveBeenCalled();
    expect(harness.spies.partySnapshotUpdate).not.toHaveBeenCalled();
    expect(harness.spies.replayFromSourceInTransaction).not.toHaveBeenCalled();
    expect(harness.spies.auditRecord).not.toHaveBeenCalled();
    expect(harness.spies.compareProject).not.toHaveBeenCalled();

    const row = report.projects[0]!;
    expect(row.status).toBe("preview");
    expect(row.autoActivation).toEqual({
      alreadyActive: false,
      canActivate: true,
      activated: false,
      plannedEffectiveDate: "2026-10-16",
      effectiveDateAfter: null
    });
    // Upward takeover must NOT be queued for downstream BusinessParty binding
    expect(row.partyB.unboundDownstreamTakeoversBefore).toBe(1);
    expect(row.partyB.bindings).toHaveLength(1);
    expect(row.partyB.bindings[0]!.takeoverId).toBe("tk-1");
    expect(row.partyB.bindings[0]!.partyBName).toBe("云南供应材料公司");
    // Downstream preview excludes upward settled/paid
    expect(row.after.effectiveContractAmountYuan).toBe("3000000.0000");
    expect(row.after.settledCents).toBe("273145208");
    expect(row.after.paidCents).toBe("235685500");
    expect(row.after.unpaidCents).toBe("37459708");
    expect(row.replay.expenseClaimApprovalsDiscovered).toBe(1);
    expect(row.replay.expenseClaimPaymentsDiscovered).toBe(1);
    expect(harness.spies.expenseClaimFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "proj-1",
          approvedAt: { not: null },
          voidedAt: null
        })
      })
    );

    const table = formatBackfillReportTable(report);
    expect(table).toContain("JGXM-001");
    expect(table).toContain("NULL->2026-10-16");
  });

  it("executes --apply atomically: activates project, binds party_b without mutating snapshot, replays all sources, writes audit, and verifies compareProject=0 diffs", async () => {
    const harness = createHarness({ includeUpwardTakeover: true });

    const report = await runHistoricalTakeoverOperatingBackfill(
      harness.prisma,
      harness.services,
      { mode: "apply", projectCode: "JGXM-001" }
    );

    expect(report.mode).toBe("apply");
    expect(report.totals.projectsApplied).toBe(1);
    expect(report.totals.projectsActivated).toBe(1);
    expect(report.totals.partyBBoundCount).toBe(1);
    expect(report.totals.factsCreated).toBe(5);
    expect(report.totals.expenseClaimsReplayed).toBe(2);
    expect(report.totals.compareDiffTotal).toBe(0);

    // Project auto-activated
    expect(harness.spies.projectUpdate).toHaveBeenCalledTimes(1);
    expect(harness.spies.projectUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "proj-1" },
        data: { operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z") }
      })
    );

    // Only downstream party_b updated, and ONLY businessPartyVersionId mutated (snapshot untouched!)
    expect(harness.spies.partySnapshotUpdate).toHaveBeenCalledTimes(1);
    expect(harness.spies.partySnapshotUpdate).toHaveBeenCalledWith({
      where: { id: "cps-1" },
      data: { businessPartyVersionId: "bpv-created-1" }
    });
    expect(harness.state.partyBSnapshots[0]!.snapshot).toEqual({
      name: "云南供应材料公司",
      contactName: "张经理",
      contactPhone: "13800001111"
    });
    // Upward party_b remains NULL
    expect(harness.state.partyBSnapshots[1]!.businessPartyVersionId).toBeNull();

    // All 5 formal sources replayed
    expect(harness.spies.replayFromSourceInTransaction).toHaveBeenCalledTimes(5);
    // Audit log recorded for backfill apply
    expect(harness.spies.auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorUserId: "user-finance",
        action: "operating_ledger.historical_takeover_backfill.apply",
        businessType: "project",
        businessId: "proj-1"
      })
    );
    // Post-apply compareProject verified with 0 diffs
    expect(harness.spies.compareProject).toHaveBeenCalledWith("proj-1", "user-finance");

    const row = report.projects[0]!;
    expect(row.status).toBe("applied");
    expect(row.compareProject).toEqual({
      executed: true,
      consistent: true,
      expectedFacts: 5,
      actualFacts: 5,
      differenceCount: 0
    });
    expect(row.replay.historicalPaidLeftAvailableFundsUntouched).toBe(true);
    expect(row.after.availableFundsCents).toBe("0");
    expect(row.after.unpaidCents).toBe("37459708");
  });

  it("is idempotent on repeated --apply runs when already activated and bound", async () => {
    const harness = createHarness({
      operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z"),
      includePartyBVersionId: "bpv-existing-1",
      replayCreated: false
    });

    const report = await runHistoricalTakeoverOperatingBackfill(
      harness.prisma,
      harness.services,
      { mode: "apply" }
    );

    expect(report.totals.projectsActivated).toBe(0);
    expect(report.totals.partyBBoundCount).toBe(0);
    expect(report.totals.factsCreated).toBe(0);
    expect(report.totals.factsAlreadyExisted).toBe(5);
    expect(report.totals.compareDiffTotal).toBe(0);
    expect(harness.spies.projectUpdate).not.toHaveBeenCalled();
    expect(harness.spies.partySnapshotUpdate).not.toHaveBeenCalled();
  });

  it("handles gapped participating company intervals per PG16 continuous coverage rule", async () => {
    const harness = createHarness({
      participants: [
        {
          effectiveFrom: new Date("2026-08-01T00:00:00.000Z"),
          endedAt: new Date("2026-09-01T00:00:00.000Z")
        },
        {
          effectiveFrom: new Date("2026-11-01T00:00:00.000Z"),
          endedAt: null
        }
      ]
    });

    const report = await runHistoricalTakeoverOperatingBackfill(
      harness.prisma,
      harness.services,
      { mode: "dry_run" }
    );

    expect(report.projects[0]!.autoActivation.plannedEffectiveDate).toBe("2026-11-01");
  });

  it("skips projects without construction enterprise or unbounded participating company", async () => {
    const harness = createHarness({ hasAffiliate: false });

    const report = await runHistoricalTakeoverOperatingBackfill(
      harness.prisma,
      harness.services,
      { mode: "apply" }
    );

    expect(report.projects[0]!.status).toBe("skipped_not_ready");
    expect(report.totals.projectsSkippedNotReady).toBe(1);
    expect(harness.spies.transactionSpy).not.toHaveBeenCalled();
  });

  it("fails explicitly when compareProject reports non-zero diffs after apply", async () => {
    const harness = createHarness({ compareDiffCount: 1 });

    await expect(
      runHistoricalTakeoverOperatingBackfill(harness.prisma, harness.services, {
        mode: "apply"
      })
    ).rejects.toThrow("回填后一致性校验失败（differenceCount=1）");
  });

  it("blocks redline violation if simple historical opening paid ever emits a funds_decrease impact", async () => {
    const harness = createHarness({
      historicalPaidImpactKind: "company_project_funds_decrease"
    });

    await expect(
      runHistoricalTakeoverOperatingBackfill(harness.prisma, harness.services, {
        mode: "apply"
      })
    ).rejects.toThrow("红线拦截：项目 JGXM-001 历史合同期初已付产生了 1 条资金扣减分录");
  });

  it("throws when --project-code filter matches no active project", async () => {
    const harness = createHarness();

    await expect(
      runHistoricalTakeoverOperatingBackfill(harness.prisma, harness.services, {
        mode: "dry_run",
        projectCode: "NON-EXISTENT"
      })
    ).rejects.toThrow("未找到编号为 NON-EXISTENT 的有效项目");
  });
});
