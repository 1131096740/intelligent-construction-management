import { Prisma } from "@prisma/client";
import { allowedFundFlowProjectIds, FundFlowService } from "./fund-flow.service";

type MockFact = {
  id: string;
  projectId: string;
  sourceType: string;
  sourceBusinessId?: string;
  paymentExecutionId?: string | null;
  sourceSnapshot?: unknown;
  sourceBusinessCode: string;
  factKind: string;
  occurredAt: Date;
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
  paymentExecutions: Array<{ id: string; paymentRequestId: string }> = []
) {
  const projects = new Map([
    ["p1", { id: "p1", code: "XM-01", name: "测试项目一" }],
    ["p2", { id: "p2", code: "XM-02", name: "测试项目二" }]
  ]);
  const paymentExecutionById = new Map(
    paymentExecutions.map((execution) => [execution.id, execution.paymentRequestId])
  );

  const txReadOnlyCalls: string[] = [];
  const txIsolationLevels: unknown[] = [];
  const executedSqls: string[] = [];

  function evaluateFiltered(query: Prisma.Sql) {
    const sqlText = query.strings.join(" ");
    executedSqls.push(sqlText);
    const values = query.values;
    // Filter rows using the same predicates passed to buildSqlPushdownBaseCtes
    const dateFromIdx = query.strings.findIndex((s) => s.includes('f."occurredAt" >='));
    const dateToIdx = query.strings.findIndex((s) => s.includes('f."occurredAt" <'));
    const companyIdx = query.strings.findIndex((s) => s.includes('i."subjectId" ='));
    const typeIdx = query.strings.findIndex((s) => s.includes('WHERE "flowType" ='));
    const dateFrom = dateFromIdx >= 0 ? (values[dateFromIdx] as Date) : null;
    const dateTo = dateToIdx >= 0 ? (values[dateToIdx] as Date) : null;
    const companyId = companyIdx >= 0 ? (values[companyIdx] as string) : null;
    const flowTypeFilter = typeIdx >= 0 ? (values[typeIdx] as string) : null;

    const classified = facts.flatMap((fact) => {
      if (dateFrom && fact.occurredAt < dateFrom) return [];
      if (dateTo && fact.occurredAt >= dateTo) return [];
      return fact.impacts
        .filter((imp) => imp.amountCents !== 0n)
        .filter((imp) => !companyId || (imp.subjectKind === "participating_company" && imp.subjectId === companyId))
        .map((imp) => {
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
          return {
            factId: fact.id,
            impactId: imp.id,
            projectId: fact.projectId,
            projectCode: projects.get(fact.projectId)?.code ?? "",
            projectName: projects.get(fact.projectId)?.name ?? "项目资料待核对",
            occurredAt: fact.occurredAt,
            holderKind: imp.subjectKind,
            holderId: imp.subjectId,
            affiliateNameSnapshot: fact.affiliateNameSnapshot,
            subjectSnapshot: fact.subjectSnapshot,
            direction,
            flowType,
            amountCents: imp.amountCents,
            sourceType: fact.sourceType,
            sourceBusinessId: fact.sourceBusinessId ?? null,
            paymentExecutionId: fact.paymentExecutionId ?? null,
            sourceSnapshot: fact.sourceSnapshot ?? null,
            paymentRequestId:
              fact.sourceType === "payment_execution"
                ? (paymentExecutionById.get(fact.paymentExecutionId ?? fact.sourceBusinessId ?? "") ?? null)
                : null,
            sourceBusinessCode: fact.sourceBusinessCode,
            description: imp.description
          };
        });
    });

    const filtered = flowTypeFilter
      ? classified.filter((row) => row.flowType === flowTypeFilter)
      : classified;

    // Exact SQL window order: occurredAt ASC, factId COLLATE "C" ASC, impactId COLLATE "C" ASC
    const cmpC = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const asc = [...filtered].sort(
      (a, b) =>
        a.occurredAt.getTime() - b.occurredAt.getTime() ||
        cmpC(a.factId, b.factId) ||
        cmpC(a.impactId, b.impactId)
    );
    const running = new Map<string, bigint>();
    const windowed = asc.map((row) => {
      const key = `${row.holderKind}\0${row.holderId}`;
      const next = (running.get(key) ?? 0n) + (row.direction === "in" ? row.amountCents : -row.amountCents);
      running.set(key, next);
      return {
        ...row,
        amountCents: row.amountCents.toString(),
        balanceAfterCents: next.toString()
      };
    });

    // Exact SQL outer display order: occurredAt DESC, factId COLLATE "C" DESC, impactId COLLATE "C" DESC
    const desc = [...windowed].sort(
      (a, b) =>
        b.occurredAt.getTime() - a.occurredAt.getTime() ||
        cmpC(b.factId, a.factId) ||
        cmpC(b.impactId, a.impactId)
    );

    return { sqlText, filtered, desc };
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

  return { sqlService, jsService, txReadOnlyCalls, txIsolationLevels, executedSqls, audit, downloadAnomalyMonitor };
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

    const pageSql = harness.executedSqls.find((sql) => sql.includes("OVER ("))!;
    expect(pageSql).toContain('ORDER BY "occurredAt" ASC, "factId" COLLATE "C" ASC, "impactId" COLLATE "C" ASC');
    expect(pageSql).toContain('ORDER BY w."occurredAt" DESC, w."factId" COLLATE "C" DESC, w."impactId" COLLATE "C" DESC');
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
    expect(pageSql).toContain('pe."paymentRequestId" AS "paymentRequestId"');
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
});
