import { Prisma } from "@prisma/client";
import { OperatingProjectionService } from "./operating-projection.service";
import {
  advanceExpiredProjectBoundaries,
  persistProjectSnapshot,
  readPersistedProjectSnapshot
} from "./projection-persisted-snapshot";
import {
  ProjectionSnapshotCache,
  readProjectionWatermarkState
} from "./projection-snapshot-cache";

function makeFastWatermarkHarness(options: {
  initialProjectVersion?: bigint;
  initialGlobalVersion?: bigint;
  projectCode?: string;
  projectName?: string;
  crossedBoundary?: boolean;
  delayFactQueryMs?: number;
  facts?: Array<Record<string, unknown>>;
  impacts?: Array<Record<string, unknown>>;
} = {}) {
  const state = {
    projectVersion: options.initialProjectVersion ?? 1n,
    globalVersion: options.initialGlobalVersion ?? 1n,
    projectCode: options.projectCode ?? "XM-3A",
    projectName: options.projectName ?? "波次3A测试项目",
    crossedBoundary: options.crossedBoundary ?? false,
    facts: options.facts ?? [],
    impacts: options.impacts ?? [],
    persistedRow: null as null | {
      projectId: string;
      numericProtocolVersion: number;
      businessDate: string;
      projectWatermarkVersion: bigint;
      globalWatermarkVersion: bigint;
      projectMetadataDigest: string;
      contextFingerprint: string;
      projectionPayload: unknown;
      computedAt: Date;
    },
    counters: {
      fastWatermarkQueries: 0,
      legacyWatermarkQueries: 0,
      preflightQueries: 0,
      factScans: 0,
      persistedReads: 0,
      persistedWrites: 0,
      boundaryAdvances: 0,
      companyTransferReads: 0,
      clearingCaseQueries: 0
    }
  };

  const readAt = new Date("2026-12-10T02:00:00.000Z");

  const makeTx = () => ({
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    $queryRaw: jest.fn(async (query: Prisma.Sql) => {
      const sql = query.strings.join(" ");
      if (sql.includes("CURRENT_TIMESTAMP")) {
        return [{ readAt }];
      }
      if (sql.includes("ProjectLedgerWatermark")) {
        state.counters.fastWatermarkQueries += 1;
        return [
          {
            watermarkSchema: "jg_proj_fast_wm_v2",
            globalVersion: state.globalVersion,
            projectRows: [
              {
                projectId: "p-3a",
                code: state.projectCode,
                name: state.projectName,
                version: state.projectVersion.toString(),
                crossedBoundary: state.crossedBoundary
              }
            ]
          }
        ];
      }
      if (sql.includes('AS "watermarkSchema"')) {
        state.counters.legacyWatermarkQueries += 1;
        return [
          {
            watermarkSchema: "jg_proj_wm_v1",
            factWm: `${state.facts.length}:2026-12-10:2026-12-10:${state.facts.length}`,
            impactWm: `${state.impacts.length}:2026-12-10`,
            refundWm: "0:",
            attrWm: "0:",
            cashLinkWm: "0:",
            affiliateWm: "0::",
            companyWm: "0::",
            clearingWm: "0::0::0::0::0",
            reserveWm: "0:::0",
            disputeWm: "0:::0",
            takeoverWm: "0:::0",
            projectWm: `1:${state.projectCode}:${state.projectName}`,
            companyEntityVersionWm: "none",
            fundAccountWm: "none",
            expenseCostBearingWm: "0::",
            cashReturnWm: "0::",
            offlineBackfillWm: "0:::"
          }
        ];
      }
      if (sql.includes("jg_find_payment_projection_correction_executions_v1")) return [];
      if (sql.includes('AS "workFactCount"')) {
        state.counters.preflightQueries += 1;
        return [{ workFactCount: BigInt(state.facts.length), workImpactCount: BigInt(state.impacts.length), workBytes: 256n, targetCount: 0n }];
      }
      if (sql.includes('AS "maxSnapshotBytes"')) {
        return [{ replacementCount: 0n, snapshotBytes: 0n, maxSnapshotBytes: 0 }];
      }
      return [];
    }),
    projectLedgerWatermark: {
      findUnique: jest.fn().mockResolvedValue(null)
    },
    projectOperatingProjectionSnapshot: {
      findUnique: jest.fn(async ({ where }: { where: { projectId_numericProtocolVersion: { projectId: string; numericProtocolVersion: number } } }) => {
        state.counters.persistedReads += 1;
        const target = where.projectId_numericProtocolVersion;
        if (
          state.persistedRow &&
          state.persistedRow.projectId === target.projectId &&
          state.persistedRow.numericProtocolVersion === target.numericProtocolVersion
        ) {
          return state.persistedRow;
        }
        return null;
      })
    },
    project: {
      findMany: jest.fn(async () => [{ id: "p-3a", code: state.projectCode, name: state.projectName }])
    },
    projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
    projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
    companyEntityVersion: { findMany: jest.fn().mockResolvedValue([]) },
    operatingFact: {
      findMany: jest.fn(async (args?: { where?: { sourceType?: { in?: string[] } } }) => {
        if (args?.where?.sourceType?.in) {
          return [];
        }
        state.counters.factScans += 1;
        if (options.delayFactQueryMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayFactQueryMs));
        }
        return state.facts;
      })
    },
    operatingImpactEntry: {
      findMany: jest.fn(async () => state.impacts)
    },
    paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) },
    projectNecessaryExpenseReserveEntry: { findMany: jest.fn().mockResolvedValue([]) },
    projectNecessaryExpenseReserveReplacement: { findMany: jest.fn().mockResolvedValue([]) },
    projectFundDisputeEntry: { findMany: jest.fn().mockResolvedValue([]) },
    projectFundDisputeReplacement: { findMany: jest.fn().mockResolvedValue([]) },
    companyTransfer: {
      findMany: jest.fn(async () => {
        state.counters.companyTransferReads += 1;
        return [];
      })
    },
    companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
    contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
    projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
    clearingCase: {
      findMany: jest.fn(async () => {
        state.counters.clearingCaseQueries += 1;
        return [];
      })
    },
    interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
    registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
    projectCashReturnRegistration: { findMany: jest.fn().mockResolvedValue([]) },
    offlinePaidBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) }
  });

  const prisma = {
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work(makeTx())),
    projectLedgerWatermark: {
      findUnique: jest.fn()
    },
    projectOperatingProjectionSnapshot: {
      findUnique: jest.fn()
    },
    $executeRaw: jest.fn(async (query: Prisma.Sql) => {
      const sql = query.strings.join(" ");
      if (sql.includes('UPDATE public."ProjectLedgerWatermark"')) {
        state.counters.boundaryAdvances += 1;
        state.crossedBoundary = false;
        state.projectVersion += 1n;
        return 1;
      }
      if (sql.includes('INSERT INTO public."ProjectOperatingProjectionSnapshot"')) {
        state.counters.persistedWrites += 1;
        const [
          projectId,
          numericProtocolVersion,
          businessDate,
          projectWatermarkVersion,
          globalWatermarkVersion,
          projectMetadataDigest,
          contextFingerprint,
          payloadJson,
          computedAt
        ] = query.values as [
          string,
          number,
          string,
          bigint,
          bigint,
          string,
          string,
          string,
          Date
        ];
        state.persistedRow = {
          projectId,
          numericProtocolVersion,
          businessDate,
          projectWatermarkVersion,
          globalWatermarkVersion,
          projectMetadataDigest,
          contextFingerprint,
          projectionPayload: JSON.parse(payloadJson),
          computedAt
        };
      }
      return 1;
    })
  };

  const visibility = {
    visibleRequestedProjectIdsInTransaction: jest.fn(async (_tx: unknown, _actor: string, ids: string[]) => ids),
    visibleProjectIdsWithinBudgetInTransaction: jest.fn().mockResolvedValue(["p-3a"]),
    effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["p-3a", ["finance_director"]]]))
  };
  const clearing = {
    readClearingReconciliationRiskInTransaction: jest.fn().mockResolvedValue({
      projectId: "p-3a",
      relationshipCompleteness: "complete",
      openPendingGrossCents: 0n,
      openCoveredCents: 0n,
      openUncoveredCents: 0n,
      continuedWithheldRetainedCents: 0n,
      coveredWithheldSources: [],
      items: []
    })
  };

  const service = new OperatingProjectionService(
    prisma as never,
    visibility as never,
    clearing as never,
    { record: jest.fn() } as never,
    { confirmPassword: jest.fn() } as never
  );

  return { state, prisma, service, makeTx, readAt };
}

function makeContractAndPaymentFacts(amountCents: bigint, paidCents: bigint) {
  const occurredAt = new Date("2026-12-09T04:00:00.000Z");
  const confirmedAt = new Date("2026-12-09T04:05:00.000Z");
  const baseFact = {
    projectId: "p-3a",
    status: "confirmed",
    occurredAt,
    confirmedAt,
    createdAt: confirmedAt,
    affiliateBusinessPartyVersionId: "aff-ver-1",
    affiliateNameSnapshot: "华建施工公司",
    operatingLevel: "formal",
    evidenceLevel: "A",
    numericProtocolVersion: 1,
    amountYuan: null,
    entryKind: "original",
    adjustsFactId: null,
    debtorSubjectKind: null,
    debtorSubjectId: null,
    creditorSubjectKind: null,
    creditorSubjectId: null,
    approvedPayerSubjectKind: null,
    approvedPayerSubjectId: null,
    actualPayerSubjectKind: null,
    actualPayerSubjectId: null,
    payeeSubjectKind: null,
    payeeSubjectId: null,
    costBearingCompanySubjectKind: null,
    costBearingCompanySubjectId: null,
    basisSnapshot: {}
  };

  const facts = [
    {
      ...baseFact,
      id: "fact-contract-1",
      sourceType: "contract_version",
      sourceBusinessId: "cv-1",
      sourceVersion: 1,
      sourceBusinessCode: "HT-2026-001",
      factKind: "downstream_contract",
      amountCents,
      direction: "increase",
      sourceSnapshot: { contractId: "c-1", signingSubjectType: "our_company", companyEntityVersionId: "co-ver-1" },
      subjectSnapshot: { debtor: { kind: "participating_company", id: "co-ver-1", name: "我方公司" } }
    },
    {
      ...baseFact,
      id: "fact-settlement-1",
      sourceType: "settlement",
      sourceBusinessId: "st-1",
      sourceVersion: 1,
      sourceBusinessCode: "JS-2026-001",
      factKind: "downstream_settlement",
      amountCents,
      direction: "increase",
      sourceSnapshot: { contractId: "c-1", signingSubjectType: "our_company", companyEntityVersionId: "co-ver-1" },
      subjectSnapshot: {}
    },
    {
      ...baseFact,
      id: "fact-payment-1",
      sourceType: "payment_execution",
      sourceBusinessId: "pe-1",
      sourceVersion: 1,
      sourceBusinessCode: "FK-2026-001",
      factKind: "downstream_payment",
      amountCents: paidCents,
      direction: "decrease",
      sourceSnapshot: { contractId: "c-1", signingSubjectType: "our_company", companyEntityVersionId: "co-ver-1" },
      subjectSnapshot: {}
    }
  ];

  const impacts = [
    {
      id: "imp-1",
      factId: "fact-contract-1",
      projectId: "p-3a",
      sourceType: "contract_version",
      sourceBusinessId: "cv-1",
      impactKind: "contract_commitment_reference",
      amountCents,
      numericProtocolVersion: 1,
      amountYuan: null,
      direction: "increase",
      subjectRole: "debtor",
      subjectKind: "participating_company",
      subjectId: "co-ver-1",
      costCategoryCode: "material",
      fundPurpose: null,
      description: "合同承诺",
      impactSnapshot: {},
      createdAt: confirmedAt
    },
    {
      id: "imp-2",
      factId: "fact-settlement-1",
      projectId: "p-3a",
      sourceType: "settlement",
      sourceBusinessId: "st-1",
      impactKind: "confirmed_cost",
      amountCents,
      numericProtocolVersion: 1,
      amountYuan: null,
      direction: "increase",
      subjectRole: "cost_bearing_company",
      subjectKind: "participating_company",
      subjectId: "co-ver-1",
      costCategoryCode: "material",
      fundPurpose: null,
      description: "结算成本",
      impactSnapshot: {},
      createdAt: confirmedAt
    },
    {
      id: "imp-3",
      factId: "fact-settlement-1",
      projectId: "p-3a",
      sourceType: "settlement",
      sourceBusinessId: "st-1",
      impactKind: "payable_increase",
      amountCents,
      numericProtocolVersion: 1,
      amountYuan: null,
      direction: "increase",
      subjectRole: "creditor",
      subjectKind: "counterparty",
      subjectId: "cp-1",
      costCategoryCode: "material",
      fundPurpose: null,
      description: "结算应付",
      impactSnapshot: {},
      createdAt: confirmedAt
    },
    {
      id: "imp-4",
      factId: "fact-payment-1",
      projectId: "p-3a",
      sourceType: "payment_execution",
      sourceBusinessId: "pe-1",
      impactKind: "payable_decrease",
      amountCents: paidCents,
      numericProtocolVersion: 1,
      amountYuan: null,
      direction: "decrease",
      subjectRole: "creditor",
      subjectKind: "counterparty",
      subjectId: "cp-1",
      costCategoryCode: "material",
      fundPurpose: null,
      description: "付款核减应付",
      impactSnapshot: {},
      createdAt: confirmedAt
    },
    {
      id: "imp-5",
      factId: "fact-payment-1",
      projectId: "p-3a",
      sourceType: "payment_execution",
      sourceBusinessId: "pe-1",
      impactKind: "company_project_funds_decrease",
      amountCents: paidCents,
      numericProtocolVersion: 1,
      amountYuan: null,
      direction: "decrease",
      subjectRole: "actual_payer",
      subjectKind: "participating_company",
      subjectId: "co-ver-1",
      costCategoryCode: "material",
      fundPurpose: null,
      description: "我方公司实付",
      impactSnapshot: {},
      createdAt: confirmedAt
    }
  ];

  return { facts, impacts };
}

describe("Wave 3A (#663): O(1) transactional watermark, persisted snapshot, single-flight, and 100% parity", () => {
  afterEach(() => {
    delete process.env.OPERATING_PROJECTION_FAST_WATERMARK_ENABLED;
    delete process.env.OPERATING_PROJECTION_PERSISTED_SNAPSHOT_ENABLED;
  });

  it("uses 1-query fast ProjectLedgerWatermark, serves persisted DB snapshot across memory restarts in O(1), and invalidates immediately on mutation with 100% financial parity", async () => {
    const initialData = makeContractAndPaymentFacts(500_000n, 200_000n);
    const harness = makeFastWatermarkHarness({
      initialProjectVersion: 5n,
      initialGlobalVersion: 2n,
      facts: initialData.facts,
      impacts: initialData.impacts
    });

    // 1) Cold miss: rebuilds once, uses 1 fast watermark query (zero legacy 17-table scans), and persists snapshot to DB.
    const coldView = await harness.service.getProjectView("user-1", { projectId: "p-3a" });
    expect(harness.state.counters.fastWatermarkQueries).toBe(1);
    expect(harness.state.counters.legacyWatermarkQueries).toBe(0);
    expect(harness.state.counters.factScans).toBe(1);
    expect(harness.state.counters.persistedWrites).toBe(1);
    expect(coldView.commitments.contractCommitmentCents).toBe("500000");
    expect(coldView.operating.confirmedCostCents).toBe("500000");
    expect(coldView.operating.payableCents).toBe("300000");
    expect(coldView.actualFunds.confirmedProjectOutflowsCents).toBe("200000");

    // 2) Warm memory hit: 1 fast watermark query, ZERO preflight, ZERO raw fact scans, ZERO persisted DB reads!
    const warmMemView = await harness.service.getProjectView("user-1", { projectId: "p-3a" });
    expect(warmMemView).toEqual(coldView);
    expect(harness.state.counters.fastWatermarkQueries).toBe(2);
    expect(harness.state.counters.factScans).toBe(1);
    expect(harness.state.counters.preflightQueries).toBe(1);

    // 3) Simulate process restart (clear in-memory cache): serves directly from persisted ProjectOperatingProjectionSnapshot in O(1)!
    harness.service.clearSnapshotCache();
    const persistedHitView = await harness.service.getProjectView("user-1", { projectId: "p-3a" });
    expect(persistedHitView).toEqual(coldView);
    expect(harness.state.counters.factScans).toBe(1); // STILL zero raw detail scans!
    expect(harness.state.counters.preflightQueries).toBe(1);
    expect(harness.service.getSnapshotCacheStats().persistedHits).toBe(1);

    // 4) Financial mutation advances ProjectLedgerWatermark version (5 -> 6): immediately invalidates both memory and persisted snapshot!
    const mutatedData = makeContractAndPaymentFacts(500_000n, 350_000n);
    harness.state.facts = mutatedData.facts;
    harness.state.impacts = mutatedData.impacts;
    harness.state.projectVersion = 6n;

    const afterMutationView = await harness.service.getProjectView("user-1", { projectId: "p-3a" });
    expect(harness.state.counters.factScans).toBe(2);
    expect(harness.state.counters.persistedWrites).toBe(2);
    expect(afterMutationView.operating.payableCents).toBe("150000");
    expect(afterMutationView.actualFunds.confirmedProjectOutflowsCents).toBe("350000");

    // 5) Parity proof: compare fast watermark + persisted snapshot view against completely uncached full legacy rebuild!
    process.env.OPERATING_PROJECTION_FAST_WATERMARK_ENABLED = "false";
    process.env.OPERATING_PROJECTION_PERSISTED_SNAPSHOT_ENABLED = "false";
    harness.service.clearSnapshotCache();
    const authoritativeFullRebuild = await harness.service.getProjectView("user-1", { projectId: "p-3a" });
    expect(harness.state.counters.legacyWatermarkQueries).toBe(1);
    expect(afterMutationView).toEqual(authoritativeFullRebuild);
  });

  it("coalesces concurrent cache misses on the same watermark via Single-Flight (1 rebuild instead of N) and isolates different watermarks", async () => {
    const data = makeContractAndPaymentFacts(800_000n, 100_000n);
    const harness = makeFastWatermarkHarness({
      initialProjectVersion: 10n,
      delayFactQueryMs: 40,
      facts: data.facts,
      impacts: data.impacts
    });

    // Fire 5 concurrent cold reads from distinct authorized users on the same project & watermark
    const results = await Promise.all([
      harness.service.getProjectView("user-1", { projectId: "p-3a" }),
      harness.service.getProjectView("user-2", { projectId: "p-3a" }),
      harness.service.getProjectView("user-3", { projectId: "p-3a" }),
      harness.service.getProjectView("user-4", { projectId: "p-3a" }),
      harness.service.getProjectView("user-5", { projectId: "p-3a" })
    ]);

    // Exactly ONE authoritative rebuild ran; the other 4 coalesced onto the leader!
    expect(harness.state.counters.factScans).toBe(1);
    expect(harness.state.counters.preflightQueries).toBe(1);
    expect(harness.service.getSnapshotCacheStats().singleFlightCoalesced).toBe(4);
    for (const view of results) {
      expect(view).toEqual(results[0]);
      expect(view.operating.payableCents).toBe("700000");
    }
  });

  it("falls back automatically to legacy MVCC watermark when a future intraday boundary crosses readAt", async () => {
    const harness = makeFastWatermarkHarness({
      initialProjectVersion: 3n,
      crossedBoundary: true
    });
    const state = await readProjectionWatermarkState(harness.makeTx() as never, {
      projectIds: ["p-3a"],
      cutoffAt: harness.readAt,
      readAt: harness.readAt,
      includeDetailTables: false
    });
    expect(state?.source).toBe("legacy_mvcc");
    expect(harness.state.counters.fastWatermarkQueries).toBe(1);
    expect(harness.state.counters.legacyWatermarkQueries).toBe(1);
  });

  it("enforces monotonic conditional upsert SQL in persistProjectSnapshot and fail-closed validation in readPersistedProjectSnapshot", async () => {
    const executeRaw = jest.fn().mockResolvedValue(1);
    const fakePrisma = {
      $executeRaw: executeRaw,
      projectOperatingProjectionSnapshot: { findUnique: jest.fn() }
    };
    const stored = await persistProjectSnapshot(fakePrisma as never, {
      projectId: "p-1",
      numericProtocolVersion: 1,
      businessDate: "2026-12-10",
      projectWatermarkVersion: 9n,
      globalWatermarkVersion: 3n,
      projectMetadataDigest: "meta-abc",
      contextFingerprint: "ctx-1",
      projection: { schema: "operating_projection/V1", companyTransferBalances: [] } as never,
      computedAt: new Date("2026-12-10T00:00:00.000Z")
    });
    expect(stored).toBe(true);
    const sql = (executeRaw.mock.calls[0]?.[0] as Prisma.Sql).strings.join(" ");
    expect(sql).toContain('ON CONFLICT ("projectId", "numericProtocolVersion") DO UPDATE');
    expect(sql).toContain('"projectWatermarkVersion" < EXCLUDED."projectWatermarkVersion"');

    // Mismatched metadata digest or tampered schema must fail closed (return null)
    const tx = {
      projectOperatingProjectionSnapshot: {
        findUnique: jest.fn().mockResolvedValue({
          businessDate: "2026-12-10",
          projectWatermarkVersion: 9n,
          globalWatermarkVersion: 3n,
          projectMetadataDigest: "meta-DIFFERENT",
          contextFingerprint: "ctx-1",
          projectionPayload: { _schema: "jg_proj_persisted_v1", projection: { schema: "operating_projection/V1" } }
        })
      }
    };
    const miss = await readPersistedProjectSnapshot(tx as never, {
      projectId: "p-1",
      numericProtocolVersion: 1,
      businessDate: "2026-12-10",
      projectWatermarkVersion: 9n,
      globalWatermarkVersion: 3n,
      projectMetadataDigest: "meta-abc"
    });
    expect(miss).toBeNull();
  });

  it("batches ClearingCase lookups across multi-project scopes instead of N serial queries", async () => {
    const projectIds = ["p-1", "p-2", "p-3", "p-4", "p-5"];
    const readAt = new Date("2026-12-10T02:00:00.000Z");
    const clearingCaseFindMany = jest.fn().mockResolvedValue([
      { id: "case-p2-1", projectId: "p-2" }
    ]);
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn(async (query: Prisma.Sql) => {
        const sql = query.strings.join(" ");
        if (sql.includes("CURRENT_TIMESTAMP")) return [{ readAt }];
        if (sql.includes('AS "workFactCount"')) return [{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }];
        if (sql.includes('AS "maxSnapshotBytes"')) return [{ replacementCount: 0n, snapshotBytes: 0n, maxSnapshotBytes: 0 }];
        return [];
      }),
      project: { findMany: jest.fn().mockResolvedValue(projectIds.map((id) => ({ id, code: id, name: id }))) },
      projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
      companyEntityVersion: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
      operatingImpactEntry: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) },
      projectNecessaryExpenseReserveEntry: { findMany: jest.fn().mockResolvedValue([]) },
      projectNecessaryExpenseReserveReplacement: { findMany: jest.fn().mockResolvedValue([]) },
      projectFundDisputeEntry: { findMany: jest.fn().mockResolvedValue([]) },
      projectFundDisputeReplacement: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      clearingCase: { findMany: clearingCaseFindMany },
      interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
      registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const clearing = {
      readClearingReconciliationRiskInTransaction: jest.fn().mockResolvedValue({
        projectId: "p-2",
        relationshipCompleteness: "complete",
        openPendingGrossCents: 0n,
        openCoveredCents: 0n,
        openUncoveredCents: 0n,
        continuedWithheldRetainedCents: 0n,
        coveredWithheldSources: [],
        items: []
      })
    };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      {
        visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue(projectIds),
        visibleProjectIdsWithinBudgetInTransaction: jest.fn().mockResolvedValue(projectIds),
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map(projectIds.map((id) => [id, ["finance_director"]]))
        )
      } as never,
      clearing as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await service.getAsOfView("user-1", { scopeKind: "projects", projectIds });
    // 1 single batched ClearingCase query for all 5 projects, and risk reader called ONLY for p-2!
    expect(clearingCaseFindMany).toHaveBeenCalledTimes(1);
    expect(clearing.readClearingReconciliationRiskInTransaction).toHaveBeenCalledTimes(1);
    expect(clearing.readClearingReconciliationRiskInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ projectId: "p-2", clearingCaseIds: ["case-p2-1"] })
    );
  });

  it("refreshes live companyTransferBalances for Single-Flight followers so cross-project transfers are never stale", async () => {
    const sample = makeContractAndPaymentFacts(500_000n, 100_000n);
    const harness = makeFastWatermarkHarness({
      ...sample,
      delayFactQueryMs: 40
    });

    const [leaderRes, followerRes] = await Promise.all([
      harness.service.getProjectView("user-1", { projectId: "p-3a" }),
      harness.service.getProjectView("user-2", { projectId: "p-3a" })
    ]);

    expect(harness.state.counters.factScans).toBe(1);
    expect(harness.service.getSnapshotCacheStats().singleFlightCoalesced).toBe(1);
    // Both leader AND joined follower read live companyTransferBalances independently
    expect(harness.state.counters.companyTransferReads).toBeGreaterThanOrEqual(2);
    expect(followerRes).toEqual(leaderRes);
  });

  it("never serves a hollow Tier-2 hydratedContext to callers needing full readContext (requireFullContext)", () => {
    const cache = new ProjectionSnapshotCache<{ ok: boolean }, { projectById: Map<string, string> }>();
    cache.set(
      "slot-1",
      "wm-1",
      { ok: true },
      { projectById: new Map() },
      { contextHydrated: false }
    );

    // Overview callers (requireFullContext = false) hit Tier 1
    expect(cache.match("slot-1", "wm-1", { requireFullContext: false })).not.toBeNull();
    // Callers with readAdditional (requireFullContext = true) MUST miss without deleting the overview entry
    expect(cache.match("slot-1", "wm-1", { requireFullContext: true })).toBeNull();
    expect(cache.match("slot-1", "wm-1", { requireFullContext: false })).not.toBeNull();

    // Upgrading with a full rebuild makes contextHydrated = true
    cache.set(
      "slot-1",
      "wm-1",
      { ok: true },
      { projectById: new Map([["p-1", "Project 1"]]) },
      { contextHydrated: true }
    );
    const fullHit = cache.match("slot-1", "wm-1", { requireFullContext: true });
    expect(fullHit).not.toBeNull();
    expect(fullHit?.context.projectById.get("p-1")).toBe("Project 1");
  });

  it("advances expired nextBoundaryAt after a live fallback read so subsequent reads return to O(1) fast path", async () => {
    const sample = makeContractAndPaymentFacts(600_000n, 200_000n);
    const harness = makeFastWatermarkHarness({
      ...sample,
      crossedBoundary: true
    });

    // Read #1 sees crossedBoundary=true, falls back to legacy watermark, and advances expired boundary
    await harness.service.getProjectView("user-1", { projectId: "p-3a" });
    expect(harness.state.counters.legacyWatermarkQueries).toBe(1);
    expect(harness.state.counters.boundaryAdvances).toBe(1);
    expect(harness.state.crossedBoundary).toBe(false);

    // Read #2 immediately returns to O(1) fast watermark path without needing any new ledger write
    await harness.service.getProjectView("user-1", { projectId: "p-3a" });
    expect(harness.state.counters.legacyWatermarkQueries).toBe(1);
    expect(harness.service.getSnapshotCacheStats().fastWatermarkReads).toBeGreaterThanOrEqual(1);
  });

  it("advanceExpiredProjectBoundaries executes UTC-safe conditional UPDATE and ignores empty lists", async () => {
    const executeRaw = jest.fn().mockResolvedValue(1);
    const mockPrisma = {
      projectLedgerWatermark: { findUnique: jest.fn() },
      $executeRaw: executeRaw
    };
    expect(await advanceExpiredProjectBoundaries(mockPrisma, [])).toBe(false);
    expect(executeRaw).not.toHaveBeenCalled();

    expect(await advanceExpiredProjectBoundaries(mockPrisma, ["p-2", "p-1", "p-1"])).toBe(true);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const sqlQuery = executeRaw.mock.calls[0][0] as Prisma.Sql;
    const sqlText = sqlQuery.strings.join(" ");
    expect(sqlText).toContain("AT TIME ZONE 'UTC'");
    expect(sqlText).toContain('"RegisteredOperationalPayment"');
    expect(sqlText).toContain('"ProjectAffiliateAssignment"');
    expect(sqlText).toContain('"OperatingFact"');
  });
});
