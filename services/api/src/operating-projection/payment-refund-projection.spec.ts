import { resolveProjectionRefundAccount, validateProjectionRefundFacts, projectionExecutionAtSnapshot, loadProjectionRefundOwners, selectRefundOriginals, loadRefundPaymentOriginals, resolveProjectionExecutionSnapshot, assertRefundCorrectedDateConsistency, mergeProjectionTimeline, summarizeProjectionRefunds, projectionRefundDetail, loadProjectionRefundSnapshot, companyRefundCashFact, buildProjectionRefundSnapshot, projectionCorrectionDetail, readAuthorisedProjectionCorrections, discoverProjectionCorrectionExecutions } from "./payment-refund-projection";
import { projectionPaymentDateCutoff } from "./projection-work-budget";

it("北京时间凌晨读取按当天业务日期纳入付款，同时仍受确认时刻约束", () => {
  const readAt = new Date("2026-11-27T17:00:00Z"), businessDay = new Date("2026-11-28T00:00:00Z");
  expect(projectionPaymentDateCutoff(readAt)).toEqual(businessDay);
  const execution = { amountCents: 10000n, paidAt: businessDay, createdAt: new Date("2026-11-27T16:30:00Z") };
  const correction = { id: "same-day", originalAmountCents: 10000n, correctedAmountCents: 15000n, originalPaidAt: businessDay, correctedPaidAt: businessDay, confirmedAt: readAt };
  expect(projectionExecutionAtSnapshot(execution, [correction], readAt, readAt)).toMatchObject({ amountCents: 15000n });
  expect(projectionExecutionAtSnapshot(execution, [{ ...correction, confirmedAt: new Date("2026-11-27T17:01:00Z") }], readAt, readAt)).toMatchObject({ amountCents: 10000n });
});

it("受控更正读取按项目及500笔分批，拒绝越界和不可信链摘要", async () => {
  const date = new Date("2026-11-20T00:00:00Z");
  const originals = new Map(Array.from({ length: 501 }, (_, index) => [`execution-${index}`, { projectId: "authorised-project" }]));
  const tx = { $queryRaw: jest.fn().mockResolvedValue([]) };
  await expect(readAuthorisedProjectionCorrections(tx as never, originals, date, 1000)).resolves.toEqual([]);
  expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  for (const [query] of tx.$queryRaw.mock.calls as Array<[{ values: unknown[] }]>) expect(query.values).toContain("authorised-project");
  tx.$queryRaw.mockResolvedValueOnce([{ id: "row", paymentExecutionId: "other", originalAmountCents: 100n, correctedAmountCents: 150n,
    originalPaidAt: date, correctedPaidAt: date, confirmedAt: date, chainDigest: "a".repeat(64) }]);
  await expect(readAuthorisedProjectionCorrections(tx as never, new Map([["execution-1", { projectId: "authorised-project" }]]), date, 10)).rejects.toThrow("受控读取结果无法核对");
  await expect(readAuthorisedProjectionCorrections(tx as never, new Map([["x".repeat(129), { projectId: "authorised-project" }]]), date, 10)).rejects.toThrow("付款标识无法核对");
  const longIds = new Map(Array.from({ length: 260 }, (_, index) => [`${String(index).padStart(4, "0")}${"x".repeat(124)}`, { projectId: "authorised-project" }]));
  const longTx = { $queryRaw: jest.fn().mockResolvedValue([]) };
  await readAuthorisedProjectionCorrections(longTx as never, longIds, date, 1000);
  expect(longTx.$queryRaw).toHaveBeenCalledTimes(2);
});

it("受控更正发现按项目和 C 字节序分页，超过预算或倒序均拒绝", async () => {
  const first = Array.from({ length: 500 }, (_, index) => ({ execution_id: `id-${String(index).padStart(4, "0")}` }));
  const tx = { $queryRaw: jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce([{ execution_id: "id-0500" }]) };
  const readAt = new Date("2026-11-20T00:00:00Z");
  expect(await discoverProjectionCorrectionExecutions(tx as never, ["project"], readAt, 501)).toHaveLength(501);
  expect(tx.$queryRaw.mock.calls[0][0].sql).toContain("?::integer");
  expect(tx.$queryRaw.mock.calls[1][0].values).toContain("id-0499");
  tx.$queryRaw.mockResolvedValueOnce(first).mockResolvedValueOnce([{ execution_id: "id-0500" }]);
  await expect(discoverProjectionCorrectionExecutions(tx as never, ["project"], readAt, 500)).rejects.toThrow("候选数量过多");
  tx.$queryRaw.mockResolvedValueOnce([{ execution_id: "z" }, { execution_id: "a" }]);
  await expect(discoverProjectionCorrectionExecutions(tx as never, ["project"], readAt, 500)).rejects.toThrow("顺序或项目归属");
});

it("窄供应商筛选先过滤每批无关更正，再按相关候选计预算", async () => {
  const all = Array.from({ length: 21_001 }, (_, index) => `id-${String(index).padStart(5, "0")}`);
  const supplier = (id: string) => id === "id-21000" ? "supplier-a" : "supplier-b";
  const tx = { $queryRaw: jest.fn().mockImplementation(async (query: { values: unknown[] }) => {
    const after = query.values[2] as string | null;
    return all.filter((id) => after === null || id > after).slice(0, 500).map((execution_id) => ({ execution_id }));
  }) };
  const selected = await discoverProjectionCorrectionExecutions(tx as never, ["authorised-project"], new Date("2026-11-20T00:00:00Z"), 1,
    async (_projectId, page) => page.filter((id) => supplier(id) === "supplier-a"));
  expect(selected).toEqual(["id-21000"]);
  expect(tx.$queryRaw).toHaveBeenCalledTimes(43);
});

describe("退款实际账户解析", () => {
  const date = new Date("2026-11-20T00:00:00Z");
  const refund = { projectId: "project", accountId: "account-b", receivedAt: date, createdAt: date };
  const company = { id: "account-b", kind: "company", companyEntityId: "company-b", createdAt: date };
  const membership = { projectId: "project", companyEntityId: "company-b", effectiveFrom: date, endedAt: null, createdAt: date };
  it("按账户和事实发生时的项目参与关系解析，不沿用原付款人", () => {
    expect(resolveProjectionRefundAccount(refund, company, [membership], date)).toEqual({ kind: "company", companyEntityId: "company-b", participates: true });
    expect(resolveProjectionRefundAccount(refund, { ...company, kind: "public_cash", companyEntityId: null }, [], date)).toEqual({ kind: "public_cash" });
  });
  it("账户不存在、主体不明或项目参与关系无法证明时拒绝归属", () => {
    expect(() => resolveProjectionRefundAccount(refund, undefined, [membership], date)).toThrow();
    expect(() => resolveProjectionRefundAccount(refund, { ...company, createdAt: new Date("2026-11-21T00:00:00Z") }, [membership], date)).toThrow();
    expect(resolveProjectionRefundAccount(refund, company, [], date)).toEqual({ kind: "company", companyEntityId: "company-b", participates: false });
    expect(resolveProjectionRefundAccount(refund, company, [{ ...membership, createdAt: new Date("2026-11-21T00:00:00Z") }], date)).toEqual({ kind: "company", companyEntityId: "company-b", participates: false });
    expect(() => resolveProjectionRefundAccount({ ...refund, accountId: null }, company, [membership], date)).toThrow();
  });
});

describe("退款原事实验证", () => {
  it("按原实付、到账日及读取时点验证，遇更正不猜结果", () => {
    const date = new Date("2026-11-20T00:00:00Z");
    const after = new Date("2026-11-21T00:00:00Z");
    const fact = { id: "refund", projectId: "project", paymentExecutionId: "execution", accountId: "account-b", amountCents: 2000n, receivedAt: date, createdAt: date };
    const executions = new Map([["execution", { projectId: "project", amountCents: 12000n, paidAt: date, createdAt: date }]]);
    expect(() => validateProjectionRefundFacts([fact], executions, date, date)).not.toThrow();
    expect(() => validateProjectionRefundFacts([{ ...fact, createdAt: after }], executions, date, date)).toThrow();
    expect(() => validateProjectionRefundFacts([{ ...fact, receivedAt: after }], executions, date, date)).toThrow();
    expect(() => validateProjectionRefundFacts([fact, fact], executions, date, date)).toThrow();
    expect(() => validateProjectionRefundFacts([{ ...fact, amountCents: 12001n }], executions, date, date)).toThrow();
    // Even if a later report correction lowers the effective amount, this check
    // still uses the original execution which authorized the actual refund.
    expect(() => validateProjectionRefundFacts([{ ...fact, amountCents: 11000n }], executions, date, date)).not.toThrow();
    const eveningExecution = new Map([["execution", { projectId: "project", amountCents: 12000n, paidAt: new Date("2026-11-20T15:00:00Z"), createdAt: date }]]);
    expect(() => validateProjectionRefundFacts([fact], eveningExecution, date, date)).not.toThrow();
    const nextChinaDay = new Map([["execution", { projectId: "project", amountCents: 12000n, paidAt: new Date("2026-11-20T17:00:00Z"), createdAt: date }]]);
    expect(() => validateProjectionRefundFacts([fact], nextChinaDay, date, date)).toThrow();
  });
});


describe("付款更正读取时点", () => {
  it("确认前读取原付款，确认后按更正日期和金额读取", () => {
    const originalDate = new Date("2026-11-20T00:00:00Z");
    const correctedDate = new Date("2026-11-21T00:00:00Z");
    const confirmedAt = new Date("2026-11-22T00:00:00Z");
    const execution = { amountCents: 12000n, paidAt: originalDate, createdAt: originalDate };
    const correction = { id: "correction-1", originalAmountCents: 12000n, correctedAmountCents: 10000n, originalPaidAt: originalDate, correctedPaidAt: correctedDate, confirmedAt };
    expect(projectionExecutionAtSnapshot(execution, [correction], originalDate, originalDate)).toEqual(execution);
    expect(projectionExecutionAtSnapshot(execution, [correction], originalDate, confirmedAt)).toBeNull();
    expect(projectionExecutionAtSnapshot(execution, [correction], correctedDate, confirmedAt)).toMatchObject({ amountCents: 10000n, paidAt: correctedDate });
    const movedEarlier = { ...execution, paidAt: correctedDate };
    const movedCorrection = { ...correction, originalPaidAt: correctedDate, correctedPaidAt: originalDate };
    expect(projectionExecutionAtSnapshot(movedEarlier, [movedCorrection], originalDate, confirmedAt)).toMatchObject({ amountCents: 10000n, paidAt: originalDate });
    expect(() => projectionExecutionAtSnapshot(execution, [correction, correction], correctedDate, confirmedAt)).toThrow();
    const secondConfirmedAt = new Date("2026-11-23T00:00:00Z");
    const next = { id: "correction-2", originalAmountCents: 10000n, correctedAmountCents: 9000n, originalPaidAt: correctedDate, correctedPaidAt: correctedDate, confirmedAt: secondConfirmedAt };
    expect(projectionExecutionAtSnapshot(execution, [next, correction], correctedDate, secondConfirmedAt)).toMatchObject({ amountCents: 9000n });
    expect(projectionExecutionAtSnapshot(execution, [{ ...next, confirmedAt }, correction], correctedDate, confirmedAt)).toMatchObject({ amountCents: 9000n });
    expect(() => projectionExecutionAtSnapshot(execution, [correction, { ...next, id: "other", confirmedAt, originalAmountCents: 12000n, originalPaidAt: originalDate }], correctedDate, confirmedAt)).toThrow();
    expect(projectionExecutionAtSnapshot(execution, [correction, { ...next, confirmedAt, correctedAmountCents: 12000n, correctedPaidAt: originalDate }], correctedDate, confirmedAt)).toMatchObject({ amountCents: 12000n, paidAt: originalDate });
    expect(projectionExecutionAtSnapshot(execution, [correction, { ...next, correctedAmountCents: 12000n, correctedPaidAt: originalDate }], correctedDate, secondConfirmedAt)).toMatchObject({ amountCents: 12000n, paidAt: originalDate });
    expect(() => projectionExecutionAtSnapshot(execution, [correction, { ...next, originalAmountCents: 12000n }], correctedDate, secondConfirmedAt)).toThrow();
  });
});


describe("付款更正状态链", () => {
  it("同毫秒重复边和时钟回拨下，按完整状态链计算终点，并保留读取时点边界", () => {
    const date = new Date("2026-11-01T00:00:00Z");
    const t1 = new Date("2026-11-03T00:00:00Z"), t2 = new Date("2026-11-04T00:00:00Z");
    const execution = { amountCents: 10000n, paidAt: date, createdAt: date };
    const edge = (id: string, from: bigint, to: bigint, confirmedAt: Date) => ({ id, originalAmountCents: from, correctedAmountCents: to, originalPaidAt: date, correctedPaidAt: date, confirmedAt });
    const a = edge("a", 10000n, 6000n, t1), b = edge("b", 6000n, 10000n, t1), c = edge("c", 10000n, 6000n, t1);
    expect(resolveProjectionExecutionSnapshot(execution, [c, b, a], t1)).toMatchObject({ amountCents: 6000n });
    expect(resolveProjectionExecutionSnapshot(execution, [{ ...b, confirmedAt: t2 }, { ...c, confirmedAt: t1 }, { ...a, confirmedAt: t2 }], t2)).toMatchObject({ amountCents: 6000n });
    expect(() => resolveProjectionExecutionSnapshot(execution, [{ ...b, confirmedAt: t1 }, { ...a, confirmedAt: t2 }], t1)).toThrow();
    expect(() => resolveProjectionExecutionSnapshot(execution, [a, a], t1)).toThrow();
    expect(() => resolveProjectionExecutionSnapshot(execution, [a, edge("fork", 10000n, 8000n, t1)], t1)).toThrow();
  });
});

describe("退款账户实体读取", () => {
  it("仅解析已授权项目的账户，缺失账户不得借付款人补造", async () => {
    const date = new Date("2026-11-20T00:00:00Z");
    const refund = { id: "refund", projectId: "project", paymentExecutionId: "execution", accountId: "account-b", amountCents: 2000n, receivedAt: date, createdAt: date };
    const membership = { projectId: "project", companyEntityId: "company-b", effectiveFrom: date, endedAt: null, createdAt: date };
    const tx = { registeredFundAccount: { findMany: jest.fn().mockResolvedValue([{ id: "account-b", kind: "company", companyEntityId: "company-b", createdAt: date }]) } };
    const result = await loadProjectionRefundOwners(tx as never, [refund], [membership], new Set(["project"]), date);
    expect(result[0]?.owner).toEqual({ kind: "company", companyEntityId: "company-b", participates: true });
    await expect(loadProjectionRefundOwners(tx as never, [refund], [membership], new Set(), date)).rejects.toThrow();
    tx.registeredFundAccount.findMany.mockResolvedValueOnce([]);
    await expect(loadProjectionRefundOwners(tx as never, [refund], [membership], new Set(["project"]), date)).rejects.toThrow();
  });
});


describe("退款原付款选择", () => {
  it("保留非主体筛选并忽略付款人的公司筛选，以便识别不同收款公司", () => {
    const payment = { id: "fact", projectId: "project", sourceType: "payment_execution", sourceBusinessId: "execution", factKind: "downstream_payment", entryKind: "original", sourceSnapshot: {}, impacts: [{ id: "impact", impactKind: "company_project_funds_decrease", amountCents: 12000n, direction: "decrease", subjectKind: "participating_company", subjectId: "company-a" }] } as import("./operating-projection.reducer").ProjectionFactInput;
    expect([...selectRefundOriginals([payment], { companyEntityId: "company-b" }, 10).keys()]).toEqual(["execution"]);
    expect(selectRefundOriginals([payment], { companyEntityId: "company-b", sourceType: "historical_takeover" }, 10).size).toBe(0);
    expect([...selectRefundOriginals([payment], { companyEntityId: "company-b", sourceType: "payment_execution_refund" }, 10).keys()]).toEqual(["execution"]);
    expect(() => selectRefundOriginals([payment, payment], undefined, 10)).toThrow();
    expect(() => selectRefundOriginals([payment], undefined, 0)).toThrow();
  });
});


describe("退款原付款快照读取", () => {
  it("只在授权项目和读取时点内读取，不先按原日期裁掉更正后移入截止的付款", async () => {
    const readAt = new Date("2026-11-22T00:00:00Z");
    const tx = { $queryRaw: jest.fn().mockResolvedValue([{ factCount: 1n, snapshotBytes: 0n }]), operatingFact: { findMany: jest.fn().mockResolvedValue([{ id: "recorded-original" }]) } };
    const rows = await loadRefundPaymentOriginals(tx as never, ["project"], readAt, 1);
    expect(rows).toHaveLength(1);
    expect(tx.operatingFact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ projectId: { in: ["project"] }, createdAt: { lte: readAt }, confirmedAt: { lte: readAt } })
    }));
    expect(tx.operatingFact.findMany.mock.calls[0][0].where).not.toHaveProperty("occurredAt");
    tx.operatingFact.findMany.mockResolvedValueOnce([{ id: "first" }, { id: "overflow" }]);
    await expect(loadRefundPaymentOriginals(tx as never, ["project"], readAt, 1)).rejects.toThrow();
    tx.$queryRaw.mockResolvedValueOnce([{ factCount: 1n, snapshotBytes: 8388609n }]);
    await expect(loadRefundPaymentOriginals(tx as never, ["project"], readAt, 1)).rejects.toThrow();
  });
});


describe("退款与付款更正日期冲突", () => {
  it("先核对已到账退款，再按更正日期过滤截止日", () => {
    const original = new Date("2026-11-01T00:00:00Z"), refundAt = new Date("2026-11-05T00:00:00Z");
    const cutoff = new Date("2026-11-07T00:00:00Z"), correctedAt = new Date("2026-11-10T00:00:00Z"), readAt = new Date("2026-11-11T00:00:00Z");
    const execution = { amountCents: 12000n, paidAt: original, createdAt: original };
    const correction = { id: "correction", originalAmountCents: 12000n, correctedAmountCents: 12000n, originalPaidAt: original, correctedPaidAt: correctedAt, confirmedAt: readAt };
    const refund = { id: "refund", projectId: "project", paymentExecutionId: "execution", accountId: "account", amountCents: 2000n, receivedAt: refundAt, createdAt: refundAt };
    expect(projectionExecutionAtSnapshot(execution, [correction], cutoff, readAt)).toBeNull();
    expect(() => assertRefundCorrectedDateConsistency([refund], resolveProjectionExecutionSnapshot(execution, [correction], readAt))).toThrow();
  });
});


describe("退款与事实时间合流", () => {
  it("两路有界 keyset 按日期、来源及身份合流，同日不漏项", () => {
    const facts = [{ id: "c", source: "fact" as const, occurredAt: "2026-11-21T00:00:00.000Z" }, { id: "a", source: "fact" as const, occurredAt: "2026-11-20T00:00:00.000Z" }];
    const refunds = [{ id: "a", source: "refund" as const, occurredAt: "2026-11-21T00:00:00.000Z" }, { id: "b", source: "refund" as const, occurredAt: "2026-11-21T00:00:00.000Z" }];
    const first = mergeProjectionTimeline({ rows: facts, hasMore: false }, { rows: refunds, hasMore: false }, null, 2);
    expect(first.items.map((row) => `${row.source}:${row.id}`)).toEqual(["fact:c", "refund:a"]);
    const second = mergeProjectionTimeline({ rows: [facts[1]], hasMore: false }, { rows: [refunds[1]], hasMore: false }, first.next, 2);
    expect(second.items.map((row) => `${row.source}:${row.id}`)).toEqual(["refund:b", "fact:a"]);
    expect(second.next).toBeNull();
    expect(() => mergeProjectionTimeline({ rows: [facts[0], facts[0]], hasMore: false }, { rows: [], hasMore: false }, null, 2)).toThrow();
    expect(() => mergeProjectionTimeline({ rows: [], hasMore: true }, { rows: [], hasMore: false }, null, 2)).toThrow();
  });
});

describe("退款收款主体汇总", () => {
  it("甲付款、乙收款：项目净付减少20，甲不计入退款，乙计入20", () => {
    const date = new Date("2026-11-20T00:00:00Z");
    const refund = { id: "refund", projectId: "project", paymentExecutionId: "execution", accountId: "account-b", amountCents: 2000n, receivedAt: date, createdAt: date, owner: { kind: "company" as const, companyEntityId: "company-b", participates: true } };
    expect(summarizeProjectionRefunds([refund], undefined)).toMatchObject({ projectExternalReductionCents: 2000n, companyInflowCents: 2000n });
    expect(summarizeProjectionRefunds([refund], { companyEntityId: "company-a" })).toMatchObject({ projectExternalReductionCents: 0n, companyInflowCents: 0n });
    expect(summarizeProjectionRefunds([refund], { companyEntityId: "company-b" })).toMatchObject({ projectExternalReductionCents: 0n, companyInflowCents: 2000n });
    const cash = { ...refund, owner: { kind: "public_cash" as const } };
    expect(summarizeProjectionRefunds([cash], { companyEntityId: "company-b" }).publicCashInflowCents).toBe(0n);
    expect(summarizeProjectionRefunds([cash], undefined).publicCashInflowCents).toBe(2000n);
    const unresolved = { ...refund, owner: { ...refund.owner, participates: false } };
    expect(summarizeProjectionRefunds([unresolved], undefined)).toMatchObject({ projectExternalReductionCents: 2000n, companyInflowCents: 2000n });
    expect(summarizeProjectionRefunds([unresolved], { companyEntityId: "company-b" })).toMatchObject({ companyInflowCents: 2000n });
  });
});


describe("只读退款行", () => {
  it("公共现金用易懂的退款收入文案，不暴露账户或内部身份", () => {
    const date = new Date("2026-11-20T00:00:00Z");
    const row = { id: "internal-refund", projectId: "internal-project", paymentExecutionId: "internal-execution", accountId: "internal-account", amountCents: 2000n, receivedAt: date, createdAt: date, owner: { kind: "public_cash" as const } };
    const detail = projectionRefundDetail(row, { projectCode: "P01", projectName: "测试项目", sourceBusinessCode: "PAY01", contractRelationshipLabel: "表内" }, date, 2, "公共现金", true);
    expect(detail).toMatchObject({ sourceTypeLabel: "付款退款", sourceBusinessCode: "PAY01", impactKindLabel: "公共现金收到退款", directionLabel: "流入", subjectLabel: "公共现金", signedImpactCents: "2000", signedImpactYuan: "20.0000", _export: { impactKind: "payment_refund_public_cash_inflow", subjectLabels: ["公共现金"] } });
    expect(JSON.stringify(detail)).not.toContain("internal-");
    const company = { ...row, owner: { kind: "company" as const, companyEntityId: "internal-company", participates: true } };
    const companyDetail = projectionRefundDetail(company, { projectCode: "P01", projectName: "测试项目", sourceBusinessCode: "PAY01", contractRelationshipLabel: "表内" }, date, 1, "乙公司", true);
    expect(companyDetail).toMatchObject({ impactKindLabel: "公司收到退款", subjectLabel: "乙公司", signedImpactCents: "2000", _export: { sourceType: "payment_execution_refund", factKind: "fund_movement", impactKind: "payment_refund_company_inflow", factAmountCents: "2000", subjectLabels: ["乙公司"] } });
    expect(JSON.stringify(companyDetail)).not.toContain("internal-");
  });
});


describe("退款统一读取快照", () => {
  it("从原实付、退款账户和项目关系组成同一读取集合", async () => {
    const date = new Date("2026-11-20T00:00:00Z"), readAt = new Date("2026-11-21T00:00:00Z");
    const refund = { id: "refund", projectId: "project", paymentExecutionId: "execution", accountId: "account-b", amountCents: 2000n, receivedAt: date, createdAt: date };
    const tx = { $queryRaw: jest.fn().mockImplementation(async (query: { sql: string }) => query.sql.includes("jg_read_payment_projection_corrections_v1") ? (await tx.paymentExecutionCorrection.findMany()).map((row: object) => ({ ...row, chainDigest: "a".repeat(64) })) : query.sql.includes('SUM("amountCents")')
        ? [{ paymentExecutionId: "execution", totalCents: "2000", minimumCents: 2000n, firstReceivedAt: date }] : [refund]),
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([refund]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([{ id: "account-b", kind: "company", companyEntityId: "company-b", createdAt: date }]) } };
    const originals = new Map([["execution", { projectId: "project", amountCents: 12000n, paidAt: date, createdAt: date }]]);
    const members = [{ projectId: "project", companyEntityId: "company-b", effectiveFrom: date, endedAt: null, createdAt: date }];
    const snapshot = await loadProjectionRefundSnapshot(tx as never, originals, members, new Set(["project"]), readAt, readAt, 20);
    expect(snapshot.refunds[0]?.owner).toEqual({ kind: "company", companyEntityId: "company-b", participates: true });
    expect(snapshot.corrected.get("execution")?.amountCents).toBe(12000n);
    await expect(loadProjectionRefundSnapshot(tx as never, originals, members, new Set(), readAt, readAt, 20)).rejects.toThrow();
    tx.paymentExecutionCorrection.findMany.mockResolvedValueOnce([{ id: "correction", paymentExecutionId: "execution", originalAmountCents: 12000n, correctedAmountCents: 12000n, originalPaidAt: date, correctedPaidAt: readAt, confirmedAt: readAt }]);
    await expect(loadProjectionRefundSnapshot(tx as never, originals, members, new Set(["project"]), readAt, readAt, 20)).rejects.toThrow("退款到账日期");
    tx.paymentExecutionCorrection.findMany.mockResolvedValueOnce([{ id: "legacy-offset", paymentExecutionId: "execution", originalAmountCents: 12000n, correctedAmountCents: 12000n, originalPaidAt: date, correctedPaidAt: date, confirmedAt: readAt }]);
    const raw = tx.$queryRaw.getMockImplementation()!;
    tx.$queryRaw.mockImplementation(async (query: { sql: string }) => { if (query.sql.includes("jg_read_payment_projection_corrections_v1")) throw new Error("payment_correction_history_requires_review"); return raw(query); });
    await expect(loadProjectionRefundSnapshot(tx as never, originals, members, new Set(["project"]), readAt, readAt, 20)).rejects.toThrow("历史付款或更正日期待核对");
  });
});


describe("退款现金影响", () => {
  it("投影给实际收款公司且不继承付款人的主体引用", () => {
    const date = new Date("2026-11-20T00:00:00Z");
    const original = { id: "payment", projectId: "project", projectCode: "P01", projectName: "测试项目", sourceVersion: 1, sourceBusinessCode: "PAY01", occurredAt: date.toISOString(), confirmedAt: date.toISOString(), affiliateBusinessPartyVersionId: "enterprise", affiliateNameSnapshot: "施工企业", operatingLevel: "project", evidenceLevel: "A", direction: "outflow", sourceSnapshot: {}, sourceType: "payment_execution", sourceBusinessId: "execution", factKind: "downstream_payment", entryKind: "original", amountCents: 12000n, impacts: [], subjectReferences: [{ kind: "participating_company", id: "company-a" }, { kind: "downstream_counterparty", id: "supplier" }] } as import("./operating-projection.reducer").ProjectionFactInput;
    const refund = { id: "refund", projectId: "project", paymentExecutionId: "execution", accountId: "account-b", amountCents: 2000n, receivedAt: date, createdAt: date, owner: { kind: "company" as const, companyEntityId: "company-b", participates: true } };
    const mapped = companyRefundCashFact(refund, original)!;
    expect(mapped.impacts).toEqual([expect.objectContaining({ impactKind: "company_project_funds_increase", amountCents: 2000n, subjectId: "company-b" })]);
    expect(mapped.sourceType).toBe("payment_execution_refund");
    expect(mapped.sourceSnapshot).not.toBe(original.sourceSnapshot);
    expect(companyRefundCashFact({ ...refund, owner: { ...refund.owner, participates: false } }, original)?.syntheticRefundOwner).toEqual({ companyEntityId: "company-b" });
    expect(mapped.subjectReferences).toEqual([{ kind: "downstream_counterparty", id: "supplier" }, { kind: "participating_company", id: "company-b" }]);
    expect(companyRefundCashFact({ ...refund, owner: { kind: "public_cash" } }, original)).toBeNull();
  });
});


describe("退款主体读取预算与总额", () => {
  it("只物化已选乙退款，但所有公司退款共同参与原实付上限", async () => {
    const date = new Date("2026-11-20T00:00:00Z");
    const refund = { id: "refund-b", projectId: "project", paymentExecutionId: "execution", accountId: "account-b", amountCents: 2000n, receivedAt: date, createdAt: date };
    const tx = { $queryRaw: jest.fn().mockResolvedValueOnce([{ paymentExecutionId: "execution", totalCents: "5000", minimumCents: 2000n, firstReceivedAt: date }]).mockResolvedValueOnce([refund]).mockResolvedValueOnce([]),
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) }, registeredFundAccount: { findMany: jest.fn().mockResolvedValue([{ id: "account-b", kind: "company", companyEntityId: "company-b", createdAt: date }]) } };
    const originals = new Map([["execution", { projectId: "project", amountCents: 12000n, paidAt: date, createdAt: date }]]);
    const members = [{ projectId: "project", companyEntityId: "company-b", effectiveFrom: date, endedAt: null, createdAt: date }];
    const result = await loadProjectionRefundSnapshot(tx as never, originals, members, new Set(["project"]), date, date, 1, true, { companyEntityId: "company-b" });
    expect(result.refunds).toHaveLength(1);
    expect(tx.registeredFundAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["account-b"] } } }));
    tx.$queryRaw.mockResolvedValueOnce([{ paymentExecutionId: "execution", totalCents: "12001", minimumCents: 2000n, firstReceivedAt: date }]).mockResolvedValueOnce([refund]).mockResolvedValueOnce([]);
    await expect(loadProjectionRefundSnapshot(tx as never, originals, members, new Set(["project"]), date, date, 1, true, { companyEntityId: "company-b" })).rejects.toThrow("累计退款超过有效实付");
  });
});

describe("退款候选范围", () => {
  it("不相关来源筛选不读取付款事实或占用退款预算", async () => {
    const tx = { $queryRaw: jest.fn(), operatingFact: { findMany: jest.fn() } };
    const result = await buildProjectionRefundSnapshot(tx as never, { projectIds: ["project"], readAt: new Date("2026-11-21T00:00:00Z"), cutoffAt: new Date("2026-11-21T00:00:00Z"), filters: { sourceType: "owner_settlement" }, memberships: [], maxFacts: 1, maxImpacts: 1, mapFact: () => { throw new Error("unexpected"); } });
    expect(result.refunds).toEqual([]);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("退款读取集合构造", () => {
  it("候选原付款经营事实全缺或部分缺失时明确核对，不得当作零", async () => {
    const readAt = new Date("2026-11-21T00:00:00Z");
    for (const partial of [false, true]) {
      const tx = { $queryRaw: jest.fn().mockResolvedValueOnce([{ paymentExecutionId: "execution-1" }, { paymentExecutionId: "execution-2" }])
          .mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ factCount: partial ? 1n : 0n, snapshotBytes: 0n }]),
        operatingFact: { findMany: jest.fn().mockResolvedValue(partial ? [{ id: "fact-1", sourceBusinessId: "execution-1" }] : []) },
        operatingImpactEntry: { findMany: jest.fn() }, paymentExecution: { findMany: jest.fn() }, paymentRequest: { findMany: jest.fn() },
        paymentExecutionRefund: { findMany: jest.fn() }, paymentExecutionCorrection: { findMany: jest.fn() }, registeredFundAccount: { findMany: jest.fn() } };
      await expect(buildProjectionRefundSnapshot(tx as never, { projectIds: ["project"], readAt, cutoffAt: readAt, memberships: [], maxFacts: 20, maxImpacts: 20, mapFact: jest.fn() }))
        .rejects.toThrow("缺少原付款经营事实");
    }
  });
  it("验证真实原实付和项目，再绑定乙公司的账户事实", async () => {
    const date = new Date("2026-11-20T00:00:00Z"), readAt = new Date("2026-11-21T00:00:00Z");
    const refund = { id: "refund", projectId: "project", paymentExecutionId: "execution", accountId: "account-b", amountCents: 2000n, receivedAt: date, createdAt: date };
    const tx = { $queryRaw: jest.fn().mockResolvedValueOnce([{ paymentExecutionId: "execution" }]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ factCount: 1n, snapshotBytes: 0n }]).mockResolvedValueOnce([{ impactCount: 1n, snapshotBytes: 0n }]).mockResolvedValueOnce([{ paymentExecutionId: "execution", totalCents: "2000", minimumCents: 2000n, firstReceivedAt: date }]).mockResolvedValueOnce([refund]).mockResolvedValueOnce([]),
      operatingFact: { findMany: jest.fn().mockImplementation(async (query: { where: { sourceSnapshot?: unknown } }) => query.where.sourceSnapshot ? [] : [{ id: "fact", sourceBusinessId: "execution" }]) }, operatingImpactEntry: { findMany: jest.fn().mockResolvedValue([{ id: "impact", factId: "fact" }]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([{ id: "execution", paymentRequestId: "request", amountCents: 12000n, paidAt: date, createdAt: date }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "request", projectId: "project" }]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([refund]) }, paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([{ id: "account-b", kind: "company", companyEntityId: "company-b", createdAt: date }]) } };
    const fact = { id: "fact", projectId: "project", projectCode: "P01", projectName: "测试项目", sourceVersion: 1, sourceBusinessCode: "PAY01", occurredAt: date.toISOString(), confirmedAt: date.toISOString(), affiliateBusinessPartyVersionId: "enterprise", affiliateNameSnapshot: "施工企业", operatingLevel: "project", evidenceLevel: "A", direction: "outflow", sourceType: "payment_execution", sourceBusinessId: "execution", factKind: "downstream_payment", entryKind: "original", amountCents: 12000n, sourceSnapshot: {}, impacts: [{ id: "impact", impactKind: "company_project_funds_decrease", amountCents: 12000n, direction: "decrease", subjectKind: "participating_company", subjectId: "company-a" }] } as import("./operating-projection.reducer").ProjectionFactInput;
    const input = { projectIds: ["project"], readAt, cutoffAt: readAt, filters: { companyEntityId: "company-b" }, memberships: [{ projectId: "project", companyEntityId: "company-b", effectiveFrom: date, endedAt: null, createdAt: date }], maxFacts: 20, maxImpacts: 20, mapFact: () => fact };
    const snapshot = await buildProjectionRefundSnapshot(tx as never, input);
    expect(snapshot.originals.has("execution")).toBe(true);
    expect(snapshot.refunds[0]?.owner).toEqual({ kind: "company", companyEntityId: "company-b", participates: true });
    expect(snapshot.corrected.get("execution")?.amountCents).toBe(12000n);
    const correctedReadAt = new Date("2026-11-22T00:00:00Z");
    tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ execution_id: "execution" }]).mockResolvedValueOnce([{ paymentExecutionId: "execution" }]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ factCount: 1n, snapshotBytes: 0n }]).mockResolvedValueOnce([{ impactCount: 1n, snapshotBytes: 0n }]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    tx.paymentExecution.findMany.mockResolvedValueOnce([{ id: "execution", paymentRequestId: "request", amountCents: 12000n, paidAt: readAt, createdAt: date }]);
    tx.paymentExecutionRefund.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const correction = { id: "correction", paymentExecutionId: "execution", originalAmountCents: 12000n, correctedAmountCents: 10000n, originalPaidAt: readAt, correctedPaidAt: date, confirmedAt: correctedReadAt };
    tx.$queryRaw.mockResolvedValueOnce([{ ...correction, chainDigest: "a".repeat(64) }]);
    const moved = await buildProjectionRefundSnapshot(tx as never, { ...input, readAt: correctedReadAt, cutoffAt: date, mapFact: () => ({ ...fact, occurredAt: readAt.toISOString() }) });
    expect(moved.corrected.get("execution")).toMatchObject({ amountCents: 10000n, paidAt: date });
  });
});


describe("只读付款更正行", () => {
  it("原付120冲回、改付100及退20可解释净付80，保留两个业务日期", () => {
    const paid = new Date("2026-11-01T00:00:00Z"), corrected = new Date("2026-11-03T00:00:00Z"), confirmed = new Date("2026-11-06T00:00:00Z");
    const correction = { id: "internal-correction", paymentExecutionId: "internal-execution", originalAmountCents: 12000n, correctedAmountCents: 10000n, originalPaidAt: paid, correctedPaidAt: corrected, confirmedAt: confirmed };
    const original = { projectCode: "P01", projectName: "项目", sourceBusinessCode: "PAY01", contractRelationshipLabel: "表内" };
    const reversal = projectionCorrectionDetail(correction, "original", original, "company", confirmed, 2, "甲公司", true);
    const replacement = projectionCorrectionDetail(correction, "corrected", original, "company", confirmed, 2, "甲公司", true);
    expect(reversal).toMatchObject({ impactKindLabel: "冲回原付款", occurredAt: paid.toISOString(), signedImpactCents: "12000", signedImpactYuan: "120.0000", subjectLabel: "甲公司" });
    expect(replacement).toMatchObject({ impactKindLabel: "更正后付款", occurredAt: corrected.toISOString(), signedImpactCents: "-10000", signedImpactYuan: "-100.0000", _export: { sourceType: "payment_execution_correction", impactKind: "payment_correction_company_cash" } });
    const opening = projectionCorrectionDetail(correction, "corrected", original, "opening_basis", confirmed, 2, "甲公司", true);
    expect(opening).toMatchObject({ impactKindLabel: "更正后对外付款依据（期初已含）", directionLabel: "依据调整", signedImpactCents: "-10000", signedImpactYuan: "-100.0000", _export: { impactKind: "payment_correction_opening_basis" } });
    expect(-12000n + BigInt(reversal.signedImpactCents as string) + BigInt(replacement.signedImpactCents as string) + 2000n).toBe(-8000n);
    expect(JSON.stringify([reversal, replacement])).not.toContain("internal-");
  });
});

describe("自营总包业主直接收款合同关系识别", () => {
  it("SQL 预筛和内存过滤均将 owner_payment_to_company 归类为 owner 且不误归 upward", async () => {
    const readAt = new Date("2026-12-20T00:00:00Z");
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
      operatingImpactEntry: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) }
    };
    await buildProjectionRefundSnapshot(tx as never, {
      projectIds: ["project-self"],
      readAt,
      cutoffAt: readAt,
      filters: { contractRelationship: "owner" },
      memberships: [],
      maxFacts: 20,
      maxImpacts: 20,
      mapFact: jest.fn()
    });
    const firstQuery = tx.$queryRaw.mock.calls[0]?.[0] as { sql?: string } | undefined;
    expect(firstQuery?.sql).toContain("IN ('owner_payment_to_affiliate', 'owner_payment_to_company') THEN 'owner'");

    const ownerDirectFact = {
      id: "fact-owner-direct",
      projectId: "project-self",
      sourceType: "payment_execution",
      sourceBusinessId: "exec-owner-direct",
      factKind: "downstream_payment",
      entryKind: "original",
      sourceSnapshot: { factType: "owner_payment_to_company", companyEntityId: "co-gc-1" },
      impacts: [{
        id: "impact-1",
        impactKind: "company_project_funds_increase",
        amountCents: 30000000n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "co-gc-1"
      }]
    } as import("./operating-projection.reducer").ProjectionFactInput;
    expect([...selectRefundOriginals([ownerDirectFact], { contractRelationship: "owner" }, 10).keys()]).toEqual(["exec-owner-direct"]);
    expect(selectRefundOriginals([ownerDirectFact], { contractRelationship: "upward" }, 10).size).toBe(0);
  });
});
