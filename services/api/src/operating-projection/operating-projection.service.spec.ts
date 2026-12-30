import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  PayloadTooLargeException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fingerprint } from "../common/takeover-record.utils";

import { OperatingProjectionStreamAccumulator } from "./operating-projection.reducer";
import {
  OperatingProjectionReadLimiter,
  OperatingProjectionService,
  projectionFactSubjectReferences
} from "./operating-projection.service";

function emptyProjectionTx(
  readAt: Date,
  projects: Array<{ id: string; code: string; name: string }>
) {
  return {
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string }) =>
      query.sql?.includes('FROM "PaymentExecutionRefund" refund') || query.sql?.includes('jg_find_payment_projection_correction_executions_v1') || query.sql?.includes('"sourceSnapshot" #>>')
        ? [] : [{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n, factCount: 0n, snapshotBytes: 0n }]),
    paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
    project: { findMany: jest.fn().mockResolvedValue(projects) },
    projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
    interEntityRelationshipEntry:{findMany:jest.fn().mockResolvedValue([])},registeredOperationalPayment:{findMany:jest.fn().mockResolvedValue([])},companyTransfer:{findMany:jest.fn().mockResolvedValue([])},companyTransferEvent:{findMany:jest.fn().mockResolvedValue([])},
    projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
    companyEntityVersion: { findMany: jest.fn().mockResolvedValue([]) },
    operatingFact: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([])
    },
    operatingImpactEntry: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([])
    }
  };
}

function mockNoRefundCandidates(tx: { $queryRaw: jest.Mock; paymentExecutionCorrection?: { findMany: jest.Mock } }) {
  const original = tx.$queryRaw;
  tx.$queryRaw = jest.fn((query: { strings?: readonly string[] }) => {
    const sql = query.strings?.join(" ") ?? "";
    if (!sql.includes('FROM "ProjectParticipatingCompany" AS membership') && (sql.includes('FROM "PaymentExecutionRefund" refund') || sql.includes('jg_find_payment_projection_correction_executions_v1') || sql.includes('"sourceSnapshot" #>>'))) return Promise.resolve([]);
    return original(query);
  });
  tx.paymentExecutionCorrection ??= { findMany: jest.fn().mockResolvedValue([]) };
}

function overviewVisibility(projectIds: string[]) {
  return {
    visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(projectIds),
    visibleProjectIdsWithinBudgetInTransaction: jest.fn().mockResolvedValue(projectIds),
    visibleRequestedProjectIdsInTransaction: jest.fn().mockImplementation(
      async (_tx: unknown, _userId: string, requestedProjectIds: string[]) =>
        requestedProjectIds.filter((projectId) => projectIds.includes(projectId))
    ),
    effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
      new Map(projectIds.map((projectId) => [projectId, ["project_manager"]]))
    )
  };
}

describe("OperatingProjectionService", () => {
  const project = { id: "project-1", code: "XM-001", name: "一号项目" };

  it("applies a linked cash slice to only its company and retains original cost and post-refund history", async () => {
    const readAt = new Date("2026-11-26T02:00:00Z");
    const occurredAt = new Date("2026-11-20T00:00:00Z");
    const costFact = {
      id: "approval-fact", projectId: project.id, sourceType: "expense_claim_approval",
      sourceBusinessId: "claim-1", sourceBusinessCode: "BX-0001", sourceVersion: 1,
      occurredAt, confirmedAt: occurredAt, affiliateBusinessPartyVersionId: "enterprise-v1",
      affiliateNameSnapshot: "施工单位", factKind: "expense", operatingLevel: "project", evidenceLevel: "A",
      amountCents: 800n, numericProtocolVersion: 1, direction: "outflow", sourceSnapshot: {},
      subjectSnapshot: {}, entryKind: "original", costBearingCompanySubjectKind: null, costBearingCompanySubjectId: null
    };
    const originalImpact = {
      id: "cost-1", factId: costFact.id, impactKind: "confirmed_cost", amountCents: 800n,
      direction: "increase", numericProtocolVersion: 1, subjectKind: null, subjectId: null,
      costCategoryCode: "project_daily_expense", fact: costFact
    };
    const link = {
      id: "link-1", amountCents: 300n, costImpact: { id: originalImpact.id, fact: { ...costFact, adjustments: [] } },
      operationalPayment: { amountCents: 300n, expensePublicCashCosts: [{ id: "link-1" }],
        expenseExecution: { expenseClaimId: "claim-1", refunds: [] as Array<{ amountCents: bigint; receivedAt: Date }> } },
      confirmations: [{ companyEntityVersionId: "bearing-v1", companyNameSnapshot: "承担公司", attributedAmountCents: 300n }]
    };
    const tx = {
      ...emptyProjectionTx(readAt, [project]),
      expensePublicCashCostLink: { findMany: jest.fn().mockResolvedValue([link]) }
    };
    tx.companyEntityVersion.findMany.mockResolvedValue([{ id: "bearing-v1", name: "承担公司" }]);
    const visibility = overviewVisibility([project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["finance_staff"]]]));
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: 1000,
        channelsNotified: []
      })
    };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never, visibility as never, 
      { record: jest.fn() } as never, { confirmPassword: jest.fn() } as never,
      downloadAnomalyMonitor as never
    );
    const prepareScan = () => {
      tx.operatingFact.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([costFact]);
      tx.operatingImpactEntry.findMany.mockResolvedValueOnce([originalImpact]);
    };
    prepareScan();
    const projectView = await service.getProjectView("finance", { projectId: project.id });
    expect(projectView.operating.confirmedCostCents).toBe("800");
    expect(projectView.costAttribution).toEqual({
      byBearingCompany: [{ kind: "participating_company", id: "bearing-v1", name: "承担公司", costCents: "300" }],
      unattributedCostCents: "500", publicCashCostCents: "300"
    });
    prepareScan();
    const bearingView = await service.getProjectView("finance", { projectId: project.id, companyEntityId: "bearing-company" });
    expect(bearingView.operating.confirmedCostCents).toBe("300");
    expect(bearingView.costAttribution.unattributedCostCents).toBe("0");

    link.operationalPayment.expenseExecution.refunds.push({ amountCents: 300n, receivedAt: new Date("2026-11-25") });
    prepareScan();
    const afterRefund = await service.getProjectView("finance", { projectId: project.id });
    expect(afterRefund.operating.confirmedCostCents).toBe("800");
    expect(afterRefund.costAttribution).toEqual({ ...projectView.costAttribution, publicCashCostCents: "0", needsReview: true });
    expect(afterRefund.integrity.notices).toContain("原公共现金费用已有归属确认，后续退款或更正影响承担关系的范围待核对。");
  });

  it("nets a same-project refund from the original downstream payments without changing confirmed cost", async () => {
    const readAt = new Date("2026-11-26T02:00:00.000Z");
    const occurredAt = new Date("2026-11-20T00:00:00.000Z");
    const paymentFacts = ["execution-1", "execution-2"].map((execution, index) => ({
      id: `payment-fact-${index}`, projectId: project.id, sourceType: "payment_execution", sourceBusinessId: execution,
      sourceVersion: 1, sourceBusinessCode: execution, occurredAt, confirmedAt: occurredAt, affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null, factKind: "downstream_payment", operatingLevel: "project", evidenceLevel: "A",
      amountCents: 6000n, numericProtocolVersion: 1, direction: "outflow", sourceSnapshot: {}, subjectSnapshot: {}, entryKind: "original",
      payeeSubjectKind: "downstream_counterparty", payeeSubjectId: "supplier-1"
    }));
    const impacts = paymentFacts.map((row, index) => ({ id: `payment-impact-${index}`, factId: row.id,
      sourceType: row.sourceType, sourceBusinessId: row.sourceBusinessId, impactKind: "company_project_funds_decrease",
      amountCents: 6000n, numericProtocolVersion: 1, direction: "decrease", subjectKind: null, subjectId: null }));
    const tx = { ...emptyProjectionTx(readAt, [project]),
      paymentExecution: { findMany: jest.fn().mockResolvedValue([{ id: "execution-1", paymentRequestId: "request-1", amountCents: 6000n, paidAt: occurredAt, createdAt: occurredAt }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "request-1", projectId: project.id }]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([{ id: "cash", kind: "public_cash", companyEntityId: null, createdAt: occurredAt }]) },
      paymentExecutionRefund: { findMany: jest.fn().mockImplementation(async (query: { where: { receivedAt: { lte: Date }; createdAt: { lte: Date } } }) => {
        const row = { id: "refund-1", projectId: project.id, paymentExecutionId: "execution-1", accountId: "cash", amountCents: 2000n,
          receivedAt: new Date("2026-11-25T00:00:00.000Z"), createdAt: occurredAt };
        return row.receivedAt <= query.where.receivedAt.lte && row.createdAt <= query.where.createdAt.lte ? [row] : [];
      }) }
    };
    let refundProject: string | null = project.id;
    tx.$queryRaw.mockImplementation(async (query: { sql?: string; values?: unknown[] }) => {
      if (query.sql?.includes("jg_read_payment_projection_corrections_v1") || query.sql?.includes("jg_find_payment_projection_correction_executions_v1")) return [];
      const cutoffDay = query.values?.find((value): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value));
      const eligible = !cutoffDay || "2026-11-25" <= cutoffDay;
      if (query.sql?.includes('SUM("amountCents")::text AS "totalCents"')) return eligible ? [{ paymentExecutionId: "execution-1", totalCents: "2000", minimumCents: 2000n, firstReceivedAt: new Date("2026-11-25T00:00:00Z") }] : [];
      if (query.sql?.includes('SELECT refund.id, refund."projectId"')) return eligible ? [{ id: "refund-1", projectId: refundProject, paymentExecutionId: "execution-1", accountId: "cash", amountCents: 2000n, receivedAt: new Date("2026-11-25T00:00:00Z"), createdAt: occurredAt }] : [];
      if (query.sql?.includes('FROM "PaymentExecutionRefund" refund')) {
        const times = query.values?.filter((value): value is Date => value instanceof Date) ?? [];
        return eligible && times.every((value) => new Date("2026-11-25T00:00:00Z") <= value) ? [{ paymentExecutionId: "execution-1" }] : [];
      }
      if (query.sql?.includes('"sourceSnapshot" #>>') || query.sql?.includes('FROM "PaymentExecutionCorrection" correction')) return [];
      if (query.sql?.includes('AS "factCount"')) return [{ factCount: 1n, snapshotBytes: 0n }];
      if (query.sql?.includes('AS "impactCount"')) return [{ impactCount: 1n, snapshotBytes: 0n }];
      return [{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n, snapshotBytes: 0n }];
    });
    tx.operatingFact.findMany.mockImplementation(async (query: { where: { sourceBusinessId?: { in: string[] }; sourceType?: unknown } }) => {
      if (query.where.sourceBusinessId) return paymentFacts.filter((fact) => query.where.sourceBusinessId!.in.includes(fact.sourceBusinessId));
      if (query.where.sourceType) return [];
      return paymentFacts;
    });
    tx.operatingImpactEntry.findMany.mockImplementation(async (query: { where: { factId?: { in: string[] } } }) =>
      query.where.factId ? impacts.filter((impact) => query.where.factId!.in.includes(impact.factId)) : impacts);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never, overviewVisibility([project.id]) as never, { record: jest.fn() } as never, { confirmPassword: jest.fn() } as never
    );
    const beforeRefund = await service.getProjectView("finance", { projectId: project.id, asOf: "2026-11-24" });
    expect(beforeRefund.actualFunds.projectExternalPaidCents).toBe("12000");
    const view = await service.getProjectView("finance", { projectId: project.id });
    expect(view.operating.confirmedCostCents).toBe("0");
    expect(view.actualFunds.projectExternalPaidCents).toBe("10000");
    const refundRead = tx.$queryRaw.mock.calls.map(([query]) => query as { sql: string; values: unknown[] })
      .find((query) => query.sql.includes('SELECT refund.id, refund."projectId"'));
    expect(refundRead?.values).toEqual(expect.arrayContaining(["execution-1", readAt]));
    expect(view.integrity.notices).toContain("项目对外支付已扣除关联退款；原付款和退款分别保留，其他收支和资金余额按各自口径显示。");
    const projects = await service.getAsOfView("finance", { scopeKind: "projects", projectIds: [project.id] });
    expect(projects.actualFunds.projectExternalPaidCents).toBe("10000");
    const supplier = await service.getProjectView("finance", { projectId: project.id, counterpartyId: "supplier-1" });
    expect(supplier.actualFunds.projectExternalPaidCents).toBe("10000");
    const differentSupplier = await service.getProjectView("finance", { projectId: project.id, counterpartyId: "supplier-2" });
    expect(differentSupplier.actualFunds.projectExternalPaidCents).toBe("0");
    for (const badProject of [null, "other-project"]) {
      refundProject = badProject;
      await expect(service.getProjectView("finance", { projectId: project.id })).rejects.toThrow("退款与原付款或读取时间不一致");
    }
  });

  it("returns each exact reimbursement line and only the linked whole-cent cost in a company view", async () => {
    const readAt = new Date("2026-11-26T02:00:00Z");
    const occurredAt = new Date("2026-11-20T00:00:00Z");
    const exact = (amountYuan: string) => ({ numericProtocolVersion: 2, amountCents: null, amountYuan: new Prisma.Decimal(amountYuan) });
    const costFact = {
      ...exact("8.0051"), id: "approval-fact", projectId: project.id, sourceType: "expense_claim_approval",
      sourceBusinessId: "claim-1", sourceBusinessCode: "BX-0001", sourceVersion: 1,
      occurredAt, confirmedAt: occurredAt, affiliateBusinessPartyVersionId: "enterprise-v1", affiliateNameSnapshot: "施工单位",
      factKind: "expense", operatingLevel: "project", evidenceLevel: "A", direction: "outflow", entryKind: "original",
      costBearingCompanySubjectKind: null, costBearingCompanySubjectId: null, subjectSnapshot: {},
      sourceSnapshot: {
        formalStatus: "confirmed", claimType: "reimbursement", costBearingCompanyEntityId: null,
        requestedAmountYuan: "8.0051", requestedAmountCents: "801", companyPayableAmountCents: "801", actualPurchaseBatchId: null,
        numericFacts: { protocolVersion: 2, amountState: "known", amountYuan: "8.0051" },
        reimbursementLines: [{ id: "line-1", sortOrder: "1", amountYuan: "8.0050" }, { id: "line-2", sortOrder: "2", amountYuan: "0.0001" }]
      }
    };
    const impacts = [["8.0050", "1"], ["0.0001", "2"]].map(([amount, number]) => ({
      ...exact(amount), id: `cost-${number}`, factId: costFact.id, fact: costFact,
      sourceType: costFact.sourceType, sourceBusinessId: costFact.sourceBusinessId, sourceImpactKey: `confirmed_cost:${number}`,
      impactKind: "confirmed_cost", direction: "increase", subjectRole: null, subjectKind: null, subjectId: null,
      costCategoryCode: "project_daily_expense", fundPurpose: null,
      impactSnapshot: { lineId: `line-${number}`, numericFacts: { protocolVersion: 2, amountState: "known", amountYuan: amount } }
    }));
    const payable = {
      ...exact("8.0100"), id: "payable", factId: costFact.id, fact: costFact,
      sourceType: costFact.sourceType, sourceBusinessId: costFact.sourceBusinessId, sourceImpactKey: "payable_increase",
      impactKind: "payable_increase", direction: "increase", subjectRole: "payee", subjectKind: "employee", subjectId: "payee-1",
      costCategoryCode: null, fundPurpose: null, impactSnapshot: { numericFacts: { protocolVersion: 2, amountState: "known", amountYuan: "8.0100" } }
    };
    const link = {
      id: "link-1", amountCents: 300n, costImpact: { id: "cost-1", fact: { ...costFact, adjustments: [] } },
      operationalPayment: { amountCents: 801n, expensePublicCashCosts: [{ id: "link-1" }],
        expenseExecution: { expenseClaimId: "claim-1", refunds: [] } },
      confirmations: [{ companyEntityVersionId: "bearing-v1", companyNameSnapshot: "承担公司", attributedAmountCents: 300n }]
    };
    const tx = {
      ...emptyProjectionTx(readAt, [project]),
      expensePublicCashCostLink: { findMany: jest.fn().mockResolvedValue([link]) }
    };
    tx.companyEntityVersion.findMany.mockResolvedValue([{ id: "bearing-v1", name: "承担公司" }]);
    tx.operatingFact.findMany.mockImplementation(async (query) => query.where.sourceType ? [] : [costFact]);
    tx.operatingImpactEntry.findMany.mockResolvedValue([...impacts, payable]);
    const visibility = overviewVisibility([project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["finance_staff"]]]));
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: 1000,
        channelsNotified: []
      })
    };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never, visibility as never, 
      { record: jest.fn() } as never, { confirmPassword: jest.fn() } as never,
      downloadAnomalyMonitor as never
    );

    await expect(service.readProjectInTransaction(tx as never, "finance", { projectId: project.id }))
      .rejects.toThrow("报销成本含不足一分的金额");

    const request = { projectId: project.id, numericProtocolVersion: 2 as const };
    const overall = await service.getProjectDetailPage("finance", request);
    expect(overall.projection.operating).toMatchObject({ confirmedCostYuan: "8.0051", payableCents: "801" });
    expect(overall.items.map(item => item.signedImpactYuan)).toEqual(["8.0050", "0.0001", "8.0100"]);

    const companyRequest = { ...request, companyEntityId: "bearing-company" };
    const filtered = await service.getProjectDetailPage("finance", companyRequest);
    expect(filtered.projection.operating).toMatchObject({ confirmedCostYuan: "3.0000" });
    expect(filtered.items).toEqual([expect.objectContaining({ signedImpactYuan: "3.0000", signedImpactCents: null })]);

    const exported = await service.exportView("finance", { ...companyRequest, scopeKind: "project" },
      "current-password", "project_operating_ledger_detail");
    const csv = await readUtf8Stream(exported.stream);
    const rows = csv.split("\n").filter((row) => row.includes('"BX-0001"'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('"正式成本（四位元）"');
    expect(rows[0]).toContain('"3.0000"');
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "finance",
        fileCount: 1,
        totalBytes: Buffer.byteLength(csv, "utf8"),
        source: "ledger_export"
      })
    );

    link.amountCents = 801n;
    link.confirmations[0].attributedAmountCents = 801n;
    await expect(service.getProjectView("finance", request)).rejects.toThrow("公共现金归属金额超过原确认费用");
  });

  it("reads and exports the original signed settlement cost and the separate payable amount", async () => {
    const readAt = new Date("2026-11-26T02:00:00Z");
    const occurredAt = new Date("2026-11-20T00:00:00Z");
    const fact = {
      id: "settlement-fact", projectId: project.id, sourceType: "signed_contract_settlement",
      sourceBusinessId: "signed-1", sourceBusinessCode: "JS-0001", sourceVersion: 1,
      occurredAt, confirmedAt: occurredAt, affiliateBusinessPartyVersionId: "enterprise-v1", affiliateNameSnapshot: "施工单位",
      factKind: "downstream_settlement", operatingLevel: "project", evidenceLevel: "A", direction: "neutral", entryKind: "original",
      numericProtocolVersion: 2, amountCents: null, amountYuan: new Prisma.Decimal("0.0050"), subjectSnapshot: {},
      sourceSnapshot: {
        formalStatus: "confirmed", contractKind: "downstream", relationship: "inside", contractId: "contract-1",
        signedAmountYuan: "-0.0050", numericFacts: { protocolVersion: 2, amountState: "known", amountYuan: "0.0050" },
        operatingNumericFacts: { protocolVersion: 2, cumulativeBeforeYuan: "1.0050", cumulativeAfterYuan: "1.0000", payableDeltaCents: "-1" }
      }
    };
    const impacts = [["confirmed_cost", "0.0050"], ["payable_decrease", "0.0100"]].map(([impactKind, amount]) => ({
      id: impactKind, factId: fact.id, fact, sourceType: fact.sourceType, sourceBusinessId: fact.sourceBusinessId,
      sourceImpactKey: impactKind, impactKind, direction: "decrease", subjectRole: null, subjectKind: null,
      subjectId: null, costCategoryCode: impactKind === "confirmed_cost" ? "material" : null, fundPurpose: null,
      numericProtocolVersion: 2, amountCents: null, amountYuan: new Prisma.Decimal(amount), impactSnapshot: {}
    }));
    const tx = emptyProjectionTx(readAt, [project]);
    tx.operatingFact.findMany.mockResolvedValue([fact]);
    tx.operatingImpactEntry.findMany.mockResolvedValue(impacts);
    const visibility = overviewVisibility([project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["finance_staff"]]]));
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: 1000,
        channelsNotified: []
      })
    };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never, visibility as never, 
      { record: jest.fn() } as never, { confirmPassword: jest.fn() } as never,
      downloadAnomalyMonitor as never
    );
    await expect(service.readProjectInTransaction(tx as never, "finance", { projectId: project.id }))
      .rejects.toThrow("已签结算含不足一分的金额");
    const request = { projectId: project.id, numericProtocolVersion: 2 as const };
    const read = await service.getProjectDetailPage("finance", request);
    expect(read.projection.operating).toMatchObject({ confirmedCostYuan: "-0.0050", payableCents: "-1" });
    expect(read.projection.profitAndLoss).toMatchObject({ currentOperatingProfitYuan: "0.0050" });
    expect(read.items).toEqual([
      expect.objectContaining({ amountYuan: "0.0050", signedImpactYuan: "-0.0050", signedImpactCents: null }),
      expect.objectContaining({ amountYuan: "0.0100", signedImpactYuan: "-0.0100", signedImpactCents: null })
    ]);
    const exported = await service.exportView("finance", { ...request, scopeKind: "project" },
      "current-password", "project_operating_ledger_detail");
    const rows = (await readUtf8Stream(exported.stream)).split("\n").filter(row => row.includes('"JS-0001"'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('"正式成本（四位元）"');
    expect(rows[0]).toContain('"-0.0050"');
    expect(rows[1]).toContain('"-0.0100"');
  });

  it("P0-7e: readProjectInTransaction handles V2 contract_version (known & null), contract_signed_change, contract_economic_review, and contract_work_completion without 400 crash", async () => {
    const readAt = new Date("2026-11-26T02:00:00Z");
    const occurredAt = new Date("2026-11-20T00:00:00Z");
    const baseFact = {
      projectId: project.id,
      sourceVersion: 1,
      occurredAt,
      confirmedAt: occurredAt,
      affiliateBusinessPartyVersionId: "enterprise-v1",
      affiliateNameSnapshot: "施工单位",
      operatingLevel: "project",
      evidenceLevel: "A",
      entryKind: "original",
      numericProtocolVersion: 2,
      amountCents: null,
      subjectSnapshot: {}
    };
    const v2KnownContract = {
      ...baseFact,
      id: "fact-cv-known",
      sourceType: "contract_version",
      sourceBusinessId: "cv-1",
      sourceBusinessCode: "HT-V2-001",
      factKind: "downstream_contract",
      direction: "neutral",
      amountYuan: new Prisma.Decimal("1000.0050"),
      sourceSnapshot: { contractRelationship: "inside" }
    };
    const v2UnknownContract = {
      ...baseFact,
      id: "fact-cv-null",
      sourceType: "contract_version",
      sourceBusinessId: "cv-2",
      sourceBusinessCode: "HT-V2-002",
      factKind: "downstream_contract",
      direction: "neutral",
      amountYuan: null,
      sourceSnapshot: { contractRelationship: "inside" }
    };
    const v2SignedChange = {
      ...baseFact,
      id: "fact-csc",
      sourceType: "contract_signed_change",
      sourceBusinessId: "csc-1",
      sourceBusinessCode: "BC-V2-001",
      factKind: "downstream_contract",
      direction: "neutral",
      amountYuan: new Prisma.Decimal("200.0000"),
      sourceSnapshot: { contractRelationship: "inside" }
    };
    const v2WorkCompletion = {
      ...baseFact,
      id: "fact-cwc",
      sourceType: "contract_work_completion",
      sourceBusinessId: "cwc-1",
      sourceBusinessCode: "LY-V2-001",
      factKind: "downstream_settlement",
      direction: "outflow",
      amountYuan: new Prisma.Decimal("500.0000"),
      sourceSnapshot: { contractRelationship: "inside" }
    };
    const impacts = [
      {
        id: "imp-cv-known", factId: v2KnownContract.id, fact: v2KnownContract,
        sourceType: v2KnownContract.sourceType, sourceBusinessId: v2KnownContract.sourceBusinessId,
        sourceImpactKey: "commit", impactKind: "contract_commitment_reference", direction: "increase",
        subjectRole: null, subjectKind: null, subjectId: null, costCategoryCode: null, fundPurpose: null,
        numericProtocolVersion: 2, amountCents: null, amountYuan: new Prisma.Decimal("1000.0050"), impactSnapshot: {}
      },
      {
        id: "imp-cv-null", factId: v2UnknownContract.id, fact: v2UnknownContract,
        sourceType: v2UnknownContract.sourceType, sourceBusinessId: v2UnknownContract.sourceBusinessId,
        sourceImpactKey: "commit", impactKind: "contract_commitment_reference", direction: "notice",
        subjectRole: null, subjectKind: null, subjectId: null, costCategoryCode: null, fundPurpose: null,
        numericProtocolVersion: 2, amountCents: null, amountYuan: null, impactSnapshot: {}
      },
      {
        id: "imp-csc", factId: v2SignedChange.id, fact: v2SignedChange,
        sourceType: v2SignedChange.sourceType, sourceBusinessId: v2SignedChange.sourceBusinessId,
        sourceImpactKey: "commit", impactKind: "contract_commitment_reference", direction: "increase",
        subjectRole: null, subjectKind: null, subjectId: null, costCategoryCode: null, fundPurpose: null,
        numericProtocolVersion: 2, amountCents: null, amountYuan: new Prisma.Decimal("200.0000"), impactSnapshot: {}
      },
      {
        id: "imp-cwc", factId: v2WorkCompletion.id, fact: v2WorkCompletion,
        sourceType: v2WorkCompletion.sourceType, sourceBusinessId: v2WorkCompletion.sourceBusinessId,
        sourceImpactKey: "cost", impactKind: "confirmed_cost", direction: "increase",
        subjectRole: null, subjectKind: null, subjectId: null, costCategoryCode: "other_project_cost", fundPurpose: null,
        numericProtocolVersion: 2, amountCents: null, amountYuan: new Prisma.Decimal("500.0000"), impactSnapshot: {}
      }
    ];
    const tx = emptyProjectionTx(readAt, [project]);
    tx.operatingFact.findMany.mockImplementation(async (query) =>
      query.where.sourceType ? [] : [v2KnownContract, v2UnknownContract, v2SignedChange, v2WorkCompletion]
    );
    tx.operatingImpactEntry.findMany.mockResolvedValue(impacts);
    const visibility = overviewVisibility([project.id]);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const closed = await service.readProjectInTransaction(tx as never, "finance", { projectId: project.id });
    expect(closed.projection.integrity.moneyComplete).toBe(true);
    expect(closed.projection.operating.confirmedCostCents).toBe("50000");
    // 1000.0050 rounded half-up -> 100001 + 20000 + 0 = 120001
    expect(closed.projection.commitments.contractCommitmentCents).toBe("120001");
  });

  it.each([
    [20_000n, 100_000n, 67_108_864n, false],
    [20_001n, 1n, 1n, true],
    [1n, 100_001n, 1n, true],
    [1n, 1n, 67_108_865n, true]
  ])("enforces request work boundaries through the public service for both accounts %s/%s/%s",
    async (workFactCount, workImpactCount, workBytes, rejected) => {
      for (const actor of ["finance-one", "finance-two"]) {
        const readAt = new Date("2026-09-11T01:02:03Z");
        const tx = emptyProjectionTx(readAt, [project]);
        tx.$queryRaw.mockResolvedValue([{ readAt, workFactCount, workImpactCount, workBytes, targetCount: 0n }]);
        mockNoRefundCandidates(tx);
        const service = new OperatingProjectionService(
          { $transaction: jest.fn((work) => work(tx)) } as never,
          overviewVisibility([project.id]) as never, 
          { record: jest.fn() } as never, { confirmPassword: jest.fn() } as never
        );
        const result = service.getProjectView(actor, { projectId: project.id });
        if (rejected) {
          await expect(result).rejects.toBeInstanceOf(PayloadTooLargeException);
          expect(tx.operatingFact.findMany).not.toHaveBeenCalled();
          expect(tx.operatingImpactEntry.findMany).not.toHaveBeenCalled();
          expect(tx.$queryRaw.mock.calls.some(([query]) =>
            (query as { strings: readonly string[] }).strings.join(" ").includes('AS "maxSnapshotBytes"')
          )).toBe(false);
        } else await expect(result).resolves.toBeDefined();
      }
    });

  it.each([
    ["finance_staff", true],
    ["finance_director", true],
    ["project_manager", false]
  ])("returns a server-derived detail export capability for %s", async (
    roleKey,
    expected
  ) => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    const visibility = overviewVisibility([project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([[project.id, [roleKey]]])
    );
    const additional = jest.fn().mockResolvedValue({ marker: "same-snapshot" });
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.readProjectCompatibilitySnapshot(
      "user-1",
      { projectId: project.id },
      additional
    )).resolves.toEqual(expect.objectContaining({
      additional: { marker: "same-snapshot" },
      canExportDetail: expected
    }));
    expect(additional).toHaveBeenCalledWith(tx, [project.id], expect.objectContaining({ numericProtocolVersion: 2 }));
  });

  it("limits per-actor concurrent and minute-rate projection reads", () => {
    const limiter = new OperatingProjectionReadLimiter(2, 3);
    const releaseFirst = limiter.acquire("user-1", 60_000);
    const releaseSecond = limiter.acquire("user-1", 60_000);

    expect(() => limiter.acquire("user-1", 60_000)).toThrow(HttpException);
    releaseFirst();
    const releaseThird = limiter.acquire("user-1", 60_000);
    releaseSecond();
    releaseThird();
    expect(() => limiter.acquire("user-1", 60_000)).toThrow(HttpException);

    expect(() => limiter.acquire("user-1", 120_001)).not.toThrow();
  });

  it.each([
    ["malformed", "not-an-encrypted-cursor"],
    ["overlong", "x".repeat(2_049)]
  ])("acquires and releases one actor slot before rejecting a %s detail cursor", async (
    _label,
    cursor
  ) => {
    const prisma = { $transaction: jest.fn() };
    const release = jest.fn();
    const acquire = jest.fn().mockReturnValue(release);
    const service = new OperatingProjectionService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never
    );
    (service as unknown as { readLimiter: { acquire: typeof acquire } }).readLimiter = { acquire };

    await expect(service.getProjectDetailPage("user-1", {
      projectId: "project-1",
      cursor
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("charges exactly one actor slot for both first and continuation detail entry paths", async () => {
    const service = new OperatingProjectionService(
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const release = jest.fn();
    const acquire = jest.fn().mockReturnValue(release);
    const readDetail = jest.spyOn(
      service as unknown as {
        readDetailPageWithAcquiredSlot: (
          actorUserId: string,
          input: Record<string, unknown>
        ) => Promise<unknown>;
      },
      "readDetailPageWithAcquiredSlot"
    ).mockResolvedValue({ items: [] });
    (service as unknown as { readLimiter: { acquire: typeof acquire } }).readLimiter = { acquire };

    await service.getProjectDetailPage("user-1", { projectId: "project-1" });
    await service.getProjectDetailPage("user-1", {
      projectId: "project-1",
      cursor: "continuation-cursor"
    });

    expect(readDetail).toHaveBeenCalledTimes(2);
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("uses a narrow detail select and omits fact snapshots when no subject filter needs them", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      {
        visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue([project.id]),
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([[project.id, ["finance_staff"]]])
        )
      } as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await service.getProjectDetailPage("user-1", { projectId: project.id });

    const detailQuery = tx.operatingImpactEntry.findMany.mock.calls
      .map(([query]) => query)
      .find((query) => query.select?.fact?.select);
    expect(detailQuery?.select.fact.select).toEqual(expect.objectContaining({
      sourceBusinessCode: true,
      occurredAt: true,
      evidenceLevel: true
    }));
    expect(detailQuery?.select.fact.select).not.toHaveProperty("sourceSnapshot");
    expect(detailQuery?.select.fact.select).not.toHaveProperty("subjectSnapshot");
    expect(detailQuery?.select).not.toHaveProperty("impactSnapshot");
    expect(detailQuery?.select).not.toHaveProperty("description");
  });

  it.each([
    {
      scenario: "明确两来源匹配",
      mixedHistory: true,
      repeatSigned: false,
      expectedCodes: ["SETTLEMENT-B", "SETTLEMENT-A"],
      amount: "200",
      suppressed: 1
    },
    {
      scenario: "同一来源重复编号及负向冲减",
      mixedHistory: false,
      repeatSigned: true,
      expectedCodes: ["SIGNED-CORRECTION", "SIGNED-REPEAT", "SIGNED-DUPLICATE", "SETTLEMENT-B"],
      amount: "250",
      suppressed: 0
    },
    {
      scenario: "多来源且存在多笔同编号结算",
      mixedHistory: true,
      repeatSigned: true,
      expectedCodes: ["SIGNED-CORRECTION", "SIGNED-REPEAT", "SIGNED-DUPLICATE", "SETTLEMENT-B", "SETTLEMENT-A"],
      amount: null,
      suppressed: 0
    }
  ])("明细分页和导出保留经营结算记录：$scenario", async ({
    mixedHistory, repeatSigned, expectedCodes, amount, suppressed
  }) => {
    const tx = emptyProjectionTx(new Date("2026-09-11T01:02:03Z"), [project]);
    const settlement = {
      id: "fact-a", projectId: project.id, sourceType: "settlement",
      sourceBusinessId: "settlement-a", sourceBusinessCode: "SETTLEMENT-A", sourceVersion: 1,
      occurredAt: new Date("2026-09-01"), confirmedAt: new Date("2026-09-01"),
      factKind: "downstream_settlement", operatingLevel: "project", evidenceLevel: "A",
      amountCents: 100n, numericProtocolVersion: 1, direction: "neutral", entryKind: "original",
      sourceSnapshot: { contractVersionId: "contract-v1", periodLabel: "第1期" }, subjectSnapshot: {}
    };
    const otherPeriod = {
      ...settlement,
      id: "fact-b", sourceBusinessId: "settlement-b", sourceBusinessCode: "SETTLEMENT-B",
      occurredAt: new Date("2026-09-03"), confirmedAt: new Date("2026-09-03"),
      sourceSnapshot: { contractVersionId: "contract-v1", periodLabel: "第2期" }
    };
    const duplicate = {
      ...settlement,
      id: "fact-c", sourceType: "signed_contract_settlement",
      sourceBusinessId: "signed-settlement-c", sourceBusinessCode: "SIGNED-DUPLICATE",
      occurredAt: new Date("2026-09-05"), confirmedAt: new Date("2026-09-05"),
      sourceSnapshot: { contractVersionId: "contract-v1", contractKind: "downstream", settlementNumber: "第１期" }
    };
    const repeated = {
      ...duplicate, id: "fact-d", sourceBusinessId: "signed-settlement-d",
      sourceBusinessCode: "SIGNED-REPEAT",
      occurredAt: new Date("2026-09-06"), confirmedAt: new Date("2026-09-06")
    };
    const correction = {
      ...duplicate, id: "fact-e", sourceBusinessId: "signed-settlement-e",
      sourceBusinessCode: "SIGNED-CORRECTION", amountCents: 50n,
      occurredAt: new Date("2026-09-07"), confirmedAt: new Date("2026-09-07")
    };
    const facts = [
      ...(mixedHistory ? [settlement] : []), otherPeriod, duplicate,
      ...(repeatSigned ? [repeated, correction] : [])
    ];
    const ambiguous = mixedHistory && repeatSigned;
    // Fill the first fact page so its apparent match precedes the two later signed facts.
    const olderPageRows = ambiguous ? Array.from({ length: 497 }, (_, index) => ({
      ...duplicate,
      id: `fact-c-filler-${String(index).padStart(3, "0")}`,
      sourceBusinessId: `signed-settlement-filler-${index}`,
      sourceSnapshot: { ...duplicate.sourceSnapshot, settlementNumber: `其他期次-${index}` }
    })) : [];
    const aggregateRows = [...facts, ...olderPageRows].sort((left, right) => left.id.localeCompare(right.id));
    const impacts = facts.map((fact) => ({
      id: `impact-${fact.id}`, factId: fact.id, fact, impactKind: "confirmed_cost",
      amountCents: fact.amountCents, numericProtocolVersion: 1, direction: fact.id === correction.id ? "decrease" : "increase",
      subjectKind: null, subjectId: null, costCategoryCode: "material", fundPurpose: null
    }));
    tx.operatingFact.findMany.mockImplementation(async (query) => {
      const eligible = query.where.sourceType
        ? aggregateRows.filter((row) => query.where.sourceType.in.includes(row.sourceType))
        : aggregateRows;
      const first = eligible.findIndex(({ id }) => id === query.cursor?.id) + 1;
      return eligible.slice(first, first + query.take);
    });
    tx.operatingImpactEntry.findMany.mockImplementation(async (query) => {
      if (!query.select?.fact) return impacts.filter(({ factId }) => query.where.factId.in.includes(factId));
      const detailOrder = [...impacts].reverse();
      const cursorImpactId = query.where.OR?.[1].id.gt;
      return detailOrder.slice(detailOrder.findIndex(({ id }) => id === cursorImpactId) + 1);
    });
    const visibility = overviewVisibility([project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["finance_staff"]]]));
    const audit = { record: jest.fn() };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never, visibility as never, audit as never, { confirmPassword: jest.fn() } as never
    );

    const request = { projectId: project.id, pageSize: 1 };
    const first = await service.getProjectDetailPage("finance", request);
    expect(first.projection.operating.confirmedCostCents).toBe(amount);
    expect(first.projection.integrity.moneyComplete).toBe(!ambiguous);
    if (ambiguous) {
      expect(first.projection.integrity.notices).toEqual(expect.arrayContaining([
        expect.stringContaining("无法确定对应关系")
      ]));
      expect(first.projection.distribution.currentDistributableProfitCents).toBeNull();
    }
    expect(first.projection.asOf.crossSourceDedupedFactCount).toBe(suppressed);
    const pagedCodes = first.items.map((item) => item.sourceBusinessCode);
    if (repeatSigned) {
      expect(first.items[0]).toMatchObject({ sourceBusinessCode: "SIGNED-CORRECTION", signedImpactCents: "-50" });
    }
    let cursor = first.page.nextCursor;
    for (const expectedCode of expectedCodes.slice(1)) {
      expect(cursor).toEqual(expect.any(String));
      const page = await service.getProjectDetailPage("finance", { ...request, cursor: cursor! });
      expect(page.items.map((item) => item.sourceBusinessCode)).toEqual([expectedCode]);
      pagedCodes.push(...page.items.map((item) => item.sourceBusinessCode));
      cursor = page.page.nextCursor;
    }
    expect(pagedCodes).toEqual(expectedCodes);
    if (cursor) {
      const terminalPage = await service.getProjectDetailPage("finance", { ...request, cursor });
      expect(terminalPage.items).toEqual([]);
      expect(terminalPage.page.nextCursor).toBeNull();
    }

    const exported = await service.exportView("finance", { scopeKind: "project", projectId: project.id },
      "current-password", "project_operating_ledger_detail");
    const csv = await readUtf8Stream(exported.stream);
    for (const row of facts) {
      if (expectedCodes.includes(row.sourceBusinessCode)) expect(csv).toContain(`"${row.sourceBusinessCode}"`);
      else expect(csv).not.toContain(`"${row.sourceBusinessCode}"`);
    }
    if (repeatSigned) {
      const correctionRow = csv.split("\n").find((line) => line.includes('"SIGNED-CORRECTION"'));
      expect(correctionRow).toContain(`"-0.50"`);
    }
    const pendingSettlementRows = csv.split("\n").filter(line => line.includes("同一期次多来源结算待核对"));
    expect(pendingSettlementRows).toHaveLength(ambiguous ? 4 : 0);
    expect(pendingSettlementRows.every(line => !line.includes('"SETTLEMENT-B"'))).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: "operating_projection.export", metadata: expect.objectContaining({ rowCount: expectedCodes.length })
    }));
  });

  it("fails a subject-filtered detail page on snapshot bytes before ORM materialization", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    tx.$queryRaw.mockImplementation(async (query) => {
      const sql = (query as { strings?: readonly string[] }).strings?.join(" ") ?? "";
      if (sql.includes("CURRENT_TIMESTAMP")) return [{ readAt }];
      if (sql.includes('AS "workFactCount"')) return [{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }];
      if (sql.includes('SUM(candidate."snapshotBytes")')) {
        return [{ snapshotBytes: BigInt(8 * 1024 * 1024 + 1) }];
      }
      return [{ replacementCount: 0n, snapshotBytes: 0n, maxSnapshotBytes: 0n }];
    });
    mockNoRefundCandidates(tx);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      {
        visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue([project.id]),
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
          new Map([[project.id, ["finance_director"]]])
        )
      } as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getProjectDetailPage("user-1", {
      projectId: project.id,
      counterpartyId: "owner-1"
    })).rejects.toMatchObject({ status: 413,
      message: "经营汇总核验数据量超出安全上限，请收窄项目或主体筛选" });
    expect(tx.$queryRaw.mock.calls.some(([query]) =>
      (query as { strings: readonly string[] }).strings.join(" ").includes('SUM(candidate."snapshotBytes")')
    )).toBe(true);
    expect(tx.operatingImpactEntry.findMany.mock.calls.some(
      ([query]) => Boolean(query.select?.fact?.select)
    )).toBe(false);
  });

  it("maps only a confirmed #280 frozen counterparty coordinate into projection subjects", () => {
    expect(projectionFactSubjectReferences({
      sourceType: "project_fund_dispute_entry",
      sourceSnapshot: {
        schema: "project_fund_dispute_entry/V1",
        entryId: "dispute-entry-1",
        counterpartyKind: "owner",
        counterpartyId: "owner-1",
        counterpartyNameSnapshot: "业主甲"
      },
      subjectSnapshot: {},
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
      sourceBusinessId: "dispute-entry-1",
    })).toContainEqual({ kind: "counterparty", id: "owner-1" });

    expect(projectionFactSubjectReferences({
      sourceType: "owner_settlement",
      sourceSnapshot: {
        schema: "project_fund_dispute_entry/V1",
        entryId: "dispute-entry-1",
        counterpartyKind: "owner",
        counterpartyId: "forged-owner"
      },
      subjectSnapshot: {},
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
      sourceBusinessId: "dispute-entry-1",
    })).not.toContainEqual({ kind: "counterparty", id: "forged-owner" });
  });

  it("uses one repeatable-read read-only snapshot for historical cutoff queries", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }]),
      project: { findMany: jest.fn().mockResolvedValue([project]) },
      projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry:{findMany:jest.fn().mockResolvedValue([])},registeredOperationalPayment:{findMany:jest.fn().mockResolvedValue([])},companyTransfer:{findMany:jest.fn().mockResolvedValue([])},companyTransferEvent:{findMany:jest.fn().mockResolvedValue([])},
    projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      operatingImpactEntry: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (work, options) => {
        expect(options).toEqual({
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
          maxWait: 5_000,
          timeout: 30_000
        });
        return work(tx);
      })
    };
    const visibility = overviewVisibility(["project-1"]);
    mockNoRefundCandidates(tx);
    const service = new OperatingProjectionService(
      prisma as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const result = await service.getProjectView("user-1", {
      projectId: "project-1",
      asOf: "2026-09-05"
    });

    expect(tx.$executeRawUnsafe).toHaveBeenCalledWith("SET TRANSACTION READ ONLY");
    expect(visibility.visibleRequestedProjectIdsInTransaction).toHaveBeenCalledWith(
      tx,
      "user-1",
      ["project-1"]
    );
    expect(result.scope).toEqual({ label: "单项目口径", projectCount: 1 });
    expect(result.restrictions.openPendingReconciliationGrossCents).toBe("0");
    expect(result.profitAndLoss.estimatedClearingExpenseCents).toBe("0");
    expect(result).not.toHaveProperty("details");
    expect(result).not.toHaveProperty("sourceDrilldown");
  });

  it("rejects a multi-project overview unless the actor has an overview role in every project", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const projects = [
      project,
      { id: "project-2", code: "XM-002", name: "二号项目" }
    ];
    const tx = emptyProjectionTx(readAt, projects);
    const visibility = {
      visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue(projects.map((item) => item.id)),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([
        ["project-1", ["project_manager"]],
        ["project-2", ["employee"]]
      ]))
    };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getAsOfView("user-1", {
      scopeKind: "projects",
      projectIds: projects.map((item) => item.id)
    })).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.operatingFact.findMany).not.toHaveBeenCalled();
  });

  it("rejects a project outside the actor's existing visibility scope", async () => {
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([{ readAt: new Date("2026-09-11T01:02:03.000Z") }])
    };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      { visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue([]) } as never,
      {} as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getProjectView("user-1", { projectId: "project-1" }))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rechecks the finance-only detail permission on cursor pages and direct export calls", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    const visibility = {
      visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue([project.id]),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([[project.id, ["super_admin"]]])
      )
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      auth as never
    );
    const scope = {
      kind: "project" as const,
      projectId: project.id,
      projectIds: [project.id],
      filters: {}
    };
    const cursor = (service as unknown as {
      detailCursor: { issue: (claims: Record<string, unknown>) => string };
    }).detailCursor.issue({
      actorUserId: "user-1",
      requestedAsOf: null,
      requestScope: scope,
      scope,
      projectionContextFingerprint: "a".repeat(64),
      readAt: readAt.toISOString(),
      cutoffAt: readAt.toISOString(),
      pageSize: 50,
      position: { phase: "done" }
    });

    await expect(service.getProjectDetailPage("user-1", {
      projectId: project.id,
      cursor
    })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.exportView("user-1", {
      scopeKind: "project",
      projectId: project.id
    }, "current-password", "project_operating_ledger_detail"))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(auth.confirmPassword).toHaveBeenCalled();
  });

  it("resolves a company entity filter across its frozen company-version subjects", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const fact = {
      id: "fact-1",
      projectId: "project-1",
      sourceType: "payment_execution",
      sourceBusinessId: "payment-1",
      sourceVersion: 1,
      sourceBusinessCode: "FK-001",
      occurredAt: new Date("2026-09-10T01:00:00.000Z"),
      confirmedAt: new Date("2026-09-10T02:00:00.000Z"),
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null,
      factKind: "downstream_payment",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 50n,
      direction: "outflow",
      sourceSnapshot: {},
      entryKind: "original",
      adjustsFactId: null,
      subjectSnapshot: {},
      debtorSubjectKind: null,
      debtorSubjectId: null,
      creditorSubjectKind: null,
      creditorSubjectId: null,
      approvedPayerSubjectKind: null,
      approvedPayerSubjectId: null,
      actualPayerSubjectKind: "participating_company",
      actualPayerSubjectId: "company-version-1",
      payeeSubjectKind: null,
      payeeSubjectId: null,
      costBearingCompanySubjectKind: null,
      costBearingCompanySubjectId: null,
      impacts: [{
        id: "impact-1",
        impactKind: "company_project_funds_decrease",
        amountCents: 50n,
        direction: "decrease",
        subjectRole: "actual_payer",
        subjectKind: "participating_company",
        subjectId: "company-version-1",
        costCategoryCode: null,
        fundPurpose: null,
        description: "公司项目资金减少"
      }]
    };
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }])
        .mockResolvedValueOnce([{ projectId: "project-1" }])
        .mockResolvedValueOnce([{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }])
        .mockResolvedValueOnce([{
          replacementCount: 0n,
          snapshotBytes: 0n,
          maxSnapshotBytes: 0n
        }]).mockResolvedValue([{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }]),
      interEntityRelationshipEntry:{findMany:jest.fn().mockResolvedValue([])},registeredOperationalPayment:{findMany:jest.fn().mockResolvedValue([])},companyTransfer:{findMany:jest.fn().mockResolvedValue([])},companyTransferEvent:{findMany:jest.fn().mockResolvedValue([])},
    projectParticipatingCompany: {
        findMany: jest.fn().mockResolvedValue([{
          projectId: "project-1",
          companyEntityId: "company-entity-1",
          companyEntityVersionId: "company-version-1"
        }])
      },
      projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      companyEntityVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "company-version-1" }])
      },
      project: { findMany: jest.fn().mockResolvedValue([project]) },
      operatingFact: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([fact])
      },
      operatingImpactEntry: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([{
          ...fact.impacts[0],
          factId: fact.id,
          projectId: fact.projectId,
          sourceType: fact.sourceType,
          sourceBusinessId: fact.sourceBusinessId,
          sourceImpactKey: "company-project-funds-decrease",
          idempotencyKey: "impact-1",
          impactSnapshot: {},
          paymentExecutionId: null,
          fundExecutionId: null,
          fundExecutionCaseId: null,
          executionAllocationLineId: null,
          createdAt: new Date("2026-09-10T02:00:00.000Z")
        }])
      },
      clearingCase: { findMany: jest.fn().mockResolvedValue([]) }
    };
    mockNoRefundCandidates(tx);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility(["project-1"]) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const result = await service.getCompanyView("user-1", {
      companyEntityId: "company-entity-1"
    });

    expect(tx.companyEntityVersion.findMany).toHaveBeenCalledWith({
      where: {
        companyEntityId: "company-entity-1",
        createdAt: { lte: readAt }
      },
      select: {
        id: true,
        name: true,
        unifiedSocialCreditCode: true,
        isActive: true,
        action: true,
        createdAt: true
      },
      orderBy: { id: "asc" },
      take: 20_001
    });
    const historicalParticipantRead = tx.projectParticipatingCompany.findMany.mock.calls
      .map(([query]) => query)
      .find((query) => query.select?.id === true);
    expect(historicalParticipantRead?.where).toEqual({
      projectId: { in: ["project-1"] },
      createdAt: { lte: readAt }
    });
    expect(result.scope).toEqual({ label: "公司归属口径", projectCount: 1 });
    expect(result.sources).toEqual([
      expect.objectContaining({ sourceTypeLabel: "合同付款执行" })
    ]);
    expect(result).not.toHaveProperty("details");
    expect(result).not.toHaveProperty("sourceDrilldown");
  });

  it("reads more than one project batch without turning the batch size into a business cap", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const projectIds = Array.from({ length: 101 }, (_, index) => `project-${index + 1}`);
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }]),
      project: {
        findMany: jest.fn().mockImplementation(async ({ where }) =>
          (where.id.in as string[]).map((id) => ({ id, code: id, name: id }))
        )
      },
      projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry:{findMany:jest.fn().mockResolvedValue([])},registeredOperationalPayment:{findMany:jest.fn().mockResolvedValue([])},companyTransfer:{findMany:jest.fn().mockResolvedValue([])},companyTransferEvent:{findMany:jest.fn().mockResolvedValue([])},
    projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: {
        count: jest.fn(),
        findMany: jest.fn().mockResolvedValue([])
      },
      operatingImpactEntry: {
        count: jest.fn(),
        findMany: jest.fn().mockResolvedValue([])
      },
      clearingCase: { findMany: jest.fn().mockResolvedValue([]) }
    };
    mockNoRefundCandidates(tx);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility(projectIds) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getAsOfView("user-1", {
      scopeKind: "projects",
      projectIds
    })).resolves.toEqual(expect.objectContaining({
      scope: { label: "多项目汇总口径", projectCount: 101 }
    }));
    expect(tx.project.findMany).toHaveBeenCalledTimes(3); // Two scoped batches plus transfer project labels.
    expect(tx.operatingFact.findMany.mock.calls.filter(([query]) => !query.select)).toHaveLength(2);
  });

  it("resolves company membership across internal project batches", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const visibleProjectIds = Array.from(
      { length: 101 },
      (_, index) => `project-${index + 1}`
    );
    const projectParticipatingCompany = {
      findMany: jest.fn().mockResolvedValue([{
        projectId: "project-1",
        companyEntityId: "company-1",
        companyEntityVersionId: "company-v1"
      }])
    };
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }])
        .mockResolvedValueOnce([{ projectId: "project-1" }])
        .mockResolvedValueOnce([{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }])
        .mockResolvedValueOnce([{
          replacementCount: 0n,
          snapshotBytes: 0n,
          maxSnapshotBytes: 0n
        }]).mockResolvedValue([{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }]),
      interEntityRelationshipEntry:{findMany:jest.fn().mockResolvedValue([])},registeredOperationalPayment:{findMany:jest.fn().mockResolvedValue([])},companyTransfer:{findMany:jest.fn().mockResolvedValue([])},companyTransferEvent:{findMany:jest.fn().mockResolvedValue([])},
      projectParticipatingCompany,
      projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      companyEntityVersion: { findMany: jest.fn().mockResolvedValue([{ id: "company-v1" }]) },
      project: { findMany: jest.fn().mockResolvedValue([project]) },
      operatingFact: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      operatingImpactEntry: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      clearingCase: { findMany: jest.fn().mockResolvedValue([]) }
    };
    mockNoRefundCandidates(tx);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility(visibleProjectIds) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getCompanyView("user-1", {
      companyEntityId: "company-1"
    })).resolves.toEqual(expect.objectContaining({
      scope: { label: "公司归属口径", projectCount: 1 }
    }));
    const companyScopeSql = (
      tx.$queryRaw.mock.calls[1]?.[0] as { strings?: readonly string[] }
    ).strings?.join(" ") ?? "";
    expect(companyScopeSql).toContain('INNER JOIN "Project" project');
    expect(companyScopeSql).toContain('project."isActive" = TRUE');
    expect(companyScopeSql).toContain('ORDER BY candidate."projectId" ASC');
    expect(companyScopeSql).toContain('LIMIT');
  });

  it("resolves a small company before applying the global project visibility budget", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    tx.$queryRaw
      .mockResolvedValueOnce([{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }])
      .mockResolvedValueOnce([{ projectId: project.id }])
      .mockResolvedValueOnce([{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }])
      .mockResolvedValueOnce([{
        replacementCount: 0n,
        snapshotBytes: 0n,
        maxSnapshotBytes: 0n
      }]);
    const visibility = {
      visibleProjectIdsWithinBudgetInTransaction: jest.fn()
        .mockRejectedValue(new Error("global visibility must not be enumerated")),
      visibleRequestedProjectIdsInTransaction: jest.fn()
        .mockResolvedValue([project.id]),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([[project.id, ["project_manager"]]])
      )
    };
    mockNoRefundCandidates(tx);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getCompanyView("user-1", {
      companyEntityId: "company-1"
    })).resolves.toEqual(expect.objectContaining({
      scope: { label: "公司归属口径", projectCount: 1 }
    }));
    expect(visibility.visibleProjectIdsWithinBudgetInTransaction).not.toHaveBeenCalled();
    expect(visibility.visibleRequestedProjectIdsInTransaction).toHaveBeenCalledWith(
      tx,
      "user-1",
      [project.id]
    );
    const queries = tx.$queryRaw.mock.calls.map(([query]) => query as { strings: readonly string[]; values: unknown[] });
    const refundCandidateQueries = queries.filter((query) => {
      const sql = query.strings.join(" ");
      return !sql.includes('FROM "ProjectParticipatingCompany" AS membership') && (sql.includes('FROM "PaymentExecutionRefund" refund') || sql.includes('jg_find_payment_projection_correction_executions_v1') || sql.includes('"sourceSnapshot" #>>'));
    });
    expect(refundCandidateQueries).toHaveLength(3);
    expect(refundCandidateQueries.every((query) => query.values.includes(project.id))).toBe(true);
    const watermarkQueries = queries.filter((query) =>
      query.strings.join(" ").includes('AS "watermarkSchema"')
    );
    expect(watermarkQueries).toHaveLength(1);
    expect(
      queries.filter(
        (query) => !refundCandidateQueries.includes(query) && !watermarkQueries.includes(query)
      )
    ).toHaveLength(4);
    expect(tx.paymentExecutionCorrection.findMany).not.toHaveBeenCalled();
  });

  it("keeps company scope resolution constant-time with 500 active and many inactive projects", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const activeProjects = Array.from({ length: 500 }, (_, index) => ({
      projectId: `company-project-${String(index).padStart(3, "0")}`
    }));
    const tx = emptyProjectionTx(readAt, []);
    tx.$queryRaw
      .mockResolvedValueOnce([{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }])
      .mockResolvedValueOnce(activeProjects);
    const visibility = overviewVisibility([]);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getCompanyView("user-1", {
      companyEntityId: "company-1"
    })).resolves.toEqual(expect.objectContaining({
      scope: { label: "公司归属口径", projectCount: 0 }
    }));
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    const companyScopeSql = (
      tx.$queryRaw.mock.calls[1]?.[0] as { strings?: readonly string[] }
    ).strings?.join(" ") ?? "";
    expect(companyScopeSql).toContain('INNER JOIN "Project" project');
    expect(companyScopeSql).toContain('project."isActive" = TRUE');
    expect(companyScopeSql).toContain('LIMIT');
  });

  it("fails closed when the target company itself exceeds the project budget", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const companyProjects = Array.from({ length: 501 }, (_, index) => ({
      id: `company-project-${index}`,
      projectId: `company-project-${index}`
    }));
    const tx = emptyProjectionTx(readAt, []);
    tx.$queryRaw
      .mockResolvedValueOnce([{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }])
      .mockResolvedValueOnce(companyProjects.map(({ projectId }) => ({ projectId })));
    const visibility = overviewVisibility([]);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getCompanyView("user-1", {
      companyEntityId: "company-1"
    })).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(visibility.visibleRequestedProjectIdsInTransaction).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.operatingFact.findMany).not.toHaveBeenCalled();
  });

  it("fails closed before an all-visible funds snapshot exceeds the project budget", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const visibleProjects = Array.from({ length: 1_001 }, (_, index) => ({
      id: `project-${index + 1}`,
      code: `XM-${index + 1}`,
      name: `项目${index + 1}`
    }));
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }]),
      project: {
        findMany: jest.fn().mockImplementation(async ({ where }) =>
          visibleProjects.filter((item) => (where.id.in as string[]).includes(item.id))
        )
      },
      projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry:{findMany:jest.fn().mockResolvedValue([])},registeredOperationalPayment:{findMany:jest.fn().mockResolvedValue([])},companyTransfer:{findMany:jest.fn().mockResolvedValue([])},companyTransferEvent:{findMany:jest.fn().mockResolvedValue([])},
    projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      operatingImpactEntry: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      clearingCase: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      {
        visibleProjectIdsWithinBudgetInTransaction: jest.fn().mockResolvedValue(
          visibleProjects.map((item) => item.id)
        )
      } as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.readFundsCompatibilitySnapshot(
      "user-1",
      {},
      async (_tx, projectIds) => projectIds.length
    )).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(tx.project.findMany).not.toHaveBeenCalled();
  });

  it("preflights the full subject-only restriction integrity set before loading facts", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    const queryOrder: string[] = [];
    tx.$queryRaw.mockImplementation(async (query: Prisma.Sql) => {
      const sql = query.strings.join(" ");
      if (sql.includes("CURRENT_TIMESTAMP")) {
        queryOrder.push("clock");
        return [{ readAt }];
      }
      if (sql.includes('AS "workFactCount"')) {
        queryOrder.push("work");
        return [{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }];
      }
      if (!sql.includes('AS "maxSnapshotBytes"')) throw new Error("Unexpected preflight query");
      queryOrder.push("restriction");
      return [{
        replacementCount: 40_001n,
        snapshotBytes: 1n,
        maxSnapshotBytes: 1
      }];
    });
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility([project.id]) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getProjectView("user-1", {
      projectId: project.id,
      sourceType: "owner_settlement",
      costCategoryCode: "other_project_cost"
    }))
      .rejects.toMatchObject({ status: 413, message: "经营汇总核验数据量超出安全上限，请收窄项目或主体筛选" });
    expect(queryOrder).toEqual(["clock", "work", "restriction"]);
    expect(tx.operatingFact.findMany).not.toHaveBeenCalled();
    expect(tx.operatingImpactEntry.findMany).not.toHaveBeenCalled();
    const preflightSql = (
      tx.$queryRaw.mock.calls[2]?.[0] as { strings?: readonly string[] }
    ).strings?.join(" ") ?? "";
    expect(preflightSql).toContain('AS "maxSnapshotBytes"');
    expect(preflightSql).toContain('"ProjectNecessaryExpenseReserveReplacement"');
    expect(preflightSql).toContain('"ProjectFundDisputeReplacement"');
    expect(preflightSql).toContain("pg_column_size");
    expect(preflightSql).toContain("octet_length");
  });

  it("fails closed when selected restriction snapshots exceed the byte budget", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    const queryOrder: string[] = [];
    tx.$queryRaw.mockImplementation(async (query: Prisma.Sql) => {
      const sql = query.strings.join(" ");
      if (sql.includes("CURRENT_TIMESTAMP")) {
        queryOrder.push("clock");
        return [{ readAt }];
      }
      if (sql.includes('AS "workFactCount"')) {
        queryOrder.push("work");
        return [{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }];
      }
      if (!sql.includes('AS "maxSnapshotBytes"')) throw new Error("Unexpected preflight query");
      queryOrder.push("restriction");
      return [{
        replacementCount: 1n,
        snapshotBytes: BigInt(8 * 1024 * 1024 + 1),
        maxSnapshotBytes: 1024
      }];
    });
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility([project.id]) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getProjectView("user-1", {
      projectId: project.id,
      counterpartyId: "counterparty-1"
    }))
      .rejects.toMatchObject({ status: 413, message: "经营汇总核验数据量超出安全上限，请收窄项目或主体筛选" });
    expect(queryOrder).toEqual(["clock", "work", "restriction"]);
    expect(tx.operatingFact.findMany).not.toHaveBeenCalled();
    expect(tx.operatingImpactEntry.findMany).not.toHaveBeenCalled();
    const preflightSql = (
      tx.$queryRaw.mock.calls[2]?.[0] as { strings?: readonly string[] }
    ).strings?.join(" ") ?? "";
    expect(preflightSql).toContain('AS "maxSnapshotBytes"');
    expect(preflightSql).toContain('fact."debtorSubjectKind"');
    expect(preflightSql).toContain("OR EXISTS");
  });

  it("reads 10,001 facts across internal pages below the request work cap", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const storedFact = (index: number) => ({
      id: `fact-${String(index).padStart(5, "0")}`,
      projectId: "project-1",
      sourceType: "owner_settlement",
      sourceBusinessId: `source-${index}`,
      sourceVersion: 1,
      sourceBusinessCode: `YS-${index}`,
      occurredAt: new Date("2026-09-10T01:00:00.000Z"),
      confirmedAt: new Date("2026-09-10T02:00:00.000Z"),
      affiliateBusinessPartyVersionId: "enterprise-v1",
      affiliateNameSnapshot: "施工企业甲",
      factKind: "owner_settlement",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 1n,
      direction: "neutral",
      sourceSnapshot: {},
      entryKind: "original",
      adjustsFactId: null,
      subjectSnapshot: {},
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
      costBearingCompanySubjectId: null
    });
    const rows = Array.from({ length: 10_001 }, (_, index) => storedFact(index));
    const findMany = jest.fn().mockImplementation(async (query) => {
      if (query.where.sourceType) return [];
      const first = rows.findIndex(({ id }) => id === query.cursor?.id) + 1;
      return rows.slice(first, first + query.take);
    });
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([{ readAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }]),
      project: { findMany: jest.fn().mockResolvedValue([project]) },
      projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry:{findMany:jest.fn().mockResolvedValue([])},registeredOperationalPayment:{findMany:jest.fn().mockResolvedValue([])},companyTransfer:{findMany:jest.fn().mockResolvedValue([])},companyTransferEvent:{findMany:jest.fn().mockResolvedValue([])},
    projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: {
        count: jest.fn().mockResolvedValue(10_001),
        findMany
      },
      operatingImpactEntry: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      clearingCase: { findMany: jest.fn().mockResolvedValue([]) }
    };
    mockNoRefundCandidates(tx);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility(["project-1"]) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getProjectView("user-1", { projectId: "project-1" }))
      .resolves.toEqual(expect.objectContaining({
        evidence: expect.objectContaining({
          A: { factCount: 10_001, amountCents: "10001" }
        })
      }));
    expect(tx.operatingFact.count).not.toHaveBeenCalled();
    expect(tx.operatingImpactEntry.count).not.toHaveBeenCalled();
    expect(findMany.mock.calls.filter(([query]) => !query.select)).toHaveLength(21);
  });

  it("does not let a narrowed holder filter bypass the total aggregate work budget", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    tx.$queryRaw.mockResolvedValue([{ readAt, workFactCount: 20_001n,
      workImpactCount: 0n, workBytes: 0n, targetCount: 0n }]);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility(["project-1"]) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );
    await expect(service.getProjectView("user-1", {
      projectId: "project-1", constructionEnterpriseId: "enterprise-selected"
    })).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(tx.operatingFact.findMany).not.toHaveBeenCalled();
    expect(tx.operatingImpactEntry.findMany).not.toHaveBeenCalled();
  });

  it("reads 50,001 impacts across internal pages below the request work cap", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const fact = {
      id: "fact-impact-pages",
      projectId: "project-1",
      sourceType: "owner_settlement",
      sourceBusinessId: "source-impact-pages",
      sourceVersion: 1,
      sourceBusinessCode: "YS-IMPACT-PAGES",
      occurredAt: new Date("2026-09-10T01:00:00.000Z"),
      confirmedAt: new Date("2026-09-10T02:00:00.000Z"),
      affiliateBusinessPartyVersionId: "enterprise-v1",
      affiliateNameSnapshot: "施工企业甲",
      factKind: "owner_settlement",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 1n,
      direction: "inflow",
      sourceSnapshot: {},
      entryKind: "original",
      adjustsFactId: null,
      subjectSnapshot: {},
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
      costBearingCompanySubjectId: null
    };
    const impact = {
      id: "impact-shared",
      factId: fact.id,
      projectId: fact.projectId,
      sourceType: fact.sourceType,
      sourceBusinessId: fact.sourceBusinessId,
      sourceImpactKey: "income",
      idempotencyKey: "impact-shared",
      impactKind: "confirmed_income",
      amountCents: 1n,
      direction: "increase",
      subjectRole: null,
      subjectKind: null,
      subjectId: null,
      costCategoryCode: null,
      fundPurpose: null,
      description: "确认收入",
      impactSnapshot: {},
      paymentExecutionId: null,
      fundExecutionId: null,
      fundExecutionCaseId: null,
      executionAllocationLineId: null,
      createdAt: new Date("2026-09-10T02:00:00.000Z")
    };
    const finalImpact = { ...impact, id: "impact-final" };
    const impactFindMany = jest.fn()
      .mockResolvedValueOnce(Array(50_000).fill(impact))
      .mockResolvedValueOnce([finalImpact]);
    const tx = {
      ...emptyProjectionTx(readAt, [project]),
      operatingFact: {
        count: jest.fn(),
        findMany: jest.fn().mockResolvedValue([fact])
      },
      operatingImpactEntry: {
        count: jest.fn(),
        findMany: impactFindMany
      }
    };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility(["project-1"]) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getProjectView("user-1", { projectId: "project-1" }))
      .resolves.toEqual(expect.objectContaining({
        operating: expect.objectContaining({ confirmedIncomeCents: "50001" })
      }));
    expect(impactFindMany).toHaveBeenCalledTimes(2);
    expect(impactFindMany.mock.calls[1]?.[0]).toEqual(expect.objectContaining({
      cursor: { id: impact.id },
      skip: 1,
      take: 2_000
    }));
  });

  it("clamps today's date-only cutoff to readAt instead of rejecting it", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility(["project-1"]) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getProjectView("user-1", {
      projectId: "project-1",
      asOf: "2026-09-11"
    })).resolves.toEqual(expect.objectContaining({
      asOf: expect.objectContaining({ businessDate: "2026-09-11" })
    }));
  });

  it.each([
    "",
    "2026/09/05",
    "2026-09-05T00:00:00.000Z",
    "2026-02-30"
  ])("rejects non-canonical or nonexistent service-level asOf %s", async (asOf) => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const tx = emptyProjectionTx(readAt, [project]);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility([project.id]) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    await expect(service.getProjectView("user-1", {
      projectId: project.id,
      asOf
    })).rejects.toBeInstanceOf(BadRequestException);
  });

  it("exports a completed detailed CSV from a controlled file, protects cells, and records audit", async () => {
    const prisma = {};
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new OperatingProjectionService(
      prisma as never,
      {} as never,
      audit as never,
      auth as never
    );
    (service as unknown as { readExportProjection: jest.Mock }).readExportProjection =
      jest.fn().mockImplementation(async (
        _actorUserId: string,
        _input: unknown,
        _exportKind: string,
        output: { writeRow: (row: string[]) => Promise<void> }
      ) => {
        await output.writeRow([
          "=2+2", "一号项目", "业主结算", "YS-001", "业主结算", "A",
          "正式事实", "已确认", "2026-09-10T00:00:00.000Z",
          "2026-09-11T00:00:00.000Z", "已确认收入", "增加", "10.00",
          "", "", "债务主体：业主", "", "否"
        ]);
        return {
        projectIds: ["project-1"],
        effectiveRoleKeysByProject: {
          "project-1": ["finance_director"]
        },
        businessDate: "2026-09-11",
        readAt: "2026-09-11T01:02:03.000Z",
        rowCount: 1
        };
      });

    const exported = await service.exportView("user-1", {
      scopeKind: "project",
      projectId: "project-1"
    }, "current-password", "project_operating_ledger_detail");

    expect(auth.confirmPassword).toHaveBeenCalledWith("user-1", "current-password");
    expect(exported).not.toHaveProperty("projection");
    const content = await readUtf8Stream(exported.stream);
    expect(content).toContain("\"'=2+2\"");
    expect(content).toContain("\"金额（元）\"");
    expect(content).toContain("\"YS-001\"");
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
      actorUserId: "user-1",
      action: "operating_projection.export",
      businessType: "operating_projection",
      metadata: expect.objectContaining({
        scope: {
          kind: "project",
          projectId: "project-1",
          projectIds: ["project-1"]
        },
        filters: {},
        exportKind: "project_operating_ledger_detail",
        rowCount: 1,
        effectiveRoleKeysByProject: {
          "project-1": ["finance_director"]
        }
      })
    }));
  });

  it.each([
    ["material", "材料成本"], ["crew_and_labor", "班组及人工成本"],
    ["professional_subcontract", "专业分包成本"], ["machinery_and_rental", "机械设备及租赁成本"],
    ["site_construction_and_measures", "现场施工及措施费用"], ["project_daily_expense", "项目日常费用"],
    ["construction_enterprise_deduction", "施工企业扣费"], ["other_project_cost", "其他项目成本"],
    [null, ""], ["", ""], ["unknown_cost", null], ["toString", null]
  ])("exports populated cost %s through the public CSV boundary", async (code, label) => {
    const readAt = new Date("2026-09-11T01:02:03Z");
    const tx = emptyProjectionTx(readAt, [project]);
    let emitted = false;
    tx.operatingImpactEntry.findMany.mockImplementation(async (query) => {
      if (!query.select?.fact?.select || emitted) return [];
      emitted = true;
      return [{ id: "impact-1", impactKind: "confirmed_cost", amountCents: 100n,
        direction: "increase", costCategoryCode: code, fundPurpose: "购买 A 型配件",
        subjectKind: null, subjectId: null,
        fact: { id: "fact-1", projectId: project.id, sourceType: "expense_claim",
          sourceBusinessId: "expense-1", sourceBusinessCode: "BX-001", sourceVersion: 1,
          factKind: "expense", operatingLevel: "project", evidenceLevel: "A",
          amountCents: 100n, direction: "outflow", occurredAt: readAt, confirmedAt: readAt,
          entryKind: "original", adjustsFactId: null, sourceSnapshot: {}, subjectSnapshot: {} }
      }];
    });
    const audit = { record: jest.fn() };
    const visibility = overviewVisibility([project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([[project.id, ["finance_director"]]])
    );
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never, visibility as never, audit as never, { confirmPassword: jest.fn() } as never
    );
    const result = service.exportView("user-1", { scopeKind: "project", projectId: project.id },
      "password", "project_operating_ledger_detail");
    if (label === null) {
      await expect(result).rejects.toMatchObject({ status: 409, message: "经营汇总存在未识别的成本分类，已拒绝导出" });
      expect(audit.record).not.toHaveBeenCalled();
    } else {
      const content = await readUtf8Stream((await result).stream);
      expect(content).toContain(`"1.00","${label}","购买 A 型配件"`);
      if (code) expect(content).not.toContain(`"${code}"`);
    }
  });

  it("fails closed before reading data when export confirmation is absent", async () => {
    const auth = { confirmPassword: jest.fn() };
    const service = new OperatingProjectionService(
      {} as never,
      {} as never,
      { record: jest.fn() } as never,
      auth as never
    );

    await expect(service.exportView("user-1", {
      scopeKind: "project",
      projectId: "project-1"
    }, " ", "project_operating_ledger_detail")).rejects.toBeInstanceOf(BadRequestException);
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("rejects an export above 8 MiB before streaming or audit and removes its temp file", async () => {
    const audit = { record: jest.fn() };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new OperatingProjectionService(
      {} as never,
      {} as never,
      audit as never,
      auth as never
    );
    const tempEntries = async () => new Set(
      (await readdir(tmpdir())).filter((name) => name.startsWith("jiangkong-pol108-export-"))
    );
    const before = await tempEntries();
    (service as unknown as { readExportProjection: jest.Mock }).readExportProjection =
      jest.fn().mockImplementation(async (
        _actorUserId: string,
        _input: unknown,
        _exportKind: string,
        output: { writeRow: (row: string[]) => Promise<void> }
      ) => output.writeRow(["X".repeat(8 * 1024 * 1024)]));

    await expect(service.exportView("user-1", {
      scopeKind: "project",
      projectId: "project-1"
    }, "current-password", "project_operating_ledger_detail"))
      .rejects.toBeInstanceOf(PayloadTooLargeException);

    expect(audit.record).not.toHaveBeenCalled();
    const after = await tempEntries();
    expect([...after].filter((name) => !before.has(name))).toEqual([]);
  });

  it("rejects unauthorized or detail-forbidden exportView before calling bcrypt password verification", async () => {
    const auth = { confirmPassword: jest.fn() };
    const visibility = {
      visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue([]),
      visibleProjectIdsWithinBudgetInTransaction: jest.fn().mockResolvedValue([]),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["project-1", ["employee"]]]))
    };
    const prisma = {
      project: { findMany: jest.fn() },
      projectParticipatingCompany: { findMany: jest.fn() },
      $transaction: jest.fn()
    };
    const service = new OperatingProjectionService(
      prisma as never,
      visibility as never,
      { record: jest.fn() } as never,
      auth as never
    );

    // 1. Project not visible -> 403 without bcrypt
    await expect(
      service.exportView("outsider", { scopeKind: "project", projectId: "project-1" }, "pw", "project_operating_ledger_detail")
    ).rejects.toMatchObject({ status: 403 });

    // 2. Visible project, role lacks operating_projection.detail.read -> 403 without bcrypt
    visibility.visibleRequestedProjectIdsInTransaction.mockResolvedValue(["project-1"]);
    await expect(
      service.exportView("employee-user", { scopeKind: "project", projectId: "project-1" }, "pw", "project_operating_ledger_detail")
    ).rejects.toMatchObject({ status: 403 });

    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

async function readUtf8Stream(stream: AsyncIterable<unknown>): Promise<string> {
  let result = "";
  for await (const chunk of stream) result += String(chunk);
  return result;
}

describe("退款经营投影按实际账户收付", () => {
  const project = { id: "p-cross", code: "P-CROSS", name: "合成项目" };
  const readAt = new Date("2026-11-26T02:00:00.000Z");
  const paidAt = new Date("2026-11-20T00:00:00.000Z");
  const accounts = [
    { id: "account-a", kind: "company", companyEntityId: "company-a", createdAt: paidAt },
    { id: "account-b", kind: "company", companyEntityId: "company-b", createdAt: paidAt },
    { id: "account-cash", kind: "public_cash", companyEntityId: null, createdAt: paidAt }
  ];
  const memberships = ["a", "b"].map((suffix) => ({ id: `membership-${suffix}`, projectId: project.id,
    companyEntityId: `company-${suffix}`, companyEntityVersionId: `company-${suffix}-version`,
    companyNameSnapshot: `公司${suffix}`, companyCreditCodeSnapshot: `SYNTHETIC-${suffix}`,
    effectiveFrom: paidAt, endedAt: null, createdAt: paidAt }));
  const payment = { id: "payment-fact", projectId: project.id, sourceType: "payment_execution", sourceBusinessId: "execution-a",
    sourceVersion: 1, sourceBusinessCode: "PAY-A", occurredAt: paidAt, confirmedAt: paidAt, affiliateBusinessPartyVersionId: null,
    affiliateNameSnapshot: null, factKind: "downstream_payment", operatingLevel: "project", evidenceLevel: "A",
    amountCents: 12000n, numericProtocolVersion: 1, direction: "outflow", sourceSnapshot: {}, subjectSnapshot: {}, entryKind: "original",
    actualPayerSubjectKind: "participating_company", actualPayerSubjectId: "company-a-version",
    payeeSubjectKind: "downstream_counterparty", payeeSubjectId: "supplier-1" };
  const impact = { id: "payment-impact", factId: payment.id, sourceType: payment.sourceType, sourceBusinessId: payment.sourceBusinessId,
    impactKind: "company_project_funds_decrease", amountCents: 12000n, numericProtocolVersion: 1, direction: "decrease",
    subjectKind: "participating_company", subjectId: "company-a-version" };
  function fixture(accountId: string, options: { receivedAt?: Date; createdAt?: Date; allowed?: boolean; included?: boolean; historicalLink?: "valid" | "invalid"; correctedAmount?: bigint; correctedPaidAt?: Date; originalPaidAt?: Date; noRefund?: boolean; missingRefundProject?: boolean; originalAmount?: bigint; refundAmount?: bigint; snapshotReadAt?: Date } = {}) {
    const effectiveReadAt = options.snapshotReadAt ?? readAt;
    const actualPaidAt = options.originalPaidAt ?? paidAt;
    const recordedAt = options.originalPaidAt ? effectiveReadAt : paidAt;
    const originalAmount = options.originalAmount ?? 12000n;
    const paymentRow = { ...payment, amountCents: originalAmount, occurredAt: actualPaidAt, confirmedAt: recordedAt, ...(options.included ? { sourceSnapshot: { paymentRequestId: "request-a", registeredFunding: { openingTreatment: "included", accountId: "account-a" }, actualPayerType: "our_company", actualPayerId: "company-a" } } : {}) };
    const impactRow = options.included ? { ...impact, amountCents: originalAmount, impactKind: "payable_decrease", subjectKind: "downstream_counterparty", subjectId: "supplier-1" } : { ...impact, amountCents: originalAmount };
    const targetSnapshot = { id: "execution-a", amountCents: "12000", paidAt: actualPaidAt.toISOString(), idempotencyKey: "synthetic-key", voucherFileId: "synthetic-voucher", payerCompanyEntityId: "company-a" };
    const refund = { id: "refund-one", projectId: options.missingRefundProject ? null : project.id, paymentExecutionId: "execution-a", accountId, amountCents: options.refundAmount ?? 2000n,
      receivedAt: options.receivedAt ?? new Date("2026-11-25T00:00:00.000Z"), createdAt: options.createdAt ?? options.receivedAt ?? new Date("2026-11-25T00:00:00.000Z") };
    const tx = { ...emptyProjectionTx(effectiveReadAt, [project]),
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue(accounts), findUnique: jest.fn(async ({ where }: { where: { id: string } }) => accounts.find((account) => account.id === where.id) ?? null) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([{ id: "execution-a", paymentRequestId: "request-a", amountCents: originalAmount, paidAt: actualPaidAt, createdAt: recordedAt, idempotencyKey: "synthetic-key", voucherFileId: "synthetic-voucher", companyEntityIdSnapshot: "company-a", registeredVoucher: null }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "request-a", projectId: project.id }]) },
      historicalFinancialTakeoverRowMapping: { findMany: jest.fn().mockResolvedValue(options.historicalLink ? [{ targetRef: "execution-a", projectId: project.id, amountCents: 12000n, targetSnapshot, targetFingerprint: options.historicalLink === "valid" ? fingerprint(targetSnapshot) : "invalid", batch: { projectId: project.id, manifestFingerprint: "manifest", activation: { activatedAt: paidAt, manifestFingerprint: "manifest" }, compensation: null } }] : []) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue(options.correctedAmount === undefined ? [] : [{ id: "correction-a", paymentExecutionId: "execution-a", originalAmountCents: originalAmount, correctedAmountCents: options.correctedAmount, originalPaidAt: actualPaidAt, correctedPaidAt: options.correctedPaidAt ?? actualPaidAt, confirmedAt: recordedAt }]) },
      paymentExecutionRefund: { findMany: jest.fn().mockImplementation(async (query: { where: { receivedAt?: { lte: Date }; createdAt?: { lte: Date } } }) =>
        !options.noRefund && (!query.where.receivedAt || refund.receivedAt <= query.where.receivedAt.lte) && (!query.where.createdAt || refund.createdAt <= query.where.createdAt.lte) ? [refund] : []) }
    };
    const refundEligible = (query: { values?: unknown[] }) => {
      const day = query.values?.find((value): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value));
      const dates = query.values?.filter((value): value is Date => value instanceof Date) ?? [];
      return !options.noRefund && (!day || refund.receivedAt.toISOString().slice(0, 10) <= day) && dates.every((value) => refund.createdAt <= value);
    };
    tx.$queryRaw.mockImplementation(async (query: { sql?: string; values?: unknown[] }) => query.sql?.includes("jg_find_payment_projection_correction_executions_v1")
      ? (options.correctedAmount === undefined ? [] : [{ execution_id: "execution-a" }])
      : query.sql?.includes('SELECT execution.id AS "paymentExecutionId"') ? [{ paymentExecutionId: "execution-a" }]
      : query.sql?.includes("jg_read_payment_projection_corrections_v1")
      ? (await tx.paymentExecutionCorrection.findMany()).filter((row: { confirmedAt: Date }) => row.confirmedAt <= (query.values?.at(-1) as Date)).map((row: object) => ({ ...row, chainDigest: "a".repeat(64) })) : query.sql?.includes(') synthetic')
      ? [
          ...(query.sql.includes('FROM "PaymentExecutionRefund"') && !options.noRefund ? [{ source: "refund", id: refund.id, occurredAt: refund.receivedAt }] : []),
          ...((query.values?.some((value) => typeof value === "string" && value.includes('correction-a:original')) && options.correctedAmount !== undefined) ? [{ source: "correction", id: "correction-a:original", occurredAt: actualPaidAt }] : []),
          ...((query.values?.some((value) => typeof value === "string" && value.includes('correction-a:corrected')) && options.correctedAmount !== undefined) ? [{ source: "correction", id: "correction-a:corrected", occurredAt: options.correctedPaidAt ?? actualPaidAt }] : [])
        ].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || a.source.localeCompare(b.source) || a.id.localeCompare(b.id))
      : query.sql?.includes('SUM("amountCents")::text AS "totalCents"')
      ? (refundEligible(query)
        ? [{ paymentExecutionId: "execution-a", totalCents: refund.amountCents.toString(), minimumCents: refund.amountCents, firstReceivedAt: refund.receivedAt }] : [])
      : query.sql?.includes('SELECT refund.id, refund."projectId"')
      ? (refundEligible(query) &&
          (!query.sql.includes('account."companyEntityId" =') || query.values?.includes(accounts.find((account) => account.id === refund.accountId)?.companyEntityId)) ? [refund] : [])
      : query.sql?.includes('FROM "PaymentExecutionRefund" refund')
      ? (refundEligible(query) ? [{ paymentExecutionId: "execution-a" }] : [])
      : query.sql?.includes('FROM "PaymentExecutionCorrection" correction') ? (options.correctedAmount === undefined ? [] : [{ paymentExecutionId: "execution-a" }])
      : query.sql?.includes('"sourceSnapshot" #>>') ? (options.included ? [{ sourceBusinessId: "execution-a" }] : [])
      : query.sql?.includes('AS "factCount"')
      ? [{ factCount: 1n, snapshotBytes: 0n }]
      : query.sql?.includes('AS "impactCount"')
        ? [{ impactCount: 1n, snapshotBytes: 0n }]
        : [{ readAt: effectiveReadAt, workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n, snapshotBytes: 0n }]);
    tx.projectParticipatingCompany.findMany.mockResolvedValue(memberships);
    tx.companyEntityVersion.findMany.mockImplementation(async ({ where }: { where: { companyEntityId: string } }) => memberships.filter((member) => member.companyEntityId === where.companyEntityId).map((member) => ({ id: member.companyEntityVersionId, name: member.companyNameSnapshot, unifiedSocialCreditCode: member.companyCreditCodeSnapshot, isActive: true, action: "create", createdAt: paidAt })));
    tx.operatingFact.findMany.mockImplementation(async (query: { where: { sourceSnapshot?: unknown; sourceBusinessId?: unknown; sourceType?: unknown; occurredAt?: { lte: Date }; OR?: Array<{ occurredAt: { lte: Date } }> } }) => {
      if (query.where.sourceSnapshot) return options.included ? [{ sourceBusinessId: "execution-a" }] : [];
      if (query.where.sourceBusinessId) return [paymentRow];
      if (query.where.sourceType) return [];
      return query.where.OR ? (query.where.OR.some((branch) => actualPaidAt <= branch.occurredAt.lte) ? [paymentRow] : []) : !query.where.occurredAt || actualPaidAt <= query.where.occurredAt.lte ? [paymentRow] : [];
    });
    tx.operatingImpactEntry.findMany.mockResolvedValueOnce([impactRow]).mockResolvedValueOnce([impactRow]);
    const visibility = overviewVisibility(options.allowed === false ? [] : [project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["finance_staff"]]]));
    const service = new OperatingProjectionService({ $transaction: jest.fn((work) => work(tx)) } as never, visibility as never, { record: jest.fn() } as never, { confirmPassword: jest.fn() } as never);
    return { service, refund, payment, accounts, tx, visibility };
  }
  it("甲实付120、乙账户收退20：项目净付100，甲支出120，乙收入20", async () => {
    const projectView = await fixture("account-b").service.getProjectView("finance", { projectId: project.id });
    const companyA = await fixture("account-b").service.getProjectView("finance", { projectId: project.id, companyEntityId: "company-a" });
    const companyB = await fixture("account-b").service.getProjectView("finance", { projectId: project.id, companyEntityId: "company-b" });
    expect(projectView.actualFunds.projectExternalPaidCents).toBe("10000");
    expect(companyA.actualFunds.confirmedProjectOutflowsCents).toBe("12000");
    expect(companyB.actualFunds.confirmedProjectInflowsCents).toBe("2000");
  });
  it("已授权项目内非参与我方乙公司实际到账时归乙台账，不新增项目参与关系", async () => {
    const data = fixture("account-b");
    data.tx.projectParticipatingCompany.findMany.mockResolvedValue(memberships.filter((member) => member.companyEntityId === "company-a"));
    const raw = data.tx.$queryRaw;
    data.tx.$queryRaw = jest.fn(async (query: { sql?: string; values?: unknown[] }) => query.sql?.includes('SELECT DISTINCT candidate."projectId"')
      ? [{ projectId: project.id }] : raw(query));
    const result = await data.service.getCompanyView("finance", { companyEntityId: "company-b" });
    expect(result.scope.projectCount).toBe(1);
    expect(result.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    expect(result.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(data.tx.projectParticipatingCompany).not.toHaveProperty("create");
    expect(data.visibility.visibleRequestedProjectIdsInTransaction).toHaveBeenCalledWith(data.tx, "finance", [project.id]);
  });
  it("公司范围按中国业务日判定参与任期，记录创建仍受读取时刻限制", async () => {
    const clock = new Date("2026-11-27T17:00:00Z");
    const data = fixture("account-b", { snapshotReadAt: clock, noRefund: true });
    const raw = data.tx.$queryRaw;
    data.tx.$queryRaw = jest.fn(async (query: { sql?: string; values?: unknown[] }) => query.sql?.includes('SELECT DISTINCT candidate."projectId"')
      ? [{ projectId: project.id }] : raw(query));
    await data.service.getCompanyView("finance", { companyEntityId: "company-a" });
    const scope = data.tx.$queryRaw.mock.calls.map(([query]) => query as { sql: string; values: unknown[] })
      .find((query) => query.sql.includes('SELECT DISTINCT candidate."projectId"'))!;
    expect(scope.sql).toMatch(/membership\."effectiveFrom" <= \?::date/);
    expect(scope.sql).toMatch(/membership\."endedAt" > \?::date/);
    expect(scope.sql).toContain('membership."createdAt" <=');
    expect(scope.values).toEqual(expect.arrayContaining(["2026-11-28", clock]));
  });
  it("非参与我方乙公司退款明细使用公司名称并保留项目及敏感明细权限", async () => {
    const data = fixture("account-b");
    data.tx.projectParticipatingCompany.findMany.mockResolvedValue(memberships.filter((member) => member.companyEntityId === "company-a"));
    data.tx.companyEntityVersion.findMany.mockResolvedValue([{ id: "company-b-version", companyEntityId: "company-b", versionNo: 1, name: "公司乙", createdAt: paidAt }]);
    const detail = await data.service.getProjectDetailPage("finance", { projectId: project.id, sourceType: "payment_execution_refund" });
    expect(detail.items).toContainEqual(expect.objectContaining({ sourceTypeLabel: "付款退款", subjectLabel: "公司乙", signedImpactCents: "2000" }));
    expect(JSON.stringify(detail.items)).not.toContain("account-b");
    const unauthorized = fixture("account-b", { allowed: false });
    unauthorized.tx.projectParticipatingCompany.findMany.mockResolvedValue(memberships.filter((member) => member.companyEntityId === "company-a"));
    await expect(unauthorized.service.getProjectView("finance", { projectId: project.id })).rejects.toThrow();
    const overviewOnly = fixture("account-b");
    overviewOnly.visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["project_manager"]]]));
    await expect(overviewOnly.service.getProjectDetailPage("manager", { projectId: project.id, sourceType: "payment_execution_refund" })).rejects.toThrow();
  });
  it("正常已确认付款金额更正按更正金额反映现金支出，不因无退款而拒绝", async () => {
    const projectView = await fixture("account-b", { correctedAmount: 10000n, noRefund: true }).service.getProjectView("finance", { projectId: project.id });
    const companyA = await fixture("account-b", { correctedAmount: 10000n, noRefund: true }).service.getProjectView("finance", { projectId: project.id, companyEntityId: "company-a" });
    expect(projectView.actualFunds.projectExternalPaidCents).toBe("10000");
    expect(companyA.actualFunds.confirmedProjectOutflowsCents).toBe("10000");
  });
  it("更正投影通过受控函数发现与读取，不直接查询隐藏更正表", async () => {
    const data = fixture("account-b", { correctedAmount: 10000n });
    await data.service.getProjectDetailPage("finance", { projectId: project.id });
    const sql = data.tx.$queryRaw.mock.calls.map(([query]) => (query as { sql: string }).sql);
    expect(sql.some((value) => value.includes("jg_find_payment_projection_correction_executions_v1"))).toBe(true);
    expect(sql.some((value) => value.includes("jg_read_payment_projection_corrections_v1"))).toBe(true);
    expect(sql.every((value) => !value.includes('"PaymentExecutionCorrection"') && !value.includes('"originalSnapshot"'))).toBe(true);
    expect(sql.some((value) => value.includes("jsonb_to_recordset"))).toBe(true);
  });
  it("付款更正与退款都存在时按更正实付和原退款计算项目净额", async () => {
    const view = await fixture("account-b", { correctedAmount: 10000n }).service.getProjectView("finance", { projectId: project.id });
    expect(view.actualFunds.projectExternalPaidCents).toBe("8000");
    expect(view.actualFunds.confirmedProjectInflowsCents).toBe("2000");
  });
  it("原付100更正为150后退款120按有效实付校验，项目净付30", async () => {
    const data = fixture("account-b", { originalAmount: 10000n, correctedAmount: 15000n, refundAmount: 12000n });
    const view = await data.service.getProjectView("finance", { projectId: project.id });
    expect(view.actualFunds.projectExternalPaidCents).toBe("3000");
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("15000");
    expect(view.actualFunds.confirmedProjectInflowsCents).toBe("12000");
  });
  it("原付款日更正提前后，实际退款晚于有效日但早于原日期仍正常入账", async () => {
    const data = fixture("account-b", { originalPaidAt: new Date("2026-11-20T00:00:00Z"),
      correctedPaidAt: new Date("2026-11-01T00:00:00Z"), correctedAmount: 12000n,
      receivedAt: new Date("2026-11-05T00:00:00Z"), createdAt: readAt });
    const view = await data.service.getProjectView("finance", { projectId: project.id });
    expect(view.actualFunds.projectExternalPaidCents).toBe("10000");
    expect(view.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    const cutoff = fixture("account-b", { originalPaidAt: new Date("2026-11-20T00:00:00Z"),
      correctedPaidAt: new Date("2026-11-01T00:00:00Z"), correctedAmount: 12000n,
      receivedAt: new Date("2026-11-05T00:00:00Z"), createdAt: readAt });
    const historical = await cutoff.service.getProjectView("finance", { projectId: project.id, asOf: "2026-11-07" });
    expect(historical.actualFunds.projectExternalPaidCents).toBe("10000");
  });
  it("更正发现命中但受控读取未返回对应事实时不得静默当零", async () => {
    const data = fixture("account-b", { correctedAmount: 15000n });
    data.tx.paymentExecutionCorrection.findMany.mockResolvedValue([]);
    await expect(data.service.getProjectView("finance", { projectId: project.id })).rejects.toThrow("发现与受控读取结果不一致");
  });
  it("仅查付款更正不解析不展示的退款账户", async () => {
    const data = fixture("account-b", { correctedAmount: 10000n });
    data.tx.registeredFundAccount.findMany.mockResolvedValue([]);
    const detail = await data.service.getProjectDetailPage("finance", { projectId: project.id, sourceType: "payment_execution_correction" });
    expect(detail.projection.actualFunds.projectExternalPaidCents).toBe("-2000");
    expect(data.tx.registeredFundAccount.findMany).not.toHaveBeenCalled();
    const queries = data.tx.$queryRaw.mock.calls.map(([query]) => (query as { sql?: string }).sql ?? "");
    expect(queries.some((sql) => sql.includes('FROM "PaymentExecutionRefund" refund') && sql.includes('INNER JOIN "PaymentExecution"'))).toBe(false);
    expect(queries.some((sql) => sql.includes('"sourceSnapshot" #>>'))).toBe(false);
    expect(detail.items.filter((row) => row.sourceTypeLabel === "付款更正")).toHaveLength(2);
  });
  it("仅筛选付款更正时显示筛选调整额而不冒充完整项目净付", async () => {
    const data = fixture("account-b", { correctedAmount: 10000n });
    const detail = await data.service.getProjectDetailPage("finance", { projectId: project.id, sourceType: "payment_execution_correction" });
    expect(detail.projection.actualFunds.projectExternalPaidCents).toBe("-2000");
    expect(detail.projection.integrity.notices).toContain("当前仅筛选付款更正，对外支付为筛选结果的调整额，不代表项目全部对外净支付。");
    expect(detail.items.reduce((sum, row) => sum + BigInt(String(row.signedImpactCents)), 0n)).toBe(2000n);
  });
  it("更正与退款的明细和导出解释项目净额且保留原付款", async () => {
    const prepare = () => {
      const data = fixture("account-b", { correctedAmount: 10000n });
      data.tx.operatingImpactEntry.findMany.mockResolvedValueOnce([{ ...impact, fact: payment }]);
      return data;
    };
    const detail = await prepare().service.getProjectDetailPage("finance", { projectId: project.id });
    expect(detail.projection.actualFunds.projectExternalPaidCents).toBe("8000");
    expect(detail.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceTypeLabel: "付款退款", signedImpactCents: "2000", subjectLabel: "公司b" }),
      expect.objectContaining({ sourceTypeLabel: "付款更正", impactKindLabel: "冲回原付款", signedImpactCents: "12000", subjectLabel: "公司a" }),
      expect.objectContaining({ sourceTypeLabel: "付款更正", impactKindLabel: "更正后付款", signedImpactCents: "-10000", subjectLabel: "公司a" }),
      expect.objectContaining({ sourceTypeLabel: "合同付款执行", signedImpactCents: "-12000" })
    ]));
    expect(detail.items.reduce((sum, row) => sum + BigInt(String(row.signedImpactCents)), 0n)).toBe(-8000n);
    const exported = await prepare().service.exportView("finance", { scopeKind: "project", projectId: project.id }, "password", "project_operating_ledger_detail");
    const csv = await readUtf8Stream(exported.stream);
    for (const value of ["付款退款", "冲回原付款", "更正后付款", "PAY-A", "公司a", "公司b"]) expect(csv).toContain(value);
  });
  it("退款已到账但更正付款日移到退款之后时明确待核对", async () => {
    const data = fixture("account-b", { correctedAmount: 10000n, correctedPaidAt: new Date("2026-11-23T00:00:00Z"), receivedAt: new Date("2026-11-21T00:00:00Z") });
    await expect(data.service.getProjectView("finance", { projectId: project.id, asOf: "2026-11-22" })).rejects.toThrow("退款到账日期与更正后的付款日期不一致");
  });
  it("更正付款日移出截止时，原付款及冲回明细合计为零", async () => {
    const data = fixture("account-b", { correctedAmount: 10000n, correctedPaidAt: new Date("2026-11-23T00:00:00Z"), noRefund: true });
    data.tx.operatingImpactEntry.findMany.mockResolvedValueOnce([{ ...impact, fact: payment }]);
    const detail = await data.service.getProjectDetailPage("finance", { projectId: project.id, asOf: "2026-11-21" });
    expect(detail.projection.actualFunds.projectExternalPaidCents).toBe("0");
    expect(detail.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceTypeLabel: "付款更正", impactKindLabel: "冲回原付款", signedImpactCents: "12000" }),
      expect.objectContaining({ sourceTypeLabel: "合同付款执行", signedImpactCents: "-12000" })
    ]));
    expect(detail.items.some((row) => row.impactKindLabel === "更正后付款")).toBe(false);
    expect(detail.items.reduce((sum, row) => sum + BigInt(String(row.signedImpactCents)), 0n)).toBe(0n);
  });
  it("更正付款日移入截止时，补入更正后的付款明细", async () => {
    const data = fixture("account-b", { originalPaidAt: new Date("2026-11-23T00:00:00Z"), correctedAmount: 10000n, correctedPaidAt: paidAt, noRefund: true });
    data.tx.operatingImpactEntry.findMany.mockReset().mockImplementation(async (query: { select?: { fact?: unknown } }) => query.select?.fact ? [] : [impact]);
    const detail = await data.service.getProjectDetailPage("finance", { projectId: project.id, asOf: "2026-11-21" });
    expect(detail.projection.actualFunds.projectExternalPaidCents).toBe("10000");
    expect(detail.items).toEqual([expect.objectContaining({ sourceTypeLabel: "付款更正", impactKindLabel: "更正后付款", signedImpactCents: "-10000" })]);
  });
  it("付款、退款及更正在同日和跨日 keyset 分页不重复或遗漏", async () => {
    const data = fixture("account-b", { correctedAmount: 10000n });
    const raw = data.tx.$queryRaw;
    data.tx.$queryRaw = jest.fn(async (query: { sql?: string; values?: unknown[] }) => {
      if (!query.sql?.includes(") synthetic")) return raw(query);
      let rows = [
        { source: "refund", id: data.refund.id, occurredAt: data.refund.receivedAt },
        { source: "correction", id: "correction-a:original", occurredAt: paidAt },
        { source: "correction", id: "correction-a:corrected", occurredAt: paidAt }
      ];
      const values = query.values ?? [];
      if (query.sql.includes('WHERE ("occurredAt" <')) {
        const [date, , source, , id] = values.slice(-6) as [Date, Date, string, string, string, number];
        rows = rows.filter((row) => row.occurredAt < date || (row.occurredAt.getTime() === date.getTime() &&
          (row.source > source || (row.source === source && row.id > id))));
      }
      return rows.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || a.source.localeCompare(b.source) || a.id.localeCompare(b.id))
        .slice(0, Number(values.at(-1)));
    });
    data.tx.operatingImpactEntry.findMany.mockImplementation(async (query: { select?: { fact?: unknown }; where: { OR?: Array<{ fact?: { occurredAt?: Date | { lt: Date } }; id?: { gt: string } }> } }) => {
      if (!query.select?.fact) return [impact];
      const after = query.where.OR;
      const permitted = !after || after.some((clause) => {
        const occurred = clause.fact?.occurredAt;
        if (occurred instanceof Date) return occurred.getTime() === paidAt.getTime() && (!clause.id || impact.id > clause.id.gt);
        return Boolean(occurred && "lt" in occurred && paidAt < occurred.lt);
      });
      return permitted ? [{ ...impact, fact: payment }] : [];
    });
    const items: Array<Record<string, unknown>> = [];
    let cursor: string | undefined;
    for (let page = 0; page < 8; page++) {
      const result = await data.service.getProjectDetailPage("finance", { projectId: project.id, pageSize: 1, ...(cursor ? { cursor } : {}) });
      items.push(...result.items);
      cursor = result.page.nextCursor ?? undefined;
      if (!cursor) break;
    }
    expect(cursor).toBeUndefined();
    expect(items.map((row) => `${row.sourceTypeLabel}:${row.impactKindLabel}`)).toEqual([
      "付款退款:公司收到退款", "付款更正:更正后付款", "付款更正:冲回原付款", "合同付款执行:我方公司项目资金减少"
    ]);
    expect(items.reduce((sum, row) => sum + BigInt(String(row.signedImpactCents)), 0n)).toBe(-8000n);
  });
  it("北京时间凌晨同日付款、更正和退款在摘要及逐页明细一致", async () => {
    const clock = new Date("2026-11-27T17:00:00Z"), day = new Date("2026-11-28T00:00:00Z");
    const data = fixture("account-b", { snapshotReadAt: clock, originalPaidAt: day, correctedPaidAt: day,
      correctedAmount: 10000n, receivedAt: day, createdAt: new Date("2026-11-27T16:59:00Z") });
    const raw = data.tx.$queryRaw;
    data.tx.$queryRaw = jest.fn(async (query: { sql?: string; values?: unknown[] }) => {
      if (query.sql?.includes('SUM("amountCents")::text AS "totalCents"')) return [{ paymentExecutionId: "execution-a", totalCents: "2000", minimumCents: 2000n, firstReceivedAt: day }];
      if (query.sql?.includes('SELECT refund.id, refund."projectId"')) return [data.refund];
      if (query.sql?.includes('FROM "PaymentExecutionRefund" refund') && !query.sql.includes('SELECT DISTINCT candidate')) return [{ paymentExecutionId: "execution-a" }];
      if (!query.sql?.includes(") synthetic")) return raw(query);
      let rows = [{ source: "refund", id: data.refund.id, occurredAt: day },
        { source: "correction", id: "correction-a:original", occurredAt: day }, { source: "correction", id: "correction-a:corrected", occurredAt: day }];
      const values = query.values ?? [];
      if (query.sql.includes('WHERE ("occurredAt" <')) {
        const [date, , source, , id] = values.slice(-6) as [Date, Date, string, string, string, number];
        rows = rows.filter((row) => row.occurredAt < date || (row.occurredAt.getTime() === date.getTime() && (row.source > source || (row.source === source && row.id > id))));
      }
      return rows.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || a.source.localeCompare(b.source) || a.id.localeCompare(b.id)).slice(0, Number(values.at(-1)));
    });
    data.tx.operatingImpactEntry.findMany.mockImplementation(async (query: { select?: { fact?: unknown }; where: { OR?: Array<{ fact?: { occurredAt?: Date | { lt: Date } }; id?: { gt: string } }> } }) => {
      if (!query.select?.fact) return [impact];
      const after = query.where.OR;
      const permitted = !after || after.some((clause) => {
        const occurred = clause.fact?.occurredAt;
        if (occurred instanceof Date) return occurred.getTime() === day.getTime() && (!clause.id || impact.id > clause.id.gt);
        return Boolean(occurred && "lt" in occurred && day < occurred.lt);
      });
      return permitted ? [{ ...impact, fact: { ...payment, occurredAt: day, confirmedAt: clock } }] : [];
    });
    const rows: Array<Record<string, unknown>> = [];
    let cursor: string | undefined;
    for (let page = 0; page < 8; page++) {
      const result = await data.service.getProjectDetailPage("finance", { projectId: project.id, pageSize: 1, ...(cursor ? { cursor } : {}) });
      expect(result.projection.actualFunds.projectExternalPaidCents).toBe("8000");
      rows.push(...result.items);
      cursor = result.page.nextCursor ?? undefined;
      if (!cursor) break;
    }
    expect(cursor).toBeUndefined();
    expect(rows.map((row) => row.sourceTypeLabel)).toEqual(["付款更正", "付款更正", "合同付款执行", "付款退款"]);
    expect(rows.reduce((sum, row) => sum + BigInt(String(row.signedImpactCents)), 0n)).toBe(-8000n);
    const exported = await data.service.exportView("finance", { scopeKind: "project", projectId: project.id }, "password", "project_operating_ledger_detail");
    const csv = await readUtf8Stream(exported.stream);
    for (const label of ["付款更正", "合同付款执行", "付款退款", "公司b"]) expect(csv).toContain(label);
  });
  it("已含期初但无同源历史链接的付款仍计入项目对外支付且不重复扣资金", async () => {
    const view = await fixture("account-b", { included: true }).service.getProjectView("finance", { projectId: project.id });
    expect(view.actualFunds.projectExternalPaidCents).toBe("10000");
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(view.actualFunds.confirmedProjectInflowsCents).toBe("2000");
  });
  it("期初已含付款更正以对外支付依据呈现，不能伪装新增现金收支", async () => {
    const summary = await fixture("account-b", { included: true, correctedAmount: 10000n }).service.getProjectView("finance", { projectId: project.id });
    expect(summary.actualFunds.projectExternalPaidCents).toBe("8000");
    expect(summary.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    const detail = await fixture("account-b", { included: true, correctedAmount: 10000n }).service.getProjectDetailPage("finance", { projectId: project.id, sourceType: "payment_execution_correction" });
    expect(detail.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceTypeLabel: "付款更正", impactKindLabel: "冲回原对外付款依据（期初已含）", signedImpactCents: "12000" }),
      expect.objectContaining({ sourceTypeLabel: "付款更正", impactKindLabel: "更正后对外付款依据（期初已含）", signedImpactCents: "-10000" })
    ]));
  });
  it("期初更正的账户与付款主体不一致时不得展示或导出依据", async () => {
    const data = fixture("account-b", { included: true, correctedAmount: 10000n });
    data.tx.registeredFundAccount.findMany.mockResolvedValue([{ ...accounts[0], companyEntityId: "company-b" }]);
    await expect(data.service.getProjectDetailPage("finance", { projectId: project.id, sourceType: "payment_execution_correction" }))
      .rejects.toThrow("期初付款账户与实际付款主体不一致");
  });
  it("已含期初且存在历史同源链接时要求核对，不重复累计", async () => {
    await expect(fixture("account-b", { included: true, historicalLink: "invalid" }).service.getProjectView("finance", { projectId: project.id })).rejects.toThrow("同源关联");
  });
  it("历史 LINK 可核对为同一付款时不产生第二笔支付，也不拒绝读取", async () => {
    const view = await fixture("account-b", { included: true, historicalLink: "valid" }).service.getProjectView("finance", { projectId: project.id });
    expect(view.actualFunds.projectExternalPaidCents).toBe("10000");
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("0");
  });
  it("历史 LINK 快照自洽但实际付款幂等键或公司不一致时拒绝", async () => {
    for (const mismatch of [{ idempotencyKey: "different-key" }, { companyEntityIdSnapshot: "company-b" }]) {
      const data = fixture("account-b", { included: true, historicalLink: "valid" });
      const normal = { id: "execution-a", paymentRequestId: "request-a", amountCents: 12000n, paidAt, createdAt: paidAt,
        idempotencyKey: "synthetic-key", voucherFileId: "synthetic-voucher", companyEntityIdSnapshot: "company-a", registeredVoucher: null };
      data.tx.paymentExecution.findMany.mockImplementation(async (query: { select?: { idempotencyKey?: boolean } }) =>
        [query.select?.idempotencyKey ? { ...normal, ...mismatch } : normal]);
      await expect(data.service.getProjectView("finance", { projectId: project.id })).rejects.toThrow("同源关联但来源不一致");
    }
  });
  it("历史 LINK 的旧代付引用已有现金影响时，拒绝重复累计", async () => {
    const data = fixture("account-b", { included: true, historicalLink: "valid" });
    const [mapping] = await data.tx.historicalFinancialTakeoverRowMapping.findMany();
    data.tx.historicalFinancialTakeoverRowMapping.findMany.mockResolvedValue([{ ...mapping, legacyProjectProxyPaymentId: "legacy-proxy" }]);
    const findFacts = data.tx.operatingFact.findMany;
    data.tx.operatingFact.findMany = jest.fn(async (query: { where: { OR?: unknown; sourceType?: unknown } }) =>
      query.where.OR ? [{ id: "legacy-cash-fact" }] : findFacts(query));
    await expect(data.service.getProjectView("finance", { projectId: project.id })).rejects.toThrow("重复计入的同源支付");
  });
  it("退款关联原付款但项目字段缺失时拒绝伪造项目或静默遗漏", async () => {
    await expect(fixture("account-b", { missingRefundProject: true }).service.getProjectView("finance", { projectId: project.id })).rejects.toThrow("原付款或读取时间不一致");
  });
  it("只筛选退款来源时仍能核对原付款，不因付款分录未展示而报错", async () => {
    const result = await fixture("account-b").service.getProjectView("finance", { projectId: project.id, sourceType: "payment_execution_refund" });
    expect(result.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    expect(result.actualFunds.projectExternalPaidCents).toBe("-2000");
    expect(result.integrity.notices).toContain("当前仅筛选付款退款，对外支付为筛选结果的净变化，负数表示退款流入，不代表项目全部对外净支付。");
    const detail = await fixture("account-b").service.getProjectDetailPage("finance", { projectId: project.id, sourceType: "payment_execution_refund" });
    expect(detail.items).toContainEqual(expect.objectContaining({ sourceTypeLabel: "付款退款", signedImpactCents: "2000" }));
  });
  it("外部或无效账户不能被当作我方到账并计入已确认退款净额", async () => {
    for (const account of [
      { id: "account-b", kind: "external", companyEntityId: null, createdAt: paidAt },
      { id: "account-b", kind: "public_cash", companyEntityId: "company-b", createdAt: paidAt }
    ]) {
      const data = fixture("account-b");
      data.tx.registeredFundAccount.findMany.mockResolvedValue([account]);
      await expect(data.service.getProjectView("finance", { projectId: project.id })).rejects.toThrow("退款收款账户主体无法核对");
    }
  });
  it("独立登记的结算抵扣不会被猜成退款现金", async () => {
    const data = fixture("account-b", { noRefund: true });
    const settlementRecoveryEntry = { findMany: jest.fn().mockResolvedValue([{ id: "offset", entryType: "offset", amountCents: 2000n }]) };
    Object.assign(data.tx, { settlementRecoveryEntry });
    const view = await data.service.getProjectView("finance", { projectId: project.id });
    expect(view.actualFunds.projectExternalPaidCents).toBe("12000");
    expect(view.actualFunds.confirmedProjectInflowsCents).toBe("0");
    expect(settlementRecoveryEntry.findMany).not.toHaveBeenCalled();
  });
  it("甲付款后乙有效退款、丙退款账户异常时乙视图只解析乙，同时核对全部退款上限", async () => {
    const data = fixture("account-b");
    const refundC = { ...data.refund, id: "refund-c", accountId: "account-c", amountCents: 3000n };
    const accountOwners = new Map([["account-b", "company-b"], ["account-c", "company-c"]]);
    const raw = data.tx.$queryRaw;
    data.tx.$queryRaw = jest.fn(async (query: { sql?: string; values?: unknown[] }) => {
      if (query.sql?.includes('SUM("amountCents")::text AS "totalCents"')) return [{ paymentExecutionId: "execution-a", totalCents: "5000", minimumCents: 2000n, firstReceivedAt: data.refund.receivedAt }];
      if (query.sql?.includes('SELECT refund.id, refund."projectId"')) return [data.refund, refundC].filter((row) => query.values?.includes(accountOwners.get(row.accountId)));
      return raw(query);
    });
    const view = await data.service.getProjectView("finance", { projectId: project.id, companyEntityId: "company-b" });
    expect(view.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    expect(data.tx.registeredFundAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["account-b"] } } }));
    const aggregate = data.tx.$queryRaw.mock.calls.map(([query]) => query as { sql: string }).find((query) => query.sql.includes('SUM("amountCents")::text AS "totalCents"'));
    expect(aggregate).toBeDefined();
  });
  it("只查一个供应商时，不把其他供应商退款计入候选预算", async () => {
    const data = fixture("account-b");
    const raw = data.tx.$queryRaw;
    data.tx.$queryRaw = jest.fn(async (query: { sql?: string; values?: unknown[] }) => {
      if (query.sql?.includes('FROM "PaymentExecutionRefund" refund') && !query.sql.includes('SELECT refund.id, refund."projectId"')) {
        const restricted = query.sql.includes('fact."payeeSubjectId" =') && query.values?.includes("supplier-1");
        return restricted ? [{ paymentExecutionId: "execution-a" }] : Array.from({ length: 20001 }, () => ({ paymentExecutionId: "other-execution" }));
      }
      return raw(query);
    });
    const view = await data.service.getProjectView("finance", { projectId: project.id, counterpartyId: "supplier-1" });
    expect(view.actualFunds.projectExternalPaidCents).toBe("10000");
    const query = data.tx.$queryRaw.mock.calls.map(([value]) => value as { sql: string; values: unknown[] })
      .find((value) => value.sql.includes('FROM "PaymentExecutionRefund" refund'))!;
    expect(query.sql).toContain('fact."payeeSubjectId" =');
    expect(query.values).toEqual(expect.arrayContaining([project.id, "supplier-1"]));
  });
  it("公司筛选的候选预算按实际收款账户和付款主体约束，未知账户不被静默排除", async () => {
    const data = fixture("account-b", { correctedAmount: 10000n });
    await data.service.getProjectView("finance", { projectId: project.id, companyEntityId: "company-b" });
    const queries = data.tx.$queryRaw.mock.calls.map(([query]) => query as { sql: string; values: unknown[] });
    const refundQuery = queries.find((query) => query.sql.includes('FROM "PaymentExecutionRefund" refund'))!;
    const correctionQuery = queries.find((query) => query.sql.includes('SELECT execution.id AS "paymentExecutionId"'))!;
    expect(refundQuery.sql).toContain('LEFT JOIN "RegisteredFundAccount" account');
    expect(refundQuery.sql).toContain('account."companyEntityId" =');
    expect(refundQuery.sql).toContain('account.id IS NULL');
    expect(refundQuery.sql).toContain("account.kind = 'public_cash' AND account.\"companyEntityId\" IS NOT NULL");
    expect(refundQuery.values).toEqual(expect.arrayContaining([project.id, "company-b"]));
    expect(correctionQuery.sql).toContain('fact."actualPayerSubjectKind"');
    expect(correctionQuery.values).toEqual(expect.arrayContaining([project.id, "company-b", "company-b-version"]));
  });
  it("原付款公司账户收退款时分别保留120元支出及20元收回", async () => {
    const view = await fixture("account-a").service.getProjectView("finance", { projectId: project.id, companyEntityId: "company-a" });
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("12000");
    expect(view.actualFunds.confirmedProjectInflowsCents).toBe("2000");
  });
  it("公共现金收退款不能归给甲或乙", async () => {
    for (const companyEntityId of ["company-a", "company-b"]) {
      const view = await fixture("account-cash").service.getProjectView("finance", { projectId: project.id, companyEntityId });
      expect(view.actualFunds.confirmedProjectInflowsCents).toBe("0");
    }
    const projectView = await fixture("account-cash").service.getProjectView("finance", { projectId: project.id });
    expect(projectView.actualFunds.projectExternalPaidCents).toBe("10000");
    expect(projectView.actualFunds.confirmedProjectInflowsCents).toBe("2000");
  });
  it("到账日在截止日后或记录晚于读取时点的退款不提前纳入", async () => {
    for (const options of [{ receivedAt: new Date("2026-11-27T00:00:00Z") }, { createdAt: new Date("2026-11-27T00:00:00Z") }]) {
      const view = await fixture("account-b", options).service.getProjectView("finance", { projectId: project.id });
      expect(view.actualFunds.projectExternalPaidCents).toBe("12000");
    }
  });
  it("无项目权限不得读取", async () => {
    await expect(fixture("account-b", { allowed: false }).service.getProjectView("outsider", { projectId: project.id })).rejects.toBeInstanceOf(ForbiddenException);
  });
  it("仅有项目概览权限的岗位不得读取退款明细或导出", async () => {
    const detail = fixture("account-b");
    detail.visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["project_manager"]]]));
    await expect(detail.service.getProjectDetailPage("manager", { projectId: project.id })).rejects.toBeInstanceOf(ForbiddenException);
    const exporting = fixture("account-b");
    exporting.visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["project_manager"]]]));
    await expect(exporting.service.exportView("manager", { scopeKind: "project", projectId: project.id }, "password", "project_operating_ledger_detail")).rejects.toBeInstanceOf(ForbiddenException);
  });
  it("乙公司明细保留原付款关联且导出与明细一致", async () => {
    const prepare = () => {
      const data = fixture("account-b");
      data.tx.operatingImpactEntry.findMany.mockResolvedValueOnce([{ ...impact, fact: payment }]);
      return data;
    };
    const detail = prepare();
    const result = await detail.service.getProjectDetailPage("finance", { projectId: project.id, companyEntityId: "company-b" });
    expect(result.items).toContainEqual(expect.objectContaining({ sourceTypeLabel: "付款退款", sourceBusinessCode: "PAY-A", signedImpactCents: "2000" }));
    const exporting = prepare();
    const exported = await exporting.service.exportView("finance", { scopeKind: "project", projectId: project.id, companyEntityId: "company-b" }, "password", "project_operating_ledger_detail");
    const csv = await readUtf8Stream(exported.stream);
    expect(csv).toContain("付款退款");
    expect(csv).toContain("PAY-A");
    expect(csv).toContain("20.00");
  });

  it("将费用报销事后调整为归属本项目后，项目合并账保留成本且原公司分账不再挂该笔成本", async () => {
    const readAt = new Date("2026-12-08T10:00:00Z");
    const occurredAt = new Date("2026-12-08T08:00:00Z");
    const fact = {
      id: "fact-bx-004",
      projectId: project.id,
      sourceType: "expense_claim_approval",
      sourceBusinessId: "bx-004",
      sourceBusinessCode: "BX-20261208-004",
      sourceVersion: 1,
      occurredAt,
      confirmedAt: occurredAt,
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null,
      factKind: "expense",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 548100n,
      numericProtocolVersion: 1,
      direction: "outflow",
      sourceSnapshot: { formalStatus: "confirmed", claimType: "reimbursement", requestedAmountCents: "548100" },
      subjectSnapshot: { costBearingCompany: { kind: "participating_company", id: "co-xiongcheng", name: "云南雄程商贸有限公司" } },
      entryKind: "original",
      costBearingCompanySubjectKind: "participating_company",
      costBearingCompanySubjectId: "co-xiongcheng",
      actualPayerSubjectKind: null,
      actualPayerSubjectId: null,
      debtorSubjectKind: null,
      debtorSubjectId: null,
      creditorSubjectKind: null,
      creditorSubjectId: null,
      payeeSubjectKind: "employee",
      payeeSubjectId: "user-ys"
    };
    const costImpact = {
      id: "impact-bx-004-cost",
      factId: fact.id,
      fact,
      sourceType: fact.sourceType,
      sourceBusinessId: fact.sourceBusinessId,
      sourceImpactKey: "confirmed_cost",
      impactKind: "confirmed_cost",
      amountCents: 548100n,
      numericProtocolVersion: 1,
      direction: "increase",
      subjectRole: "costBearingCompany",
      subjectKind: "participating_company",
      subjectId: "co-xiongcheng",
      costCategoryCode: "project_daily_expense",
      fundPurpose: null,
      impactSnapshot: {}
    };
    const tx = {
      ...emptyProjectionTx(readAt, [project]),
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([{ id: "bx-004" }])
      }
    };
    tx.operatingFact.findMany.mockImplementation(async (query: { where?: { sourceType?: unknown } }) =>
      query?.where?.sourceType ? [] : [fact]
    );
    tx.operatingImpactEntry.findMany.mockResolvedValue([costImpact]);
    tx.projectParticipatingCompany.findMany.mockResolvedValue([
      {
        projectId: project.id,
        companyEntityId: "co-xiongcheng",
        companyNameSnapshot: "云南雄程商贸有限公司",
        effectiveFrom: new Date("2026-01-01T00:00:00Z"),
        endedAt: null
      }
    ]);
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      overviewVisibility([project.id]) as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const projectView = await service.getProjectView("finance", { projectId: project.id });
    expect(projectView.operating.confirmedCostCents).toBe("548100");

    const companyView = await service.getProjectView("finance", {
      projectId: project.id,
      companyEntityId: "co-xiongcheng"
    });
    expect(companyView.operating.confirmedCostCents).toBe("0");
    expect(tx.projectAffiliateAssignment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          assignmentKind: "external_affiliate"
        })
      })
    );
  });

  it("P0-7c & P1-13: offline_paid_backfill appears in detail page and CSV export matching confirmedCost and company funds", async () => {
    const readAt = new Date("2026-12-10T02:00:00Z");
    const tx = {
      ...emptyProjectionTx(readAt, [project]),
      offlinePaidBackfillRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bf-export-1",
            code: "BL-20261209-001",
            projectId: project.id,
            businessType: "spot_procurement_payment",
            accountKind: "company",
            accountNameSnapshot: "雄程建行基本户",
            companyEntityId: "co-xiongcheng",
            openingTreatment: "post_opening_deduct",
            paidOn: "2026-12-09",
            paidAmountCents: 150000n,
            loanOffsetAmountCents: 0n,
            costCategoryCode: "material",
            payeeName: "建材商",
            summary: "线下零星采购",
            confirmedAt: new Date("2026-12-09T08:00:00Z")
          }
        ])
      },
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([
          { id: "co-xiongcheng", name: "云南雄程商贸有限公司" }
        ])
      }
    };
    tx.projectParticipatingCompany.findMany.mockResolvedValue([
      {
        projectId: project.id,
        companyEntityId: "co-xiongcheng",
        companyEntityVersionId: "co-xiongcheng-v1",
        companyNameSnapshot: "云南雄程商贸有限公司",
        effectiveFrom: new Date("2026-01-01T00:00:00Z"),
        endedAt: null
      }
    ]);
    const visibility = overviewVisibility([project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["finance_director"]]]));
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const detail = await service.getProjectDetailPage("finance", { projectId: project.id });
    expect(detail.projection.operating.confirmedCostCents).toBe("150000");
    expect(detail.projection.actualFunds.confirmedProjectOutflowsCents).toBe("150000");
    expect(detail.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        sourceTypeLabel: "线下已付补录",
        sourceBusinessCode: "BL-20261209-001",
        impactKindLabel: "已确认成本",
        signedImpactCents: "150000"
      }),
      expect.objectContaining({
        sourceTypeLabel: "线下已付补录",
        sourceBusinessCode: "BL-20261209-001",
        impactKindLabel: "我方公司项目资金减少",
        signedImpactCents: "-150000"
      })
    ]));

    const exported = await service.exportView(
      "finance",
      { scopeKind: "project", projectId: project.id },
      "password",
      "project_operating_ledger_detail"
    );
    const csv = await readUtf8Stream(exported.stream);
    expect(csv).toContain("BL-20261209-001");
    expect(csv).toContain("线下已付补录");
    expect(csv).toContain("云南雄程商贸有限公司");
    // Pure negative amount is NOT prefixed with single quote so Excel SUM works
    expect(csv).toContain(`"-1500.00"`);
    expect(csv).not.toContain(`"'-1500.00"`);
  });

  it("exports outbound_loan_write_off projects without 409 and guards non-numeric formula injection while leaving pure negative amounts numeric", async () => {
    const readAt = new Date("2026-12-16T02:00:00Z");
    const writeOffFact = {
      id: "fact-wo-1",
      projectId: project.id,
      sourceType: "outbound_loan_write_off",
      sourceBusinessId: "wo-1",
      sourceVersion: 1,
      sourceBusinessCode: "-SUM(A1:A2)",
      occurredAt: new Date("2026-12-15T04:00:00Z"),
      confirmedAt: new Date("2026-12-15T04:00:00Z"),
      affiliateBusinessPartyVersionId: "aff-1",
      affiliateNameSnapshot: "施工企业甲",
      factKind: "outbound_loan_write_off",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 250000n,
      numericProtocolVersion: 1,
      direction: "neutral",
      entryKind: "original",
      sourceSnapshot: { contractRelationship: "non_contract" },
      subjectSnapshot: {}
    };
    const writeOffImpact = {
      id: "imp-wo-1",
      factId: writeOffFact.id,
      projectId: project.id,
      sourceType: "outbound_loan_write_off",
      sourceBusinessId: "wo-1",
      impactKind: "confirmed_cost",
      amountCents: 250000n,
      numericProtocolVersion: 1,
      direction: "increase",
      costCategoryCode: "bad_debt_loss",
      fundPurpose: "=1+1",
      fact: writeOffFact
    };
    const tx = emptyProjectionTx(readAt, [project]);
    mockNoRefundCandidates(tx);
    tx.operatingFact.findMany.mockResolvedValue([writeOffFact]);
    tx.operatingImpactEntry.findMany.mockResolvedValue([writeOffImpact]);
    const visibility = overviewVisibility([project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([[project.id, ["finance_director"]]]));
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const exported = await service.exportView(
      "finance",
      { scopeKind: "project", projectId: project.id },
      "password",
      "project_operating_ledger_detail"
    );
    const csv = await readUtf8Stream(exported.stream);
    expect(csv).toContain("对外出借坏账核销");
    expect(csv).toContain("坏账核销损失");
    expect(csv).toContain(`"2500.00"`);
    // Formula strings starting with '-' or '=' MUST still be escaped with leading single quote!
    expect(csv).toContain(`"'-SUM(A1:A2)"`);
    expect(csv).toContain(`"'=1+1"`);
  });

  it("Wave 3A: 对外出借部分抵扣合同实付在退款与金额更正时不发生 409 崩溃并保持资金/应付守恒", async () => {
    const partialPayment = {
      ...payment,
      amountCents: 12000n,
      sourceSnapshot: {
        contractId: "con-offset",
        contractRelationship: "inside",
        outboundLoanOffset: {
          id: "olo-1",
          counterpartyKey: "party:supplier-1",
          offsetAmountCents: "4000",
          cashPaidCents: "8000",
          status: "confirmed"
        }
      },
      debtorSubjectKind: "participating_company",
      debtorSubjectId: "company-a"
    };
    const partialImpacts = [
      {
        ...impact,
        id: "imp-partial-cash",
        impactKind: "company_project_funds_decrease",
        amountCents: 8000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a-version"
      },
      {
        ...impact,
        id: "imp-partial-payable",
        impactKind: "payable_decrease",
        amountCents: 12000n,
        direction: "decrease",
        subjectKind: "downstream_counterparty",
        subjectId: "supplier-1"
      }
    ];
    const data = fixture("account-a", { correctedAmount: 10000n, refundAmount: 2000n });
    data.tx.operatingFact.findMany.mockImplementation(async (query: { where: { sourceBusinessId?: unknown; sourceType?: unknown } }) => {
      if (query.where.sourceBusinessId) return [partialPayment];
      if (query.where.sourceType) return [];
      return [partialPayment];
    });
    data.tx.operatingImpactEntry.findMany.mockReset().mockImplementation(async (query: { select?: { fact?: unknown } }) =>
      query.select?.fact
        ? partialImpacts.map((item) => ({ ...item, fact: partialPayment }))
        : partialImpacts
    );

    // 1) P0-7: amount correction (12000 -> 10000) reverses the 4000 outbound-loan offset and converts execution to pure cash (10000).
    //    With 2000 bank refund: confirmedProjectOutflowsCents = 10000, confirmedProjectInflowsCents = 2000, cumulativePaidCents = 10000, projectExternalPaidCents = 8000.
    const projectView = await data.service.getProjectView("finance", { projectId: project.id });
    expect(projectView.actualFunds.confirmedProjectOutflowsCents).toBe("10000");
    expect(projectView.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    expect(projectView.actualFunds.cumulativePaidCents).toBe("10000");
    expect(projectView.actualFunds.projectExternalPaidCents).toBe("8000");

    // 2) Detail page also succeeds without 409, and cash correction rows reflect original cash leg (+8000) vs post-reversal full-cash leg (-10000)
    const detail = await data.service.getProjectDetailPage("finance", { projectId: project.id });
    expect(detail.projection.actualFunds.projectExternalPaidCents).toBe("8000");
    expect(detail.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceTypeLabel: "付款退款", signedImpactCents: "2000" }),
      expect.objectContaining({ sourceTypeLabel: "付款更正", impactKindLabel: "冲回原付款", signedImpactCents: "8000" }),
      expect.objectContaining({ sourceTypeLabel: "付款更正", impactKindLabel: "更正后付款", signedImpactCents: "-10000" })
    ]));

    // 3) Company A subledger restores payable when Company A is both debtor and refund receiver
    const companyAView = await data.service.getProjectView("finance", {
      projectId: project.id,
      companyEntityId: "company-a"
    });
    // payable = -10000 (corrected payable_decrease) + 2000 (refund restoration) = -8000
    expect(companyAView.operating.payableCents).toBe("-8000");
  });

  it.each([
    ["corrected < originalOffset (1000 < 2500)", 1000n, "1000", "-1000"],
    ["corrected === originalOffset (2500 === 2500)", 2500n, "2500", "-2500"],
    ["corrected > originalOffset (3000 > 2500)", 3000n, "3000", "-3000"]
  ])(
    "P0-7: mixed outbound-loan offset reversed by amount correction projects exact pure-cash outflow without 409 for %s",
    async (_label, correctedAmount, expectedOutflow, expectedDetailCorrectedLeg) => {
      // Original mixed payment: 4000 = 1500 cash + 2500 outbound loan offset (cross-company proxy by company-a for debtor company-b).
      const mixedPayment = {
        ...payment,
        amountCents: 4000n,
        sourceSnapshot: {
          contractId: "con-p07",
          contractRelationship: "inside",
          outboundLoanOffset: {
            id: "olo-p07",
            counterpartyKey: "party:supplier-1",
            offsetAmountCents: "2500",
            cashPaidCents: "1500",
            status: "confirmed"
          }
        },
        debtorSubjectKind: "participating_company",
        debtorSubjectId: "company-b",
        actualPayerSubjectKind: "participating_company",
        actualPayerSubjectId: "company-a"
      };
      const mixedImpacts = [
        {
          ...impact,
          id: "imp-p07-1-cash",
          impactKind: "company_project_funds_decrease",
          amountCents: 1500n,
          direction: "decrease",
          subjectKind: "participating_company",
          subjectId: "company-a-version"
        },
        {
          ...impact,
          id: "imp-p07-2-payable",
          impactKind: "payable_decrease",
          amountCents: 4000n,
          direction: "decrease",
          subjectKind: "downstream_counterparty",
          subjectId: "supplier-1"
        },
        {
          ...impact,
          id: "imp-p07-3-proxy",
          impactKind: "inter_subject_balance_increase",
          amountCents: 1500n,
          direction: "increase",
          subjectKind: "participating_company",
          subjectId: "company-a-version"
        }
      ];
      const data = fixture("account-a", {
        originalAmount: 4000n,
        correctedAmount,
        noRefund: true
      });
      data.tx.operatingFact.findMany.mockImplementation(
        async (query: { where: { sourceBusinessId?: unknown; sourceType?: unknown } }) => {
          if (query.where.sourceBusinessId) return [mixedPayment];
          if (query.where.sourceType) return [];
          return [mixedPayment];
        }
      );
      data.tx.operatingImpactEntry.findMany.mockReset().mockImplementation(
        async (query: { select?: { fact?: unknown } }) =>
          query.select?.fact
            ? mixedImpacts.map((item) => ({ ...item, fact: mixedPayment }))
            : mixedImpacts
      );

      const startFactsSpy = jest.spyOn(OperatingProjectionStreamAccumulator.prototype, "startFacts");
      try {
        const view = await data.service.getProjectView("finance", { projectId: project.id });
        expect(view.actualFunds.confirmedProjectOutflowsCents).toBe(expectedOutflow);
        expect(view.actualFunds.projectExternalPaidCents).toBe(expectedOutflow);
        expect(view.operating.payableCents).toBe(`-${correctedAmount.toString()}`);

        // P0-7 × 1A: 传给 reducer 的内存事实副本必须标为 reversed，杜绝原抵扣与更正后现金双算；且原事实对象不得被原地篡改。
        const forwardedPaymentFacts = startFactsSpy.mock.calls
          .flatMap(([batch]) => batch)
          .filter((item) => item.sourceType === "payment_execution");
        expect(forwardedPaymentFacts).toHaveLength(1);
        expect(
          ((forwardedPaymentFacts[0].sourceSnapshot as Record<string, unknown>).outboundLoanOffset as Record<string, unknown>).status
        ).toBe("reversed");
        expect(mixedPayment.sourceSnapshot.outboundLoanOffset.status).toBe("confirmed");
      } finally {
        startFactsSpy.mockRestore();
      }

      const detail = await data.service.getProjectDetailPage("finance", { projectId: project.id });
      expect(detail.projection.actualFunds.confirmedProjectOutflowsCents).toBe(expectedOutflow);
      expect(detail.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceTypeLabel: "付款更正",
            impactKindLabel: "冲回原付款",
            signedImpactCents: "1500"
          }),
          expect.objectContaining({
            sourceTypeLabel: "付款更正",
            impactKindLabel: "更正后付款",
            signedImpactCents: expectedDetailCorrectedLeg
          })
        ])
      );
    }
  );

  it("P0-7: date-only correction on mixed outbound-loan offset keeps offset active while moved-into-cutoff amount correction (< offset) projects pure cash without 409", async () => {
    const originalPaidAt = new Date("2026-11-23T00:00:00.000Z");
    const mixedPayment = {
      ...payment,
      amountCents: 4000n,
      occurredAt: originalPaidAt,
      confirmedAt: readAt,
      sourceSnapshot: {
        contractId: "con-p07-move",
        contractRelationship: "inside",
        outboundLoanOffset: {
          id: "olo-p07-move",
          counterpartyKey: "party:supplier-1",
          offsetAmountCents: "2500",
          cashPaidCents: "1500",
          status: "confirmed"
        }
      }
    };
    const mixedImpacts = [
      {
        ...impact,
        id: "imp-p07-move-cash",
        impactKind: "company_project_funds_decrease",
        amountCents: 1500n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a-version"
      },
      {
        ...impact,
        id: "imp-p07-move-payable",
        impactKind: "payable_decrease",
        amountCents: 4000n,
        direction: "decrease",
        subjectKind: "downstream_counterparty",
        subjectId: "supplier-1"
      }
    ];

    // Case A: date-only correction (4000 -> 4000) moved from 11-23 into 11-20 => offset stays active, cash outflow = 1500
    const dateOnlyData = fixture("account-a", {
      originalAmount: 4000n,
      correctedAmount: 4000n,
      originalPaidAt,
      correctedPaidAt: paidAt,
      noRefund: true
    });
    dateOnlyData.tx.operatingFact.findMany.mockImplementation(
      async (query: { where: { sourceBusinessId?: unknown; sourceType?: unknown; occurredAt?: { lte: Date }; OR?: Array<{ occurredAt: { lte: Date } }> } }) => {
        if (query.where.sourceBusinessId) return [mixedPayment];
        if (query.where.sourceType) return [];
        const inWindow = query.where.OR
          ? query.where.OR.some((branch) => originalPaidAt <= branch.occurredAt.lte)
          : !query.where.occurredAt || originalPaidAt <= query.where.occurredAt.lte;
        return inWindow ? [mixedPayment] : [];
      }
    );
    dateOnlyData.tx.operatingImpactEntry.findMany.mockReset().mockImplementation(
      async (query: { select?: { fact?: unknown } }) =>
        query.select?.fact ? [] : mixedImpacts
    );
    const startFactsSpy = jest.spyOn(OperatingProjectionStreamAccumulator.prototype, "startFacts");
    try {
      const dateOnlyView = await dateOnlyData.service.getProjectView("finance", {
        projectId: project.id,
        asOf: "2026-11-21"
      });
      expect(dateOnlyView.actualFunds.confirmedProjectOutflowsCents).toBe("1500");
      const dateOnlyForwarded = startFactsSpy.mock.calls
        .flatMap(([batch]) => batch)
        .filter((item) => item.sourceType === "payment_execution");
      expect(dateOnlyForwarded).toHaveLength(1);
      expect(
        ((dateOnlyForwarded[0].sourceSnapshot as Record<string, unknown>).outboundLoanOffset as Record<string, unknown>).status
      ).toBe("confirmed");
      startFactsSpy.mockClear();

      // Case B: amount + date correction (4000 -> 1000 < offset 2500) moved from 11-23 into 11-20 => offset reversed, cash outflow = 1000 without 409!
      const movedAmountData = fixture("account-a", {
        originalAmount: 4000n,
        correctedAmount: 1000n,
        originalPaidAt,
        correctedPaidAt: paidAt,
        noRefund: true
      });
      movedAmountData.tx.operatingFact.findMany.mockImplementation(
        async (query: { where: { sourceBusinessId?: unknown; sourceType?: unknown; occurredAt?: { lte: Date }; OR?: Array<{ occurredAt: { lte: Date } }> } }) => {
          if (query.where.sourceBusinessId) return [mixedPayment];
          if (query.where.sourceType) return [];
          const inWindow = query.where.OR
            ? query.where.OR.some((branch) => originalPaidAt <= branch.occurredAt.lte)
            : !query.where.occurredAt || originalPaidAt <= query.where.occurredAt.lte;
          return inWindow ? [mixedPayment] : [];
        }
      );
      movedAmountData.tx.operatingImpactEntry.findMany.mockReset().mockImplementation(
        async (query: { select?: { fact?: unknown } }) =>
          query.select?.fact ? [] : mixedImpacts
      );
      const movedAmountView = await movedAmountData.service.getProjectView("finance", {
        projectId: project.id,
        asOf: "2026-11-21"
      });
      expect(movedAmountView.actualFunds.confirmedProjectOutflowsCents).toBe("1000");
      expect(movedAmountView.operating.payableCents).toBe("-1000");
      const movedAmountForwarded = startFactsSpy.mock.calls
        .flatMap(([batch]) => batch)
        .filter((item) => item.sourceType === "payment_execution");
      expect(movedAmountForwarded).toHaveLength(1);
      expect(
        ((movedAmountForwarded[0].sourceSnapshot as Record<string, unknown>).outboundLoanOffset as Record<string, unknown>).status
      ).toBe("reversed");
      expect(mixedPayment.sourceSnapshot.outboundLoanOffset.status).toBe("confirmed");
      startFactsSpy.mockClear();

      // Case C: date-only correction moves an in-window mixed offset execution OUT of cutoff => memory fact marked reversed
      const inWindowPayment = { ...mixedPayment, occurredAt: paidAt };
      const movedOutData = fixture("account-a", {
        originalAmount: 4000n,
        correctedAmount: 4000n,
        originalPaidAt: paidAt,
        correctedPaidAt: originalPaidAt,
        noRefund: true
      });
      movedOutData.tx.operatingFact.findMany.mockImplementation(
        async (query: { where: { sourceBusinessId?: unknown; sourceType?: unknown } }) => {
          if (query.where.sourceBusinessId) return [inWindowPayment];
          if (query.where.sourceType) return [];
          return [inWindowPayment];
        }
      );
      movedOutData.tx.operatingImpactEntry.findMany.mockReset().mockImplementation(
        async (query: { select?: { fact?: unknown } }) =>
          query.select?.fact
            ? mixedImpacts.map((item) => ({ ...item, fact: inWindowPayment }))
            : mixedImpacts
      );
      const movedOutView = await movedOutData.service.getProjectView("finance", {
        projectId: project.id,
        asOf: "2026-11-21"
      });
      expect(movedOutView.actualFunds.confirmedProjectOutflowsCents).toBe("0");
      const movedOutForwarded = startFactsSpy.mock.calls
        .flatMap(([batch]) => batch)
        .filter((item) => item.sourceType === "payment_execution");
      expect(movedOutForwarded).toHaveLength(1);
      expect(
        ((movedOutForwarded[0].sourceSnapshot as Record<string, unknown>).outboundLoanOffset as Record<string, unknown>).status
      ).toBe("reversed");
    } finally {
      startFactsSpy.mockRestore();
    }
  });

  it("P0-7: multi-step correction chain (4000 -> 3000 reversing offset, then 3000 -> 2000) telescopes cash legs cleanly on detail page", async () => {
    const mixedPayment = {
      ...payment,
      amountCents: 4000n,
      sourceSnapshot: {
        contractId: "con-p07-chain",
        contractRelationship: "inside",
        outboundLoanOffset: {
          id: "olo-p07-chain",
          counterpartyKey: "party:supplier-1",
          offsetAmountCents: "2500",
          cashPaidCents: "1500",
          status: "confirmed"
        }
      }
    };
    const mixedImpacts = [
      {
        ...impact,
        id: "imp-p07-chain-1-cash",
        impactKind: "company_project_funds_decrease",
        amountCents: 1500n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a-version"
      },
      {
        ...impact,
        id: "imp-p07-chain-2-payable",
        impactKind: "payable_decrease",
        amountCents: 4000n,
        direction: "decrease",
        subjectKind: "downstream_counterparty",
        subjectId: "supplier-1"
      }
    ];
    const data = fixture("account-a", {
      originalAmount: 4000n,
      correctedAmount: 3000n,
      noRefund: true
    });
    const chainRows = [
      {
        id: "correction-1",
        paymentExecutionId: "execution-a",
        originalAmountCents: 4000n,
        correctedAmountCents: 3000n,
        originalPaidAt: paidAt,
        correctedPaidAt: paidAt,
        confirmedAt: new Date("2026-11-21T01:00:00.000Z")
      },
      {
        id: "correction-2",
        paymentExecutionId: "execution-a",
        originalAmountCents: 3000n,
        correctedAmountCents: 2000n,
        originalPaidAt: paidAt,
        correctedPaidAt: paidAt,
        confirmedAt: new Date("2026-11-21T02:00:00.000Z")
      }
    ];
    data.tx.paymentExecutionCorrection.findMany.mockResolvedValue(chainRows);
    const baseQueryRaw = data.tx.$queryRaw.getMockImplementation()!;
    data.tx.$queryRaw.mockImplementation(async (query: { sql?: string; values?: unknown[] }) => {
      if (query.sql?.includes(") synthetic")) {
        return [
          { source: "correction", id: "correction-1:corrected", occurredAt: paidAt },
          { source: "correction", id: "correction-1:original", occurredAt: paidAt },
          { source: "correction", id: "correction-2:corrected", occurredAt: paidAt },
          { source: "correction", id: "correction-2:original", occurredAt: paidAt }
        ];
      }
      return baseQueryRaw(query);
    });
    data.tx.operatingFact.findMany.mockImplementation(
      async (query: { where: { sourceBusinessId?: unknown; sourceType?: unknown } }) => {
        if (query.where.sourceBusinessId) return [mixedPayment];
        if (query.where.sourceType) return [];
        return [mixedPayment];
      }
    );
    data.tx.operatingImpactEntry.findMany.mockReset().mockImplementation(
      async (query: { select?: { fact?: unknown } }) =>
        query.select?.fact
          ? mixedImpacts.map((item) => ({ ...item, fact: mixedPayment }))
          : mixedImpacts
    );

    const view = await data.service.getProjectView("finance", { projectId: project.id });
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("2000");
    expect(view.operating.payableCents).toBe("-2000");

    const detail = await data.service.getProjectDetailPage("finance", { projectId: project.id });
    const correctionItems = detail.items.filter((item) => item.sourceTypeLabel === "付款更正");
    expect(correctionItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ impactKindLabel: "冲回原付款", signedImpactCents: "1500" }),
        expect.objectContaining({ impactKindLabel: "更正后付款", signedImpactCents: "-3000" }),
        expect.objectContaining({ impactKindLabel: "冲回原付款", signedImpactCents: "3000" }),
        expect.objectContaining({ impactKindLabel: "更正后付款", signedImpactCents: "-2000" })
      ])
    );
    // Exact telescoping conservation: original(-1500) + sum(corrections = +1500 - 3000 + 3000 - 2000 = -500) = -2000
    const correctionSum = correctionItems.reduce(
      (sum, item) => sum + BigInt(item.signedImpactCents as string),
      0n
    );
    expect(-1500n + correctionSum).toBe(-2000n);

    // Filtered sourceType=payment_execution_correction must also reflect post-reversal cash delta (+500)
    const correctionOnlyView = await data.service.getProjectView("finance", {
      projectId: project.id,
      sourceType: "payment_execution_correction"
    });
    expect(correctionOnlyView.actualFunds.projectExternalPaidCents).toBe("500");
  });

  it("P0-7: refund exceeding original cashPaid succeeds after amount correction reverses outbound loan offset", async () => {
    const mixedPayment = {
      ...payment,
      amountCents: 4000n,
      sourceSnapshot: {
        contractId: "con-p07-refund",
        contractRelationship: "inside",
        outboundLoanOffset: {
          id: "olo-p07-refund",
          counterpartyKey: "party:supplier-1",
          offsetAmountCents: "2500",
          cashPaidCents: "1500",
          status: "confirmed"
        }
      }
    };
    const mixedImpacts = [
      {
        ...impact,
        id: "imp-p07-ref-1-cash",
        impactKind: "company_project_funds_decrease",
        amountCents: 1500n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a-version"
      },
      {
        ...impact,
        id: "imp-p07-ref-2-payable",
        impactKind: "payable_decrease",
        amountCents: 4000n,
        direction: "decrease",
        subjectKind: "downstream_counterparty",
        subjectId: "supplier-1"
      }
    ];
    // Original: 4000 (cash 1500 + offset 2500) -> corrected to 3000 (offset reversed, cash = 3000) -> refund 2000 (> original cash 1500, <= corrected cash 3000)
    const data = fixture("account-a", {
      originalAmount: 4000n,
      correctedAmount: 3000n
    });
    data.tx.operatingFact.findMany.mockImplementation(
      async (query: { where: { sourceBusinessId?: unknown; sourceType?: unknown } }) => {
        if (query.where.sourceBusinessId) return [mixedPayment];
        if (query.where.sourceType) return [];
        return [mixedPayment];
      }
    );
    data.tx.operatingImpactEntry.findMany.mockReset().mockImplementation(
      async (query: { select?: { fact?: unknown } }) =>
        query.select?.fact
          ? mixedImpacts.map((item) => ({ ...item, fact: mixedPayment }))
          : mixedImpacts
    );

    const view = await data.service.getProjectView("finance", { projectId: project.id });
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("3000");
    expect(view.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    expect(view.actualFunds.projectExternalPaidCents).toBe("1000");
  });

  it("Wave 3A: 对外出借全额抵扣（0 元现金）在更正付款日期（含跨截止日移入）时不发生 409 崩溃", async () => {
    const originalPaidAt = new Date("2026-11-23T00:00:00.000Z");
    const fullOffsetPayment = {
      ...payment,
      amountCents: 12000n,
      occurredAt: originalPaidAt,
      confirmedAt: readAt,
      sourceSnapshot: {
        contractId: "con-full-offset",
        contractRelationship: "inside",
        outboundLoanOffset: {
          id: "olo-full",
          counterpartyKey: "party:supplier-1",
          offsetAmountCents: "12000",
          cashPaidCents: "0",
          status: "confirmed"
        }
      }
    };
    const fullOffsetPayableImpact = {
      ...impact,
      id: "imp-full-payable",
      impactKind: "payable_decrease",
      amountCents: 12000n,
      direction: "decrease",
      subjectKind: "downstream_counterparty",
      subjectId: "supplier-1"
    };
    const data = fixture("account-a", {
      originalPaidAt,
      correctedPaidAt: paidAt,
      correctedAmount: 12000n,
      noRefund: true
    });
    data.tx.operatingFact.findMany.mockImplementation(async (query: { where: { sourceBusinessId?: unknown; sourceType?: unknown; occurredAt?: { lte: Date }; OR?: Array<{ occurredAt: { lte: Date } }> } }) => {
      if (query.where.sourceBusinessId) return [fullOffsetPayment];
      if (query.where.sourceType) return [];
      const inWindow = query.where.OR
        ? query.where.OR.some((branch) => originalPaidAt <= branch.occurredAt.lte)
        : !query.where.occurredAt || originalPaidAt <= query.where.occurredAt.lte;
      return inWindow ? [fullOffsetPayment] : [];
    });
    data.tx.operatingImpactEntry.findMany.mockReset().mockImplementation(async (query: { select?: { fact?: unknown } }) =>
      query.select?.fact ? [] : [fullOffsetPayableImpact]
    );

    // Date-corrected from 11-23 -> 11-20; reading asOf 11-21 moves the 0-cash payable_decrease into cutoff without 409!
    const view = await data.service.getProjectView("finance", { projectId: project.id, asOf: "2026-11-21" });
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(view.actualFunds.cumulativePaidCents).toBe("12000");
    expect(view.actualFunds.projectExternalPaidCents).toBe("12000");
    expect(view.operating.payableCents).toBe("-12000");

    const detail = await data.service.getProjectDetailPage("finance", { projectId: project.id, asOf: "2026-11-21" });
    expect(detail.projection.actualFunds.confirmedProjectOutflowsCents).toBe("0");
  });

  it("Wave 3B: getCompanyView deducts bank refund from company projectExternalPaid and restores debtor payable while keeping cross-company refund conservation", async () => {
    const paymentWithDebtor = {
      ...payment,
      debtorSubjectKind: "participating_company",
      debtorSubjectId: "company-a"
    };
    const impactsWithPayable = [
      {
        ...impact,
        id: "imp-w3b-cash",
        impactKind: "company_project_funds_decrease",
        amountCents: 12000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a-version"
      },
      {
        ...impact,
        id: "imp-w3b-payable",
        impactKind: "payable_decrease",
        amountCents: 12000n,
        direction: "decrease",
        subjectKind: "downstream_counterparty",
        subjectId: "supplier-1"
      }
    ];

    const buildCompanyFixture = (refundAccountId: string) => {
      const data = fixture(refundAccountId);
      const raw = data.tx.$queryRaw;
      data.tx.$queryRaw = jest.fn(async (query: { sql?: string; values?: unknown[] }) =>
        query.sql?.includes('SELECT DISTINCT candidate."projectId"')
          ? [{ projectId: project.id }]
          : raw(query)
      );
      data.tx.operatingFact.findMany.mockImplementation(
        async (query: { where: { sourceBusinessId?: unknown; sourceType?: unknown } }) => {
          if (query.where.sourceBusinessId) return [paymentWithDebtor];
          if (query.where.sourceType) return [];
          return [paymentWithDebtor];
        }
      );
      data.tx.operatingImpactEntry.findMany
        .mockReset()
        .mockImplementation(async (query: { select?: { fact?: unknown } }) =>
          query.select?.fact
            ? impactsWithPayable.map((item) => ({ ...item, fact: paymentWithDebtor }))
            : impactsWithPayable
        );
      return data;
    };

    // Case 1: Company A paid 12,000 and received 2,000 bank refund into its own account (account-a)
    const ownRefundA = await buildCompanyFixture("account-a").service.getCompanyView("finance", {
      companyEntityId: "company-a"
    });
    expect(ownRefundA.actualFunds.confirmedProjectOutflowsCents).toBe("12000");
    expect(ownRefundA.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    // Company view MUST deduct the 2,000 bank refund from projectExternalPaid (12,000 - 2,000 = 10,000)
    expect(ownRefundA.actualFunds.projectExternalPaidCents).toBe("10000");
    // And restore debtor Company A's payable (-12,000 + 2,000 = -10,000)
    expect(ownRefundA.operating.payableCents).toBe("-10000");

    // Case 2: Company A paid 12,000, bank refunded 2,000 into Company B's account (account-b)
    const crossA = await buildCompanyFixture("account-b").service.getCompanyView("finance", {
      companyEntityId: "company-a"
    });
    const crossB = await buildCompanyFixture("account-b").service.getCompanyView("finance", {
      companyEntityId: "company-b"
    });
    expect(crossA.actualFunds.projectExternalPaidCents).toBe("12000");
    expect(crossB.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    expect(crossB.actualFunds.projectExternalPaidCents).toBe("-2000");
    // Conservation: 12,000 + (-2,000) === 10,000 project net external paid; Company B's payable is NOT falsely restored
    expect(
      BigInt(crossA.actualFunds.projectExternalPaidCents) +
        BigInt(crossB.actualFunds.projectExternalPaidCents)
    ).toBe(10000n);
    expect(crossB.operating.payableCents).toBe("0");
  });

  it("R1 Audit Item 5: deduplicates synthetic offline_paid_backfill employee loans already covered by persisted employee_project_loan_entry facts", async () => {
    const project = { id: "project-opb-dedup", code: "XM-OPB", name: "补录去重测试项目" };
    const storedLoanFactByLoanId = {
      id: "fact-loan-by-id",
      projectId: project.id,
      sourceType: "employee_project_loan_entry",
      sourceBusinessId: "loan-entry-1",
      sourceVersion: 1,
      sourceBusinessCode: "JK-001",
      occurredAt: new Date("2026-08-05T04:00:00.000Z"),
      confirmedAt: new Date("2026-08-05T04:00:00.000Z"),
      createdAt: new Date("2026-08-05T04:00:00.000Z"),
      affiliateBusinessPartyVersionId: "aff-v1",
      affiliateNameSnapshot: "施工企业甲",
      factKind: "employee_loan",
      operatingLevel: "participating_company",
      evidenceLevel: "A",
      amountCents: 100_000n,
      amountYuan: null,
      numericProtocolVersion: 1,
      direction: "outflow",
      entryKind: "original",
      sourceSnapshot: { entryType: "disbursement" },
      subjectSnapshot: {},
      status: "confirmed"
    };
    const storedLoanFactBySnapshot = {
      ...storedLoanFactByLoanId,
      id: "fact-loan-by-snap",
      sourceBusinessId: "loan-entry-legacy-other",
      sourceBusinessCode: "JK-002",
      amountCents: 50_000n,
      sourceSnapshot: { entryType: "disbursement", sourceOfflineBackfillId: "opb-covered-snap" }
    };
    const storedImpacts = [
      {
        id: "imp-loan-1-rec",
        factId: storedLoanFactByLoanId.id,
        sourceType: storedLoanFactByLoanId.sourceType,
        sourceBusinessId: storedLoanFactByLoanId.sourceBusinessId,
        impactKind: "receivable_increase",
        amountCents: 100_000n,
        amountYuan: null,
        numericProtocolVersion: 1,
        direction: "increase",
        subjectRole: "creditor",
        subjectKind: "participating_company",
        subjectId: "co-1",
        costCategoryCode: null,
        fundPurpose: null,
        description: "员工借款挂账1"
      },
      {
        id: "imp-loan-1-cash",
        factId: storedLoanFactByLoanId.id,
        sourceType: storedLoanFactByLoanId.sourceType,
        sourceBusinessId: storedLoanFactByLoanId.sourceBusinessId,
        impactKind: "company_project_funds_decrease",
        amountCents: 100_000n,
        amountYuan: null,
        numericProtocolVersion: 1,
        direction: "decrease",
        subjectRole: "actual_payer",
        subjectKind: "participating_company",
        subjectId: "co-1",
        costCategoryCode: null,
        fundPurpose: null,
        description: "员工借款放款1"
      },
      {
        id: "imp-loan-2-rec",
        factId: storedLoanFactBySnapshot.id,
        sourceType: storedLoanFactBySnapshot.sourceType,
        sourceBusinessId: storedLoanFactBySnapshot.sourceBusinessId,
        impactKind: "receivable_increase",
        amountCents: 50_000n,
        amountYuan: null,
        numericProtocolVersion: 1,
        direction: "increase",
        subjectRole: "creditor",
        subjectKind: "participating_company",
        subjectId: "co-1",
        costCategoryCode: null,
        fundPurpose: null,
        description: "员工借款挂账2"
      },
      {
        id: "imp-loan-2-cash",
        factId: storedLoanFactBySnapshot.id,
        sourceType: storedLoanFactBySnapshot.sourceType,
        sourceBusinessId: storedLoanFactBySnapshot.sourceBusinessId,
        impactKind: "company_project_funds_decrease",
        amountCents: 50_000n,
        amountYuan: null,
        numericProtocolVersion: 1,
        direction: "decrease",
        subjectRole: "actual_payer",
        subjectKind: "participating_company",
        subjectId: "co-1",
        costCategoryCode: null,
        fundPurpose: null,
        description: "员工借款放款2"
      }
    ];
    const readAt = new Date("2026-08-10T00:00:00.000Z");
    const tx = {
      ...emptyProjectionTx(readAt, [project]),
      offlinePaidBackfillRecord: {
        findMany: jest.fn().mockResolvedValue([
          // Covered via loanEntryId === "loan-entry-1" -> MUST be skipped
          {
            id: "opb-covered-loan-id",
            code: "XXBL-01",
            projectId: project.id,
            businessType: "employee_loan",
            accountKind: "company",
            accountNameSnapshot: "甲公司",
            companyEntityId: "co-1",
            openingTreatment: "post_opening_deduct",
            paidOn: "2026-08-05",
            paidAmountCents: 100_000n,
            loanOffsetAmountCents: 0n,
            loanRepaidAmountCents: 0n,
            remainingLoanAmountCents: 100_000n,
            costCategoryCode: null,
            payeeName: "员工甲",
            summary: "已落盘员工借款1",
            loanEntryId: "loan-entry-1",
            confirmedAt: new Date("2026-08-05T04:00:00.000Z")
          },
          // Covered via sourceSnapshot.sourceOfflineBackfillId === "opb-covered-snap" -> MUST be skipped
          {
            id: "opb-covered-snap",
            code: "XXBL-02",
            projectId: project.id,
            businessType: "employee_loan",
            accountKind: "company",
            accountNameSnapshot: "甲公司",
            companyEntityId: "co-1",
            openingTreatment: "post_opening_deduct",
            paidOn: "2026-08-05",
            paidAmountCents: 50_000n,
            loanOffsetAmountCents: 0n,
            loanRepaidAmountCents: 0n,
            remainingLoanAmountCents: 50_000n,
            costCategoryCode: null,
            payeeName: "员工乙",
            summary: "已落盘员工借款2",
            loanEntryId: null,
            confirmedAt: new Date("2026-08-05T04:00:00.000Z")
          },
          // NOT covered by any OperatingFact -> MUST still be projected (+20,000)
          {
            id: "opb-uncovered",
            code: "XXBL-03",
            projectId: project.id,
            businessType: "employee_loan",
            accountKind: "company",
            accountNameSnapshot: "甲公司",
            companyEntityId: "co-1",
            openingTreatment: "post_opening_deduct",
            paidOn: "2026-08-06",
            paidAmountCents: 20_000n,
            loanOffsetAmountCents: 0n,
            loanRepaidAmountCents: 0n,
            remainingLoanAmountCents: 20_000n,
            costCategoryCode: null,
            payeeName: "员工丙",
            summary: "未落盘员工借款3",
            loanEntryId: "loan-entry-new",
            confirmedAt: new Date("2026-08-06T04:00:00.000Z")
          }
        ])
      },
      companyEntity: { findMany: jest.fn().mockResolvedValue([{ id: "co-1", name: "甲公司" }]) }
    };
    tx.projectParticipatingCompany.findMany.mockResolvedValue([
      {
        projectId: project.id,
        companyEntityId: "co-1",
        companyEntityVersionId: "co-1-v1",
        companyNameSnapshot: "甲公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        endedAt: null
      }
    ]);
    tx.operatingFact.findMany.mockImplementation(
      async (query: { where?: { sourceType?: unknown } }) => {
        if (query?.where?.sourceType) return [];
        return [storedLoanFactByLoanId, storedLoanFactBySnapshot];
      }
    );
    tx.operatingImpactEntry.findMany.mockResolvedValue(storedImpacts);
    const visibility = overviewVisibility([project.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([[project.id, ["finance_director"]]])
    );
    const service = new OperatingProjectionService(
      { $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );
    const view = await service.getProjectView("finance-1", { projectId: project.id });

    // Total receivable & cash pool decrease must be 100,000 + 50,000 + 20,000 = 170,000 (NOT 320,000 double-counted!),
    // while employee loan disbursements do not inflate confirmedProjectOutflowsCents (P0-2).
    expect(view.operating.receivableCents).toBe("170000");
    expect(view.actualFunds.companyProjectFundsCents).toBe("-170000");
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(view.actualFunds.cumulativePaidCents).toBe("0");
  });

  it("P0-2: projects uncovered Pre-Wave-3A zero-settlement pure-advance ContractTakeover read-side fallback and skips takeovers already covered by OperatingFact", async () => {
    const proj = { id: "project-w3a-adv", code: "XM-ADV", name: "纯预付兜底测试项目" };
    const readAt = new Date("2026-12-30T00:00:00.000Z");
    const coveredFact = {
      id: "fact-tk-covered",
      projectId: proj.id,
      sourceType: "contract_takeover_historical_payment",
      sourceBusinessId: "simple-opening-paid:tk-covered",
      sourceVersion: 1,
      sourceBusinessCode: "HT-COV/历史期初已付",
      occurredAt: new Date("2026-08-01T00:00:00.000Z"),
      confirmedAt: new Date("2026-08-01T00:00:00.000Z"),
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
      affiliateBusinessPartyVersionId: "aff-v1",
      affiliateNameSnapshot: "施工企业甲",
      factKind: "downstream_payment",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 20_000n,
      amountYuan: null,
      numericProtocolVersion: 1,
      direction: "outflow",
      entryKind: "original",
      sourceSnapshot: {
        simpleOpeningPaidMode: "advance_opening_paid",
        takeoverId: "tk-covered",
        contractRelationship: "inside"
      },
      subjectSnapshot: {},
      status: "confirmed"
    };
    const coveredImpact = {
      id: "imp-tk-covered",
      factId: coveredFact.id,
      sourceType: coveredFact.sourceType,
      sourceBusinessId: coveredFact.sourceBusinessId,
      impactKind: "evidence_gap_notice",
      amountCents: 20_000n,
      amountYuan: null,
      numericProtocolVersion: 1,
      direction: "notice",
      subjectRole: "payee",
      subjectKind: "downstream_counterparty",
      subjectId: "party-1",
      costCategoryCode: null,
      fundPurpose: null,
      description: "历史纯预付已落盘"
    };
    const tx = {
      ...emptyProjectionTx(readAt, [proj]),
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-covered",
            projectId: proj.id,
            contractId: "con-cov",
            contractVersionId: "cv-cov",
            historicalAdvancePaidCents: 20_000n,
            historicalPaidCents: 0n,
            historicalSettledCents: 0n,
            activatedAt: new Date("2026-08-01T00:00:00.000Z"),
            historicalBalanceConfirmedAt: new Date("2026-08-01T00:00:00.000Z")
          },
          {
            id: "tk-uncovered-pre-w3a",
            projectId: proj.id,
            contractId: "con-uncov",
            contractVersionId: "cv-uncov",
            historicalAdvancePaidCents: 10_200_000n,
            historicalPaidCents: 0n,
            historicalSettledCents: 0n,
            activatedAt: new Date("2026-08-01T00:00:00.000Z"),
            historicalBalanceConfirmedAt: new Date("2026-08-01T00:00:00.000Z")
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "con-uncov", code: "CHYB-材-2026-025", name: "纯预付材料合同", counterparty: "供应商甲", contractTypeKey: "material_purchase" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-uncov",
            signingSubjectType: "our_company",
            settlementMode: "settlement_required",
            companyEntityIdSnapshot: "co-1",
            companyEntityVersionId: "co-v1",
            affiliateAssignmentId: null,
            affiliateBusinessPartyVersionId: null,
            draftData: { historicalTakeover: true, relationship: "inside", simpleTakeover: { entry: "simple_takeover" } }
          }
        ])
      }
    };
    tx.operatingFact.findMany.mockImplementation(
      async (query: { where?: { sourceType?: unknown } }) => {
        if (query?.where?.sourceType) return [];
        return [coveredFact];
      }
    );
    tx.operatingImpactEntry.findMany.mockResolvedValue([coveredImpact]);
    const visibility = overviewVisibility([proj.id]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([[proj.id, ["finance_director"]]])
    );
    const service = new OperatingProjectionService(
      { $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx)) } as never,
      visibility as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const view = await service.getProjectView("finance-1", { projectId: proj.id });
    // Covered (20,000) + uncovered fallback (10,200,000) = 10,220,000 (covered NOT double-counted!)
    expect(view.actualFunds.historicalOpeningPaidCents).toBe("10220000");
    expect(view.actualFunds.cumulativePaidCents).toBe("10220000");
    expect(view.actualFunds.projectExternalPaidCents).toBe("10220000");
  });
});
