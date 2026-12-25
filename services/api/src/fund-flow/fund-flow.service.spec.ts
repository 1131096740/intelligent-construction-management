import { Prisma } from "@prisma/client";
import { allowedFundFlowProjectIds, FundFlowService } from "./fund-flow.service";

type MockFact = {
  id: string;
  projectId: string;
  sourceType: string;
  sourceBusinessId?: string;
  paymentExecutionId?: string | null;
  fundExecutionCaseId?: string | null;
  sourceSnapshot?: unknown;
  sourceBusinessCode: string;
  factKind: string;
  occurredAt: Date;
  createdAt?: Date;
  recordedByUserId?: string | null;
  confirmedByUserId?: string | null;
  affiliateNameSnapshot: string;
  subjectSnapshot: unknown;
  impacts: Array<{
    id: string;
    impactKind: string;
    amountCents: bigint;
    direction: "increase" | "decrease";
    subjectKind: string;
    subjectId: string;
    description: string | null;
  }>;
};

function makeSqlAndJsParityHarness(
  facts: MockFact[],
  paymentExecutions: Array<{ id: string; paymentRequestId: string }> = [],
  extras: {
    users?: Array<{ id: string; name: string }>;
    expenseExecutions?: Array<{ id: string; expenseClaimId: string }>;
    spotExecutions?: Array<{ id: string; paymentId: string }>;
    tempAdvanceExecutions?: Array<{ id: string; temporaryAdvanceId: string }>;
    fundExecutionCases?: Array<{ id: string; caseKey: string }>;
    paymentCorrections?: Array<{
      id: string;
      paymentExecutionId: string;
      status: string;
      originalPaidAt: Date;
      correctedPaidAt: Date;
      correctedAmountCents: bigint;
      confirmedAt: Date | null;
      createdAt: Date;
    }>;
  } = {}
) {
  const projects = new Map([
    ["p1", { id: "p1", code: "XM-01", name: "测试项目一" }],
    ["p2", { id: "p2", code: "XM-02", name: "测试项目二" }]
  ]);
  const paymentExecutionById = new Map(
    paymentExecutions.map((execution) => [execution.id, execution.paymentRequestId])
  );
  const userById = new Map((extras.users ?? []).map((u) => [u.id, u.name]));
  const expenseExecById = new Map((extras.expenseExecutions ?? []).map((e) => [e.id, e.expenseClaimId]));
  const spotExecById = new Map((extras.spotExecutions ?? []).map((s) => [s.id, s.paymentId]));
  const tempAdvanceExecById = new Map((extras.tempAdvanceExecutions ?? []).map((t) => [t.id, t.temporaryAdvanceId]));
  const fundCaseById = new Map((extras.fundExecutionCases ?? []).map((c) => [c.id, c.caseKey]));

  const txReadOnlyCalls: string[] = [];
  const txIsolationLevels: unknown[] = [];
  const executedSqls: string[] = [];
  const executedSqlValues: unknown[] = [];

  function evaluateFiltered(query: Prisma.Sql) {
    const sqlText = query.strings.join(" ");
    executedSqls.push(sqlText);
    executedSqlValues.push(...query.values);
    const values = query.values;
    // Filter rows using the same predicates passed to buildSqlPushdownBaseCtes
    const dateFromIdx = query.strings.findIndex((s) => s.includes('AND "occurredAt" >='));
    const dateToIdx = query.strings.findIndex((s) => s.includes('AND "occurredAt" <'));
    const companyIdx = query.strings.findIndex((s) => s.includes('i."subjectId" ='));
    const typeIdx = query.strings.findIndex((s) => s.includes('AND "flowType" ='));
    const keywordIdx = query.strings.findIndex((s) => s.includes('COALESCE(p."name", \'\') ILIKE'));
    const dateFrom = dateFromIdx >= 0 ? (values[dateFromIdx] as Date) : null;
    const dateTo = dateToIdx >= 0 ? (values[dateToIdx] as Date) : null;
    const companyId = companyIdx >= 0 ? (values[companyIdx] as string) : null;
    const flowTypeFilter = typeIdx >= 0 ? (values[typeIdx] as string) : null;
    const keywordPattern = keywordIdx >= 0 ? String(values[keywordIdx] ?? "") : null;
    const keywordLower = keywordPattern
      ? keywordPattern.replace(/^%|%$/g, "").replace(/\\([%_\\])/g, "$1").toLowerCase()
      : null;

    const latestCorrectionByExecId = new Map<
      string,
      NonNullable<typeof extras.paymentCorrections>[number]
    >();
    const confirmedCorrections = [...(extras.paymentCorrections ?? [])]
      .filter((c) => c.status === "confirmed")
      .sort(
        (a, b) =>
          (b.confirmedAt?.getTime() ?? -1) - (a.confirmedAt?.getTime() ?? -1) ||
          b.createdAt.getTime() - a.createdAt.getTime() ||
          (b.id < a.id ? -1 : b.id > a.id ? 1 : 0)
      );
    for (const c of confirmedCorrections) {
      if (!latestCorrectionByExecId.has(c.paymentExecutionId)) {
        latestCorrectionByExecId.set(c.paymentExecutionId, c);
      }
    }

    const classified = facts.flatMap((fact) => {
      const execId =
        fact.sourceType === "payment_execution"
          ? fact.paymentExecutionId ?? fact.sourceBusinessId ?? null
          : null;
      const correction = execId ? latestCorrectionByExecId.get(execId) : undefined;
      const effectiveOccurredAt =
        correction &&
        correction.correctedPaidAt.getTime() !== correction.originalPaidAt.getTime()
          ? correction.correctedPaidAt
          : fact.occurredAt;
      return fact.impacts
        .filter((imp) => !companyId || (imp.subjectKind === "participating_company" && imp.subjectId === companyId))
        .map((imp) => {
          const isCorrectedOutflow =
            Boolean(correction) &&
            fact.sourceType === "payment_execution" &&
            imp.direction === "decrease" &&
            ["company_project_funds_decrease", "construction_enterprise_funds_decrease", "public_cash_funds_decrease"].includes(imp.impactKind);
          const effectiveAmount = isCorrectedOutflow ? correction!.correctedAmountCents : imp.amountCents;
          const direction = imp.direction === "increase" ? ("in" as const) : ("out" as const);
          let flowType: "receipt" | "payment" | "transfer_in" | "transfer_out" | "refund";
          if (fact.sourceType.includes("refund") || fact.factKind.includes("refund")) {
            flowType = "refund";
          } else if (
            fact.factKind === "fund_movement" ||
            ["company_transfer_event", "fund_movement", "project_upstream_fund_fact"].includes(fact.sourceType)
          ) {
            flowType = direction === "in" ? "transfer_in" : "transfer_out";
          } else {
            flowType = direction === "in" ? "receipt" : "payment";
          }
          const actorId = fact.recordedByUserId ?? fact.confirmedByUserId ?? null;
          return {
            factId: fact.id,
            impactId: imp.id,
            projectId: fact.projectId,
            projectCode: projects.get(fact.projectId)?.code ?? "",
            projectName: projects.get(fact.projectId)?.name ?? "项目资料待核对",
            occurredAt: effectiveOccurredAt,
            createdAt: fact.createdAt ?? effectiveOccurredAt,
            holderKind: imp.subjectKind,
            holderId: imp.subjectId,
            affiliateNameSnapshot: fact.affiliateNameSnapshot,
            subjectSnapshot: fact.subjectSnapshot,
            direction,
            flowType,
            amountCents: effectiveAmount,
            sourceType: fact.sourceType,
            sourceBusinessId: fact.sourceBusinessId ?? null,
            paymentExecutionId: fact.paymentExecutionId ?? null,
            sourceSnapshot: fact.sourceSnapshot ?? null,
            paymentRequestId:
              fact.sourceType === "payment_execution"
                ? (paymentExecutionById.get(fact.paymentExecutionId ?? fact.sourceBusinessId ?? "") ?? null)
                : null,
            expenseClaimId:
              fact.sourceType === "expense_claim_payment_execution"
                ? (expenseExecById.get(fact.sourceBusinessId ?? "") ?? null)
                : null,
            spotPaymentId:
              fact.sourceType === "spot_procurement_payment_execution"
                ? (spotExecById.get(fact.sourceBusinessId ?? "") ?? null)
                : null,
            temporaryAdvanceId:
              fact.sourceType === "temporary_contract_advance_execution"
                ? (tempAdvanceExecById.get(fact.sourceBusinessId ?? "") ?? null)
                : null,
            fundExecutionCaseKey:
              ["fund_execution", "fund_execution_case"].includes(fact.sourceType)
                ? (fundCaseById.get(fact.fundExecutionCaseId ?? fact.sourceBusinessId ?? "") ?? null)
                : null,
            handlerName: actorId ? (userById.get(actorId) ?? null) : null,
            sourceBusinessCode: fact.sourceBusinessCode,
            description: imp.description
          };
        })
        .filter((row) => row.amountCents !== 0n);
    });

    // Exact SQL window order over FULL timeline BEFORE dateFrom/dateTo/flowType filtering
    const cmpC = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const asc = [...classified].sort(
      (a, b) =>
        a.occurredAt.getTime() - b.occurredAt.getTime() ||
        cmpC(a.factId, b.factId) ||
        cmpC(a.impactId, b.impactId)
    );
    const running = new Map<string, bigint>();
    const windowedFull = asc.map((row) => {
      const key = `${row.holderKind}\0${row.holderId}`;
      const next = (running.get(key) ?? 0n) + (row.direction === "in" ? row.amountCents : -row.amountCents);
      running.set(key, next);
      return {
        ...row,
        amountCentsNum: row.amountCents,
        amountCents: row.amountCents.toString(),
        balanceAfterCents: next.toString()
      };
    });

    const windowed = windowedFull.filter((row) => {
      if (dateFrom && row.occurredAt < dateFrom) return false;
      if (dateTo && row.occurredAt >= dateTo) return false;
      if (flowTypeFilter && row.flowType !== flowTypeFilter) return false;
      return true;
    });

    const matched = keywordLower
      ? windowed.filter((row) => {
          const snap = (row.subjectSnapshot && typeof row.subjectSnapshot === "object" ? row.subjectSnapshot : {}) as Record<string, { name?: string }>;
          const srcSnap = (row.sourceSnapshot && typeof row.sourceSnapshot === "object" ? row.sourceSnapshot : {}) as Record<string, string>;
          return [
            row.projectName,
            row.projectCode,
            row.description ?? "",
            row.sourceBusinessCode,
            row.handlerName ?? "",
            row.affiliateNameSnapshot,
            snap.payee?.name ?? "",
            snap.creditor?.name ?? "",
            snap.actualPayer?.name ?? "",
            snap.debtor?.name ?? "",
            snap.counterparty?.name ?? "",
            snap.payer?.name ?? "",
            snap.supplier?.name ?? "",
            srcSnap.counterpartyName ?? "",
            srcSnap.payeeName ?? "",
            srcSnap.payerName ?? "",
            srcSnap.supplierName ?? "",
            srcSnap.applicantName ?? ""
          ].some((textVal) => String(textVal).toLowerCase().includes(keywordLower));
        })
      : windowed;

    const ordered = [...matched];
    if (sqlText.includes('ORDER BY m."occurredAt" ASC')) {
      ordered.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || cmpC(a.factId, b.factId) || cmpC(a.impactId, b.impactId));
    } else if (sqlText.includes('ORDER BY m."createdAt" DESC')) {
      ordered.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || cmpC(b.factId, a.factId) || cmpC(b.impactId, a.impactId));
    } else if (sqlText.includes('ORDER BY m."createdAt" ASC')) {
      ordered.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || cmpC(a.factId, b.factId) || cmpC(a.impactId, b.impactId));
    } else if (sqlText.includes('ORDER BY m."amountCentsNum" DESC')) {
      ordered.sort((a, b) => (b.amountCentsNum < a.amountCentsNum ? -1 : b.amountCentsNum > a.amountCentsNum ? 1 : 0) || b.occurredAt.getTime() - a.occurredAt.getTime() || cmpC(b.factId, a.factId) || cmpC(b.impactId, a.impactId));
    } else if (sqlText.includes('ORDER BY m."amountCentsNum" ASC')) {
      ordered.sort((a, b) => (a.amountCentsNum < b.amountCentsNum ? -1 : a.amountCentsNum > b.amountCentsNum ? 1 : 0) || b.occurredAt.getTime() - a.occurredAt.getTime() || cmpC(b.factId, a.factId) || cmpC(b.impactId, a.impactId));
    } else {
      ordered.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || cmpC(b.factId, a.factId) || cmpC(b.impactId, a.impactId));
    }

    return { sqlText, filtered: matched.map((r) => ({ ...r, amountCents: r.amountCentsNum })), desc: ordered };
  }

  const txQueryRaw = jest.fn(async (query: Prisma.Sql) => {
    const { sqlText, filtered, desc } = evaluateFiltered(query);
    if (sqlText.includes('AS "inflowCents"')) {
      const inflow = filtered
        .filter((r) => r.direction === "in" && r.flowType !== "refund")
        .reduce((s, r) => s + r.amountCents, 0n);
      const outflow = filtered
        .filter((r) => r.direction === "out" && r.flowType !== "refund")
        .reduce((s, r) => s + r.amountCents, 0n);
      const refund = filtered
        .filter((r) => r.flowType === "refund")
        .reduce((s, r) => s + r.amountCents, 0n);
      return [
        {
          inflowCents: inflow.toString(),
          outflowCents: outflow.toString(),
          refundCents: refund.toString(),
          rowCount: filtered.length
        }
      ];
    }
    if (sqlText.includes('SELECT COUNT(*)::int AS "rowCount"')) {
      return [{ rowCount: filtered.length }];
    }
    // Extract LIMIT / OFFSET from trailing values
    if (sqlText.includes("OFFSET")) {
      const limit = Number(query.values[query.values.length - 2]);
      const offset = Number(query.values[query.values.length - 1]);
      return desc.slice(offset, offset + limit);
    }
    const limit = Number(query.values[query.values.length - 1]);
    return desc.slice(0, limit);
  });

  const sqlPrisma = {
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>, opts?: { isolationLevel?: unknown }) => {
      txIsolationLevels.push(opts?.isolationLevel ?? null);
      return work({
        $executeRawUnsafe: jest.fn(async (sql: string) => {
          txReadOnlyCalls.push(sql);
          return 0;
        }),
        $queryRaw: txQueryRaw
      });
    }),
    $queryRaw: txQueryRaw,
    operatingFact: { aggregate: jest.fn() }
  };

  const jsPrisma = {
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work({})),
    operatingFact: {
      findMany: jest.fn(async (args: { where?: { occurredAt?: { gte?: Date; lt?: Date } } }) => {
        const gte = args.where?.occurredAt?.gte;
        const lt = args.where?.occurredAt?.lt;
        return facts.filter(
          (f) => (!gte || f.occurredAt >= gte) && (!lt || f.occurredAt < lt)
        );
      })
    },
    project: {
      findMany: jest.fn(async () => [...projects.values()])
    },
    paymentExecution: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return paymentExecutions.filter((execution) => ids.has(execution.id));
      })
    },
    paymentExecutionCorrection: {
      findMany: jest.fn(async (args: { where?: { paymentExecutionId?: { in?: string[] }; status?: string } }) => {
        const ids = new Set(args.where?.paymentExecutionId?.in ?? []);
        const status = args.where?.status;
        return [...(extras.paymentCorrections ?? [])]
          .filter((c) => ids.has(c.paymentExecutionId) && (!status || c.status === status))
          .sort(
            (a, b) =>
              (b.confirmedAt?.getTime() ?? -1) - (a.confirmedAt?.getTime() ?? -1) ||
              b.createdAt.getTime() - a.createdAt.getTime() ||
              (b.id < a.id ? -1 : b.id > a.id ? 1 : 0)
          );
      })
    },
    expenseClaimPaymentExecution: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.expenseExecutions ?? []).filter((e) => ids.has(e.id));
      })
    },
    spotProcurementPaymentExecution: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.spotExecutions ?? []).filter((s) => ids.has(s.id));
      })
    },
    temporaryContractAdvanceExecution: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.tempAdvanceExecutions ?? []).filter((t) => ids.has(t.id));
      })
    },
    fundExecutionCase: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.fundExecutionCases ?? []).filter((c) => ids.has(c.id));
      })
    },
    user: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.users ?? []).filter((u) => ids.has(u.id));
      })
    }
  };

  const visibility = {
    visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p1", "p2"]),
    effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
      new Map([
        ["p1", ["finance_director"]],
        ["p2", ["finance_director"]]
      ])
    )
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const downloadAnomalyMonitor = {
    recordDownloadAndInspect: jest.fn().mockResolvedValue({
      alerted: false,
      suppressedByCooldown: false,
      windowFileCount: 1,
      windowTotalBytes: 4096,
      channelsNotified: []
    })
  };

  const sqlService = new FundFlowService(
    sqlPrisma as never,
    visibility as never,
    audit as never,
    downloadAnomalyMonitor as never
  );
  const jsService = new FundFlowService(
    jsPrisma as never,
    visibility as never,
    audit as never,
    downloadAnomalyMonitor as never
  );

  return { sqlService, jsService, txReadOnlyCalls, txIsolationLevels, executedSqls, executedSqlValues, jsPrisma, audit, downloadAnomalyMonitor };
}

describe("FND-23 资金流水可见范围", () => {
  it("财务看全部可见项目，项目经理只保留自己项目", () => {
    const visible = ["p1", "p2", "p3"];
    const roles = new Map<string, string[]>([
      ["p1", ["finance_director"]],
      ["p2", ["project_manager"]],
      ["p3", ["engineering_foreman"]]
    ]);
    expect(allowedFundFlowProjectIds(visible, roles)).toEqual(["p1", "p2"]);
  });

  it("没有任何查账岗位时不可见", () => {
    const visible = ["p1"];
    const roles = new Map<string, string[]>([["p1", ["employee"]]]);
    expect(allowedFundFlowProjectIds(visible, roles)).toEqual([]);
  });
});

describe("Wave 3A (#663): FundFlowService SQL window pushdown tie-break, parity & RepeatableRead snapshot consistency", () => {
  const sameTs = new Date("2026-12-08T04:00:00.000Z");
  const sampleFacts: MockFact[] = [
    // Equal occurredAt with 'f1' vs 'f10' — previously inverted when sorting by (factId || ':' || impactId)!
    {
      id: "f1",
      projectId: "p1",
      sourceType: "project_receipt",
      sourceBusinessCode: "SK-01",
      factKind: "receipt",
      occurredAt: sameTs,
      affiliateNameSnapshot: "施工企业",
      subjectSnapshot: { participatingCompany: { id: "co1", name: "总公司" } },
      impacts: [
        {
          id: "i1",
          impactKind: "company_project_funds_increase",
          amountCents: 100_000n,
          direction: "increase",
          subjectKind: "participating_company",
          subjectId: "co1",
          description: "首笔收款"
        }
      ]
    },
    {
      id: "f10",
      projectId: "p1",
      sourceType: "payment_execution",
      sourceBusinessId: "exec-10",
      sourceBusinessCode: "FK-10",
      factKind: "downstream_payment",
      occurredAt: sameTs,
      affiliateNameSnapshot: "施工企业",
      subjectSnapshot: { participatingCompany: { id: "co1", name: "总公司" } },
      impacts: [
        {
          id: "i1",
          impactKind: "company_project_funds_decrease",
          amountCents: 150_000n,
          direction: "decrease",
          subjectKind: "participating_company",
          subjectId: "co1",
          description: "超额付款产生负余额"
        }
      ]
    },
    {
      id: "f2",
      projectId: "p1",
      sourceType: "payment_execution_refund",
      sourceBusinessCode: "TK-02",
      factKind: "refund",
      occurredAt: new Date("2026-12-09T06:00:00.000Z"),
      affiliateNameSnapshot: "施工企业",
      subjectSnapshot: { participatingCompany: { id: "co1", name: "总公司" } },
      impacts: [
        {
          id: "i1",
          impactKind: "company_project_funds_increase",
          amountCents: 20_000n,
          direction: "increase",
          subjectKind: "participating_company",
          subjectId: "co1",
          description: "供应商退款"
        }
      ]
    },
    {
      id: "f3",
      projectId: "p2",
      sourceType: "company_transfer_event",
      sourceBusinessCode: "HZ-03",
      factKind: "fund_movement",
      occurredAt: new Date("2026-12-10T02:00:00.000Z"),
      affiliateNameSnapshot: "施工企业",
      subjectSnapshot: { participatingCompany: { id: "co2", name: "分公司" } },
      impacts: [
        {
          id: "i2",
          impactKind: "company_project_funds_increase",
          amountCents: 80_000n,
          direction: "increase",
          subjectKind: "participating_company",
          subjectId: "co2",
          description: "互转调入"
        }
      ]
    }
  ];

  it("matches JS readFromResolved 100% identically across tie-breakers ('f1' vs 'f10'), negative balances, refunds, dateFrom/dateTo, type, companyEntityId, and empty sets", async () => {
    const scenarios: Array<Record<string, unknown>> = [
      {},
      { dateFrom: "2026-12-08", dateTo: "2026-12-08" },
      { dateFrom: "2026-12-09", dateTo: "2026-12-10" },
      { type: "payment" },
      { type: "refund" },
      { type: "transfer_in" },
      { companyEntityId: "co1" },
      { companyEntityId: "co-none" }
    ];

    for (const rawQuery of scenarios) {
      const harness = makeSqlAndJsParityHarness(sampleFacts);
      const sqlPage = await harness.sqlService.list(null, "u-1", rawQuery);
      const jsPage = await harness.jsService.list(null, "u-1", rawQuery);

      expect(sqlPage).toEqual(jsPage);
    }

    // Explicitly assert 'f10' (later in ASC tuple order) appears BEFORE 'f1' in DESC display,
    // with f10 showing running balance -50_000 (100_000 - 150_000) and f1 showing 100_000!
    const tieHarness = makeSqlAndJsParityHarness(sampleFacts);
    const tiePage = await tieHarness.sqlService.list(null, "u-1", {
      dateFrom: "2026-12-08",
      dateTo: "2026-12-08"
    });
    expect(tiePage.rows.map((r) => [r.factId, r.balanceAfterCents])).toEqual([
      ["f10", "-50000"],
      ["f1", "100000"]
    ]);
  });

  it("executes listViaSqlPushdown inside one RepeatableRead READ ONLY transaction with identical COLLATE \"C\" tuple ordering", async () => {
    const harness = makeSqlAndJsParityHarness(sampleFacts);
    await harness.sqlService.list(null, "u-1", { page: "1", pageSize: "20" });

    expect(harness.txIsolationLevels).toContain(Prisma.TransactionIsolationLevel.RepeatableRead);
    expect(harness.txReadOnlyCalls).toContain("SET TRANSACTION READ ONLY");

    const pageSql = harness.executedSqls.find((sql) => sql.includes("OVER (") && sql.includes("LIMIT"))!;
    expect(pageSql).toContain('ORDER BY "occurredAt" ASC, "factId" COLLATE "C" ASC, "impactId" COLLATE "C" ASC');
    expect(pageSql).toContain('ORDER BY m."occurredAt" DESC, m."factId" COLLATE "C" DESC, m."impactId" COLLATE "C" DESC');
    expect(pageSql).not.toContain("(w.\"factId\" || ':' || w.\"impactId\")");
  });

  it("closes the RepeatableRead snapshot transaction cleanly if audit.record fails during exportStream", async () => {
    const harness = makeSqlAndJsParityHarness(sampleFacts);
    harness.audit.record.mockRejectedValueOnce(new Error("audit down"));

    await expect(
      harness.sqlService.exportStream(null, "u-1", {})
    ).rejects.toThrow("audit down");
    // Transaction was opened in RepeatableRead READ ONLY and exited cleanly without hanging!
    expect(harness.txIsolationLevels).toContain(Prisma.TransactionIsolationLevel.RepeatableRead);
    expect(harness.txReadOnlyCalls).toContain("SET TRANSACTION READ ONLY");
  });

  it("notifies DownloadAnomalyMonitorService with source=ledger_export on both export and exportStream", async () => {
    const harness = makeSqlAndJsParityHarness(sampleFacts);
    const buffered = await harness.jsService.export(null, "u-1", {});
    expect(harness.downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "u-1",
      fileCount: 1,
      totalBytes: buffered.buffer.length,
      source: "ledger_export",
      targetLabel: `资金流水（${sampleFacts.length} 行）`
    });

    harness.downloadAnomalyMonitor.recordDownloadAndInspect.mockClear();
    const streamed = await harness.jsService.exportStream(null, "u-1", {});
    expect(harness.downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "u-1",
      fileCount: 1,
      totalBytes: 4096,
      source: "ledger_export",
      targetLabel: `资金流水（${sampleFacts.length} 行）`
    });
    streamed.file.getStream().destroy();
    await streamed.done.catch(() => undefined);
  });

  it("resolves real PaymentRequest.id and targetPath for payment_execution rows in both SQL and JS paths", async () => {
    const paymentExecutions = [{ id: "exec-10", paymentRequestId: "pay-req-real-10" }];
    const harness = makeSqlAndJsParityHarness(sampleFacts, paymentExecutions);

    const sqlPage = await harness.sqlService.list(null, "u-1", {});
    const jsPage = await harness.jsService.list(null, "u-1", {});

    expect(sqlPage).toEqual(jsPage);
    const paymentRow = sqlPage.rows.find((row) => row.factId === "f10");
    expect(paymentRow).toMatchObject({
      factId: "f10",
      sourceType: "payment_execution",
      paymentRequestId: "pay-req-real-10",
      targetPath: "/付款管理/pay-req-real-10"
    });
    expect(paymentRow?.targetPath).not.toContain("f10");

    const otherRow = sqlPage.rows.find((row) => row.factId === "f3");
    expect(otherRow).toMatchObject({
      factId: "f3",
      sourceType: "company_transfer_event",
      paymentRequestId: null,
      targetPath: null
    });

    const pageSql = harness.executedSqls.find((sql) => sql.includes('LEFT JOIN "PaymentExecution"'));
    expect(pageSql).toContain('COALESCE(pe."paymentRequestId", per."paymentRequestId") AS "paymentRequestId"');
  });

  it("resolves targetPath for expense, spot, temp advance, fund execution, company transfer, principal return, and owner/affiliate facts, plus keyword search and sort parity", async () => {
    const richFacts: MockFact[] = [
      {
        id: "fe-1",
        projectId: "p1",
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "exp-exec-1",
        sourceBusinessCode: "BX-001",
        factKind: "expense",
        occurredAt: new Date("2026-12-10T01:00:00.000Z"),
        createdAt: new Date("2026-12-10T05:00:00.000Z"),
        recordedByUserId: "u-fin",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "总公司" },
          payee: { id: "u-emp", name: "报销员工张三" }
        },
        impacts: [
          {
            id: "i1",
            impactKind: "company_project_funds_decrease",
            amountCents: 30_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "差旅报销实付"
          }
        ]
      },
      {
        id: "fe-2",
        projectId: "p1",
        sourceType: "spot_procurement_payment_execution",
        sourceBusinessId: "spot-exec-1",
        sourceBusinessCode: "LS-001",
        factKind: "procurement",
        occurredAt: new Date("2026-12-11T01:00:00.000Z"),
        createdAt: new Date("2026-12-11T02:00:00.000Z"),
        recordedByUserId: "u-mat",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "总公司" },
          payee: { id: "sup-1", name: "成都砂石厂" }
        },
        impacts: [
          {
            id: "i2",
            impactKind: "company_project_funds_decrease",
            amountCents: 90_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "零采砂石款"
          }
        ]
      },
      {
        id: "fe-3",
        projectId: "p1",
        sourceType: "temporary_contract_advance_execution",
        sourceBusinessId: "tca-exec-1",
        sourceBusinessCode: "ZFK-001",
        factKind: "advance",
        occurredAt: new Date("2026-12-12T01:00:00.000Z"),
        createdAt: new Date("2026-12-12T01:00:00.000Z"),
        recordedByUserId: "u-fin",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "总公司" },
          payee: { id: "sup-2", name: "急采设备商" }
        },
        impacts: [
          {
            id: "i3",
            impactKind: "company_project_funds_decrease",
            amountCents: 50_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "待补合同暂付"
          }
        ]
      },
      {
        id: "fe-4",
        projectId: "p2",
        sourceType: "fund_execution",
        fundExecutionCaseId: "fec-row-1",
        sourceBusinessId: "fec-row-1",
        sourceBusinessCode: "ZX-001",
        factKind: "fund_execution",
        occurredAt: new Date("2026-12-13T01:00:00.000Z"),
        createdAt: new Date("2026-12-13T01:00:00.000Z"),
        recordedByUserId: "u-fin",
        affiliateNameSnapshot: "施工企业B",
        subjectSnapshot: { actualPayer: { id: "co2", name: "分公司" } },
        impacts: [
          {
            id: "i4",
            impactKind: "company_project_funds_increase",
            amountCents: 120_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co2",
            description: "银行流水认领"
          }
        ]
      },
      {
        id: "fe-5",
        projectId: "p1",
        sourceType: "owner_settlement",
        sourceBusinessId: "os-1",
        sourceBusinessCode: "YZ-001",
        factKind: "receipt",
        occurredAt: new Date("2026-12-14T01:00:00.000Z"),
        createdAt: new Date("2026-12-14T01:00:00.000Z"),
        recordedByUserId: "u-fin",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: { debtor: { id: "owner-1", name: "发包业主公司" } },
        impacts: [
          {
            id: "i5",
            impactKind: "company_project_funds_increase",
            amountCents: 200_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "业主计量收款"
          }
        ]
      }
    ];
    const harness = makeSqlAndJsParityHarness(richFacts, [], {
      users: [
        { id: "u-fin", name: "财务出纳甲" },
        { id: "u-mat", name: "物资主管乙" }
      ],
      expenseExecutions: [{ id: "exp-exec-1", expenseClaimId: "claim-real-1" }],
      spotExecutions: [{ id: "spot-exec-1", paymentId: "spot-pay-real-1" }],
      tempAdvanceExecutions: [{ id: "tca-exec-1", temporaryAdvanceId: "tca-real-1" }],
      fundExecutionCases: [{ id: "fec-row-1", caseKey: "case-key-1" }]
    });

    const sqlAll = await harness.sqlService.list(null, "u-1", {});
    const jsAll = await harness.jsService.list(null, "u-1", {});
    expect(sqlAll).toEqual(jsAll);
    expect(Object.fromEntries(sqlAll.rows.map((r) => [r.factId, r.targetPath]))).toEqual({
      "fe-1": "/费用与报销/claim-real-1",
      "fe-2": "/零星材料付款/spot-pay-real-1",
      "fe-3": "/待补合同暂付款/tca-real-1",
      "fe-4": "/资金执行案件?recordId=case-key-1",
      "fe-5": "/项目经营?projectId=p1&tab=upstream"
    });
    expect(sqlAll.rows.find((r) => r.factId === "fe-1")).toMatchObject({
      handlerName: "财务出纳甲",
      counterpartyName: "报销员工张三",
      createdAt: "2026-12-10T05:00:00.000Z"
    });

    // Keyword search parity (by counterparty & handler)
    for (const kw of ["砂石厂", "物资主管乙", "ZFK-001"]) {
      const sqlKw = await harness.sqlService.list(null, "u-1", { keyword: kw });
      const jsKw = await harness.jsService.list(null, "u-1", { keyword: kw });
      expect(sqlKw).toEqual(jsKw);
      expect(sqlKw.rows.length).toBe(1);
    }

    // Sort parity
    for (const sort of ["amount:desc", "amount:asc", "createdAt:asc", "occurredAt:asc"]) {
      const sqlSorted = await harness.sqlService.list(null, "u-1", { sort });
      const jsSorted = await harness.jsService.list(null, "u-1", { sort });
      expect(sqlSorted).toEqual(jsSorted);
    }
    const byAmountDesc = await harness.jsService.list(null, "u-1", { sort: "amount:desc" });
    expect(byAmountDesc.rows.map((r) => r.factId)).toEqual(["fe-5", "fe-4", "fe-2", "fe-3", "fe-1"]);
  });

  it("returns null paymentRequestId and targetPath when payment_execution has no matching PaymentExecution record", async () => {
    const harness = makeSqlAndJsParityHarness(sampleFacts, []);
    const sqlPage = await harness.sqlService.list(null, "u-1", { type: "payment" });
    const jsPage = await harness.jsService.list(null, "u-1", { type: "payment" });
    expect(sqlPage).toEqual(jsPage);
    expect(sqlPage.rows[0]).toMatchObject({
      factId: "f10",
      paymentRequestId: null,
      targetPath: null
    });
  });

  it("includes public_cash_funds_increase in both SQL pushdown and JS read cash impact kinds", async () => {
    const reversalFact: MockFact = {
      id: "f-pub-rev",
      projectId: "p1",
      sourceType: "expense_claim_payment_execution",
      sourceBusinessCode: "BX-REV-001",
      factKind: "payment_execution",
      occurredAt: new Date("2026-12-15T02:00:00.000Z"),
      affiliateNameSnapshot: "建工",
      subjectSnapshot: {},
      impacts: [
        {
          id: "imp-pub-rev",
          impactKind: "public_cash_funds_increase",
          amountCents: 3000n,
          direction: "increase",
          subjectKind: "public_cash",
          subjectId: "public_cash",
          description: "冲销公共现金实付"
        }
      ]
    };
    const harness = makeSqlAndJsParityHarness([reversalFact]);
    await harness.sqlService.list(null, "u-1", {});
    expect(harness.executedSqlValues).toContain("public_cash_funds_increase");

    const jsResult = await harness.jsService.list(null, "u-1", {});
    expect(harness.jsPrisma.operatingFact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          impacts: {
            some: {
              impactKind: {
                in: expect.arrayContaining(["public_cash_funds_increase", "public_cash_funds_decrease"])
              }
            }
          }
        })
      })
    );
    expect(jsResult.rows).toEqual([
      expect.objectContaining({
        factId: "f-pub-rev",
        holderKind: "public_cash",
        holderName: "公共现金",
        direction: "in",
        directionLabel: "流入",
        amountCents: "3000"
      })
    ]);
  });

  it("preserves true holder running balance across dateFrom/dateTo and type filters instead of restarting from 0", async () => {
    const harness = makeSqlAndJsParityHarness(sampleFacts);

    // Filter starting 2026-12-09: prior balance for co1 on 2026-12-08 is +100000 - 150000 = -50000.
    // Adding f2 (+20000 refund) MUST show balanceAfterCents = -30000, NOT +20000!
    const sqlWindowed = await harness.sqlService.list(null, "u-1", {
      dateFrom: "2026-12-09",
      dateTo: "2026-12-09"
    });
    const jsWindowed = await harness.jsService.list(null, "u-1", {
      dateFrom: "2026-12-09",
      dateTo: "2026-12-09"
    });
    expect(sqlWindowed).toEqual(jsWindowed);
    expect(sqlWindowed.rows).toHaveLength(1);
    expect(sqlWindowed.rows[0]).toMatchObject({
      factId: "f2",
      amountCents: "20000",
      balanceAfterCents: "-30000"
    });

    // Filter by type=refund: f2 MUST keep true holder running balance -30000 (not +20000)!
    const sqlRefundOnly = await harness.sqlService.list(null, "u-1", { type: "refund" });
    const jsRefundOnly = await harness.jsService.list(null, "u-1", { type: "refund" });
    expect(sqlRefundOnly).toEqual(jsRefundOnly);
    expect(sqlRefundOnly.rows[0]).toMatchObject({
      factId: "f2",
      balanceAfterCents: "-30000"
    });

    // Filter by type=payment: f10 MUST keep true holder running balance -50000 (100000 - 150000), not -150000!
    const sqlPayOnly = await harness.sqlService.list(null, "u-1", { type: "payment" });
    const jsPayOnly = await harness.jsService.list(null, "u-1", { type: "payment" });
    expect(sqlPayOnly).toEqual(jsPayOnly);
    expect(sqlPayOnly.rows[0]).toMatchObject({
      factId: "f10",
      balanceAfterCents: "-50000"
    });
  });

  it("applies latest confirmed PaymentExecutionCorrection (amount + paidAt) identically in SQL pushdown and JS read", async () => {
    const harness = makeSqlAndJsParityHarness(sampleFacts, [{ id: "exec-10", paymentRequestId: "req-10" }], {
      paymentCorrections: [
        {
          id: "corr-1",
          paymentExecutionId: "exec-10",
          status: "confirmed",
          originalPaidAt: new Date("2026-12-08T00:00:00.000Z"),
          correctedPaidAt: new Date("2026-12-08T00:00:00.000Z"),
          correctedAmountCents: 120_000n,
          confirmedAt: new Date("2026-12-09T01:00:00.000Z"),
          createdAt: new Date("2026-12-09T00:00:00.000Z")
        },
        {
          id: "corr-2-latest",
          paymentExecutionId: "exec-10",
          status: "confirmed",
          originalPaidAt: new Date("2026-12-08T00:00:00.000Z"),
          correctedPaidAt: new Date("2026-12-10T00:00:00.000Z"),
          correctedAmountCents: 80_000n,
          confirmedAt: new Date("2026-12-11T01:00:00.000Z"),
          createdAt: new Date("2026-12-11T00:00:00.000Z")
        },
        {
          id: "corr-3-pending-ignored",
          paymentExecutionId: "exec-10",
          status: "pending_confirm",
          originalPaidAt: new Date("2026-12-10T00:00:00.000Z"),
          correctedPaidAt: new Date("2026-12-12T00:00:00.000Z"),
          correctedAmountCents: 10_000n,
          confirmedAt: null,
          createdAt: new Date("2026-12-12T00:00:00.000Z")
        }
      ]
    });

    const sqlPage = await harness.sqlService.list(null, "u-1", { companyEntityId: "co1" });
    const jsPage = await harness.jsService.list(null, "u-1", { companyEntityId: "co1" });
    expect(sqlPage).toEqual(jsPage);
    // Timeline for co1 after moving f10 from 12-08 to 12-10 with correctedAmount 80_000:
    // 12-08 f1 (+100_000) -> balance 100_000
    // 12-09 f2 (+20_000)  -> balance 120_000
    // 12-10 f10 (-80_000) -> balance 40_000
    expect(
      sqlPage.rows.map((r) => [r.factId, r.occurredAt, r.amountCents, r.balanceAfterCents])
    ).toEqual([
      ["f10", "2026-12-10T00:00:00.000Z", "80000", "40000"],
      ["f2", "2026-12-09T06:00:00.000Z", "20000", "120000"],
      ["f1", "2026-12-08T04:00:00.000Z", "100000", "100000"]
    ]);
    expect(harness.executedSqls.some((s) => s.includes('"PaymentExecutionCorrection"'))).toBe(true);
  });

  it("formats 发生时间 in Excel export as Beijing time YYYY-MM-DD HH:mm:ss instead of UTC ISO", async () => {
    const ExcelJS = await import("exceljs");
    const harness = makeSqlAndJsParityHarness([
      {
        id: "f-bj",
        projectId: "p1",
        factKind: "payment",
        sourceType: "payment_execution",
        sourceBusinessCode: "FK-BJ-01",
        occurredAt: new Date("2026-12-25T07:30:00.000Z"),
        affiliateNameSnapshot: "外施",
        subjectSnapshot: { actualPayer: { id: "co1", name: "甲公司" } },
        impacts: [
          {
            id: "i-bj",
            impactKind: "cash",
            direction: "decrease",
            subjectKind: "company_entity",
            subjectId: "co1",
            amountCents: 10_000n,
            description: "测试北京时间导出"
          }
        ]
      }
    ]);
    const exported = await harness.jsService.export(null, "u-1", {});
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exported.buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const sheet = wb.getWorksheet("资金流水")!;
    const headerRow = sheet.getRow(1);
    let timeCol = 0;
    headerRow.eachCell((cell, col) => {
      if (cell.text === "发生时间") timeCol = col;
    });
    expect(timeCol).toBeGreaterThan(0);
    expect(sheet.getRow(2).getCell(timeCol).text).toBe("2026-12-25 15:30:00");
  });
});
