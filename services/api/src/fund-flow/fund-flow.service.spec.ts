import { Prisma } from "@prisma/client";
import { chinaDateOnly } from "@jiangkong/shared-domain";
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
  entryKind?: string;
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

type MockPaymentExecutionRefund = {
  id: string;
  executionType?: string;
  paymentExecutionId?: string | null;
  paymentRequestId?: string | null;
  expenseClaimPaymentExecutionId?: string | null;
  spotProcurementPaymentExecutionId?: string | null;
  companyTransferReturnEventId?: string | null;
  projectId?: string | null;
  accountId?: string | null;
  amountCents: bigint;
  receivedAt: Date;
  reason?: string | null;
  evidenceReference?: string | null;
  recordedByUserId?: string | null;
  createdAt?: Date;
};

type MockProjectCashReturn = {
  id: string;
  code: string;
  status: string;
  openingTreatment: string;
  attributionScope?: string;
  projectId: string | null;
  accountId: string;
  counterpartyName: string | null;
  contractCodeSnapshot?: string | null;
  netCashReceivedCents: bigint;
  receivedOn: string;
  note: string | null;
  createdByUserId: string;
  confirmedByUserId: string | null;
  createdAt: Date;
  reversedAt: Date | null;
};

type MockNonOperatingIncome = {
  id: string;
  code: string;
  status: string;
  openingTreatment: string;
  accountId: string;
  accountKind: string;
  accountNameSnapshot: string;
  companyEntityId: string | null;
  projectId: string | null;
  incomeCategory: string;
  payerName: string;
  amountCents: bigint;
  receivedOn: string;
  note: string | null;
  createdByUserId: string;
  confirmedByUserId: string | null;
  createdAt: Date;
  reversedAt: Date | null;
};

type MockOfflinePaidBackfill = {
  id: string;
  code: string;
  status: string;
  businessType: string;
  accountId: string;
  accountKind: string;
  accountNameSnapshot: string;
  companyEntityId: string | null;
  openingTreatment: string;
  paidOn: string;
  paidAmountCents: bigint;
  projectId: string | null;
  payeeName: string;
  summary: string;
  reason: string;
  loanEntryId: string | null;
  createdByUserId: string;
  createdByNameSnapshot?: string | null;
  confirmedByUserId: string | null;
  confirmedByNameSnapshot?: string | null;
  createdAt: Date;
  reversedAt: Date | null;
};

function makeSqlAndJsParityHarness(
  facts: MockFact[],
  paymentExecutions: Array<{
    id: string;
    paymentRequestId: string;
    companyEntityIdSnapshot?: string | null;
    companyEntityNameSnapshot?: string | null;
  }> = [],
  extras: {
    users?: Array<{ id: string; name: string }>;
    companies?: Array<{ id: string; name: string }>;
    fundAccounts?: Array<{ id: string; kind: string; companyEntityId: string | null }>;
    paymentRequests?: Array<{ id: string; code: string; projectId: string }>;
    expenseExecutions?: Array<{ id: string; expenseClaimId: string }>;
    expenseClaims?: Array<{
      id: string;
      code: string;
      projectId: string | null;
      payeeNameSnapshot: string | null;
      applicantNameSnapshot: string | null;
    }>;
    spotExecutions?: Array<{ id: string; paymentId: string }>;
    spotPayments?: Array<{
      id: string;
      code: string;
      projectId: string;
      payeeNameSnapshot: string | null;
      merchantNameSnapshot: string | null;
    }>;
    tempAdvanceExecutions?: Array<{ id: string; temporaryAdvanceId: string }>;
    tempAdvanceRefunds?: Array<{ id: string; temporaryAdvanceId: string }>;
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
    paymentExecutionRefunds?: MockPaymentExecutionRefund[];
    projectCashReturns?: MockProjectCashReturn[];
    nonOperatingIncomes?: MockNonOperatingIncome[];
    offlinePaidBackfills?: MockOfflinePaidBackfill[];
  } = {}
) {
  const projects = new Map([
    ["p1", { id: "p1", code: "XM-01", name: "测试项目一" }],
    ["p2", { id: "p2", code: "XM-02", name: "测试项目二" }]
  ]);
  const paymentExecutionById = new Map(
    paymentExecutions.map((execution) => [execution.id, execution])
  );
  const paymentRequestById = new Map((extras.paymentRequests ?? []).map((r) => [r.id, r]));
  const userById = new Map((extras.users ?? []).map((u) => [u.id, u.name]));
  const companyNameById = new Map((extras.companies ?? []).map((c) => [c.id, c.name]));
  const fundAccountById = new Map((extras.fundAccounts ?? []).map((a) => [a.id, a]));
  const expenseExecById = new Map((extras.expenseExecutions ?? []).map((e) => [e.id, e.expenseClaimId]));
  const expenseClaimById = new Map((extras.expenseClaims ?? []).map((c) => [c.id, c]));
  const spotExecById = new Map((extras.spotExecutions ?? []).map((s) => [s.id, s.paymentId]));
  const spotPaymentById = new Map((extras.spotPayments ?? []).map((p) => [p.id, p]));
  const tempAdvanceExecById = new Map((extras.tempAdvanceExecutions ?? []).map((t) => [t.id, t.temporaryAdvanceId]));
  const tempAdvanceRefundById = new Map((extras.tempAdvanceRefunds ?? []).map((t) => [t.id, t.temporaryAdvanceId]));
  const fundCaseById = new Map((extras.fundExecutionCases ?? []).map((c) => [c.id, c.caseKey]));
  const paymentExecutionRefundById = new Map((extras.paymentExecutionRefunds ?? []).map((r) => [r.id, r]));

  const txReadOnlyCalls: string[] = [];
  const txIsolationLevels: unknown[] = [];
  const executedSqls: string[] = [];
  const executedSqlValues: unknown[] = [];

  const CASH_KINDS = new Set([
    "construction_enterprise_funds_increase",
    "construction_enterprise_funds_decrease",
    "company_project_funds_increase",
    "company_project_funds_decrease",
    "public_cash_funds_increase",
    "public_cash_funds_decrease"
  ]);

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

    const existingRefundFactKeys = new Set<string>();
    const existingCashReturnFactKeys = new Set<string>();
    const existingNonOperatingFactKeys = new Set<string>();
    const existingOfflineBackfillFactKeys = new Set<string>();
    const existingLoanEntryFactKeys = new Set<string>();
    const origPaymentFactByExecId = new Map<string, MockFact>();

    for (const fact of facts) {
      const hasCash = fact.impacts.some((imp) => CASH_KINDS.has(imp.impactKind) && imp.amountCents !== 0n);
      if (fact.sourceType === "payment_execution" && (fact.entryKind ?? "original") === "original" && fact.sourceBusinessId) {
        origPaymentFactByExecId.set(fact.sourceBusinessId, fact);
      }
      if (!hasCash) continue;
      if (
        fact.sourceBusinessId &&
        ["payment_refund", "payment_execution_refund", "expense_claim_refund", "spot_procurement_refund"].includes(fact.sourceType)
      ) {
        existingRefundFactKeys.add(`${fact.projectId}\0${fact.sourceBusinessId}`);
      }
      if (fact.sourceBusinessId && fact.sourceType === "project_cash_return") {
        existingCashReturnFactKeys.add(`${fact.projectId}\0${fact.sourceBusinessId}`);
      }
      if (fact.sourceBusinessId && fact.sourceType === "non_operating_income") {
        existingNonOperatingFactKeys.add(`${fact.projectId}\0${fact.sourceBusinessId}`);
      }
      if (fact.sourceBusinessId && fact.sourceType === "offline_paid_backfill") {
        existingOfflineBackfillFactKeys.add(`${fact.projectId}\0${fact.sourceBusinessId}`);
      }
      if (fact.sourceType === "employee_project_loan_entry") {
        if (fact.sourceBusinessId) existingLoanEntryFactKeys.add(`${fact.projectId}\0${fact.sourceBusinessId}`);
        const snap = (fact.sourceSnapshot && typeof fact.sourceSnapshot === "object" ? fact.sourceSnapshot : {}) as Record<string, unknown>;
        if (typeof snap.sourceOfflineBackfillId === "string" && snap.sourceOfflineBackfillId.trim()) {
          existingOfflineBackfillFactKeys.add(`${fact.projectId}\0${snap.sourceOfflineBackfillId.trim()}`);
        }
      }
    }

    const classified = facts.flatMap((fact) => {
      const entryKind = fact.entryKind ?? "original";
      const execId =
        fact.sourceType === "payment_execution" && entryKind === "original"
          ? fact.paymentExecutionId ?? fact.sourceBusinessId ?? null
          : null;
      const correction = execId ? latestCorrectionByExecId.get(execId) : undefined;
      const effectiveOccurredAt =
        correction &&
        chinaDateOnly(correction.correctedPaidAt) !== chinaDateOnly(fact.occurredAt)
          ? correction.correctedPaidAt
          : fact.occurredAt;
      const srcSnap = (fact.sourceSnapshot && typeof fact.sourceSnapshot === "object" ? fact.sourceSnapshot : {}) as Record<string, unknown>;
      return fact.impacts
        .filter((imp) => CASH_KINDS.has(imp.impactKind))
        .filter((imp) => !companyId || (imp.subjectKind === "participating_company" && imp.subjectId === companyId))
        .map((imp) => {
          const isCorrectedOutflow =
            Boolean(correction) &&
            fact.sourceType === "payment_execution" &&
            entryKind === "original" &&
            imp.direction === "decrease" &&
            ["company_project_funds_decrease", "construction_enterprise_funds_decrease", "public_cash_funds_decrease"].includes(imp.impactKind);
          const effectiveAmount = isCorrectedOutflow ? correction!.correctedAmountCents : imp.amountCents;
          const direction = imp.direction === "increase" ? ("in" as const) : ("out" as const);
          const isReversal =
            entryKind === "reversal" ||
            (entryKind === "correction" &&
              ((["company_project_funds_increase", "construction_enterprise_funds_increase", "public_cash_funds_increase"].includes(imp.impactKind) &&
                imp.direction === "decrease") ||
                (["company_project_funds_decrease", "construction_enterprise_funds_decrease", "public_cash_funds_decrease"].includes(imp.impactKind) &&
                  imp.direction === "increase")));
          const isTempAdvanceRefund =
            fact.sourceType === "temporary_contract_advance_event" &&
            (srcSnap.eventKind === "refund" || (fact.sourceBusinessId ?? "").startsWith("refund:"));
          const effectiveDir = isReversal ? (direction === "in" ? "out" : "in") : direction;
          const upstreamFactType =
            fact.sourceType === "project_upstream_fund_fact" && typeof srcSnap.factType === "string"
              ? srcSnap.factType
              : null;
          let flowType: "receipt" | "payment" | "transfer_in" | "transfer_out" | "refund";
          if (fact.sourceType.includes("refund") || fact.factKind.includes("refund") || isTempAdvanceRefund) {
            flowType = "refund";
          } else if (
            fact.factKind === "fund_movement" ||
            ["company_transfer_event", "fund_movement"].includes(fact.sourceType) ||
            (fact.sourceType === "project_upstream_fund_fact" &&
              upstreamFactType === "affiliate_remittance_to_company")
          ) {
            flowType = effectiveDir === "in" ? "transfer_in" : "transfer_out";
          } else {
            flowType = effectiveDir === "in" ? "receipt" : "payment";
          }
          const actorId = fact.recordedByUserId ?? fact.confirmedByUserId ?? null;
          const tempExecKey =
            fact.sourceType === "temporary_contract_advance_event" && (fact.sourceBusinessId ?? "").startsWith("exec:")
              ? (fact.sourceBusinessId ?? "").slice(5)
              : (fact.sourceBusinessId ?? "");
          const tempRefundKey =
            fact.sourceType === "temporary_contract_advance_event" && (fact.sourceBusinessId ?? "").startsWith("refund:")
              ? (fact.sourceBusinessId ?? "").slice(7)
              : (fact.sourceBusinessId ?? "");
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
            entryKind,
            isReversal,
            amountCents: effectiveAmount,
            sourceType: fact.sourceType,
            sourceBusinessId: fact.sourceBusinessId ?? null,
            paymentExecutionId: fact.paymentExecutionId ?? null,
            sourceSnapshot: fact.sourceSnapshot ?? null,
            paymentRequestId:
              fact.sourceType === "payment_execution"
                ? (paymentExecutionById.get(fact.paymentExecutionId ?? fact.sourceBusinessId ?? "")?.paymentRequestId ?? null)
                : ["payment_refund", "payment_execution_refund", "spot_procurement_refund", "expense_claim_refund"].includes(fact.sourceType)
                  ? (paymentExecutionRefundById.get(fact.sourceBusinessId ?? "")?.paymentRequestId ?? null)
                  : null,
            expenseClaimId:
              fact.sourceType === "expense_claim_payment_execution"
                ? (expenseExecById.get(fact.sourceBusinessId ?? "") ?? null)
                : ["payment_refund", "payment_execution_refund", "spot_procurement_refund", "expense_claim_refund"].includes(fact.sourceType)
                  ? (expenseExecById.get(paymentExecutionRefundById.get(fact.sourceBusinessId ?? "")?.expenseClaimPaymentExecutionId ?? "") ?? null)
                  : null,
            spotPaymentId:
              fact.sourceType === "spot_procurement_payment_execution"
                ? (spotExecById.get(fact.sourceBusinessId ?? "") ?? null)
                : ["payment_refund", "payment_execution_refund", "spot_procurement_refund", "expense_claim_refund"].includes(fact.sourceType)
                  ? (spotExecById.get(paymentExecutionRefundById.get(fact.sourceBusinessId ?? "")?.spotProcurementPaymentExecutionId ?? "") ?? null)
                  : null,
            temporaryAdvanceId:
              ["temporary_contract_advance_execution", "temporary_contract_advance_event"].includes(fact.sourceType) &&
              tempAdvanceExecById.has(tempExecKey)
                ? (tempAdvanceExecById.get(tempExecKey) ?? null)
                : ["temporary_contract_advance_refund", "temporary_contract_advance_event"].includes(fact.sourceType) &&
                    tempAdvanceRefundById.has(tempRefundKey)
                  ? (tempAdvanceRefundById.get(tempRefundKey) ?? null)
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

    // Supplemental Branch 2: PaymentExecutionRefund
    for (const r of extras.paymentExecutionRefunds ?? []) {
      const execType = r.executionType ?? "payment_execution";
      if (
        !["payment_execution", "expense_claim_payment_execution", "spot_procurement_payment_execution"].includes(execType) ||
        r.companyTransferReturnEventId ||
        r.amountCents <= 0n
      ) {
        continue;
      }
      const pe = r.paymentExecutionId ? paymentExecutionById.get(r.paymentExecutionId) : undefined;
      const reqId = r.paymentRequestId ?? pe?.paymentRequestId ?? null;
      const pr = reqId ? paymentRequestById.get(reqId) : undefined;
      const claimId = r.expenseClaimPaymentExecutionId ? expenseExecById.get(r.expenseClaimPaymentExecutionId) ?? null : null;
      const ec = claimId ? expenseClaimById.get(claimId) : undefined;
      const spotPayId = r.spotProcurementPaymentExecutionId ? spotExecById.get(r.spotProcurementPaymentExecutionId) ?? null : null;
      const spp = spotPayId ? spotPaymentById.get(spotPayId) : undefined;
      const origPay = execType === "payment_execution" && r.paymentExecutionId ? origPaymentFactByExecId.get(r.paymentExecutionId) : undefined;
      const projId = r.projectId ?? pr?.projectId ?? ec?.projectId ?? spp?.projectId ?? null;
      if (!projId || !projects.has(projId)) continue;
      if (existingRefundFactKeys.has(`${projId}\0${r.id}`)) continue;
      const acc = r.accountId ? fundAccountById.get(r.accountId) : undefined;
      const isPub = acc?.kind === "public_cash";
      const coId = isPub ? null : acc?.companyEntityId ?? (execType === "payment_execution" ? pe?.companyEntityIdSnapshot ?? null : null);
      if (!isPub && !coId) continue;
      if (companyId && (isPub || coId !== companyId)) continue;
      const holderKind = isPub ? "public_cash" : "participating_company";
      const holderId = isPub ? "public_cash" : coId!;
      const coName = isPub ? "公共现金" : companyNameById.get(coId!) ?? (execType === "payment_execution" ? pe?.companyEntityNameSnapshot : null) ?? "公司资料待核对";
      const origPayee = origPay ? ((origPay.subjectSnapshot as Record<string, { name?: string }>)?.payee?.name ?? null) : null;
      const counterparty = origPayee || ec?.payeeNameSnapshot || ec?.applicantNameSnapshot || spp?.payeeNameSnapshot || spp?.merchantNameSnapshot || null;
      const sourceType =
        execType === "expense_claim_payment_execution"
          ? "expense_claim_refund"
          : execType === "spot_procurement_payment_execution"
            ? "spot_procurement_refund"
            : "payment_execution_refund";
      classified.push({
        factId: `payment-refund:${r.id}`,
        impactId: `payment-refund:${r.id}:funds`,
        projectId: projId,
        projectCode: projects.get(projId)?.code ?? "",
        projectName: projects.get(projId)?.name ?? "项目资料待核对",
        occurredAt: r.receivedAt,
        createdAt: r.createdAt ?? r.receivedAt,
        holderKind,
        holderId,
        affiliateNameSnapshot: "",
        subjectSnapshot: {
          ...(isPub ? {} : { payee: { id: holderId, name: coName } }),
          ...(counterparty ? { actualPayer: { id: "counterparty", name: counterparty } } : {})
        },
        direction: "in",
        flowType: "refund",
        entryKind: "original",
        isReversal: false,
        amountCents: r.amountCents,
        sourceType,
        sourceBusinessId: r.id,
        paymentExecutionId: r.paymentExecutionId ?? null,
        sourceSnapshot: {
          ...(reqId ? { paymentRequestId: reqId } : {}),
          ...(claimId ? { expenseClaimId: claimId } : {}),
          ...(spotPayId ? { spotProcurementPaymentId: spotPayId } : {}),
          ...(counterparty ? { counterpartyName: counterparty } : {})
        },
        paymentRequestId: reqId,
        expenseClaimId: claimId,
        spotPaymentId: spotPayId,
        temporaryAdvanceId: null,
        fundExecutionCaseKey: null,
        handlerName: r.recordedByUserId ? (userById.get(r.recordedByUserId) ?? null) : null,
        sourceBusinessCode: pr?.code || ec?.code || spp?.code || origPay?.sourceBusinessCode || r.evidenceReference || r.id,
        description: r.reason?.trim() || "实际退款到账"
      });
    }

    // Supplemental Branch 3: ProjectCashReturnRegistration
    for (const pcr of extras.projectCashReturns ?? []) {
      if (
        !pcr.projectId ||
        !projects.has(pcr.projectId) ||
        pcr.attributionScope === "company_pool" ||
        pcr.status !== "confirmed" ||
        pcr.reversedAt !== null ||
        pcr.openingTreatment === "included_in_opening" ||
        pcr.netCashReceivedCents <= 0n ||
        existingCashReturnFactKeys.has(`${pcr.projectId}\0${pcr.id}`)
      ) {
        continue;
      }
      const acc = fundAccountById.get(pcr.accountId);
      const isPub = acc?.kind === "public_cash";
      const coId = isPub ? null : acc?.companyEntityId ?? null;
      if (!isPub && !coId) continue;
      if (companyId && (isPub || coId !== companyId)) continue;
      const holderKind = isPub ? "public_cash" : "participating_company";
      const holderId = isPub ? "public_cash" : coId!;
      const coName = isPub ? "公共现金" : companyNameById.get(coId!) ?? "公司资料待核对";
      const actorId = pcr.createdByUserId || pcr.confirmedByUserId;
      classified.push({
        factId: `cash-return:${pcr.id}`,
        impactId: `cash-return:${pcr.id}:funds`,
        projectId: pcr.projectId,
        projectCode: projects.get(pcr.projectId)?.code ?? "",
        projectName: projects.get(pcr.projectId)?.name ?? "项目资料待核对",
        occurredAt: new Date(`${pcr.receivedOn}T04:00:00.000Z`),
        createdAt: pcr.createdAt,
        holderKind,
        holderId,
        affiliateNameSnapshot: "",
        subjectSnapshot: {
          ...(isPub ? {} : { payee: { id: holderId, name: coName } }),
          ...(pcr.counterpartyName?.trim() ? { actualPayer: { id: "counterparty", name: pcr.counterpartyName.trim() } } : {})
        },
        direction: "in",
        flowType: "receipt",
        entryKind: "original",
        isReversal: false,
        amountCents: pcr.netCashReceivedCents,
        sourceType: "project_cash_return",
        sourceBusinessId: pcr.id,
        paymentExecutionId: null,
        sourceSnapshot: {
          ...(pcr.counterpartyName?.trim() ? { counterpartyName: pcr.counterpartyName.trim() } : {})
        },
        paymentRequestId: null,
        expenseClaimId: null,
        spotPaymentId: null,
        temporaryAdvanceId: null,
        fundExecutionCaseKey: null,
        handlerName: actorId ? (userById.get(actorId) ?? null) : null,
        sourceBusinessCode: pcr.code,
        description: pcr.note?.trim() || "项目现金回流实收到账"
      });
    }

    // Supplemental Branch 4: NonOperatingIncomeRegistration
    for (const noi of extras.nonOperatingIncomes ?? []) {
      if (
        !noi.projectId ||
        !projects.has(noi.projectId) ||
        noi.status !== "confirmed" ||
        noi.reversedAt !== null ||
        noi.openingTreatment === "included_in_opening" ||
        noi.amountCents <= 0n ||
        existingNonOperatingFactKeys.has(`${noi.projectId}\0${noi.id}`)
      ) {
        continue;
      }
      const acc = fundAccountById.get(noi.accountId);
      const isPub = (acc?.kind ?? noi.accountKind) === "public_cash";
      const coId = isPub ? null : noi.companyEntityId ?? acc?.companyEntityId ?? null;
      if (!isPub && !coId) continue;
      if (companyId && (isPub || coId !== companyId)) continue;
      const holderKind = isPub ? "public_cash" : "participating_company";
      const holderId = isPub ? "public_cash" : coId!;
      const coName = isPub ? "公共现金" : companyNameById.get(coId!) ?? noi.accountNameSnapshot ?? "公司资料待核对";
      const actorId = noi.createdByUserId || noi.confirmedByUserId;
      classified.push({
        factId: `non-operating-income:${noi.id}`,
        impactId: `non-operating-income:${noi.id}:funds`,
        projectId: noi.projectId,
        projectCode: projects.get(noi.projectId)?.code ?? "",
        projectName: projects.get(noi.projectId)?.name ?? "项目资料待核对",
        occurredAt: new Date(`${noi.receivedOn}T04:00:00.000Z`),
        createdAt: noi.createdAt,
        holderKind,
        holderId,
        affiliateNameSnapshot: "",
        subjectSnapshot: {
          ...(isPub ? {} : { payee: { id: holderId, name: coName } }),
          ...(noi.payerName.trim() ? { actualPayer: { id: "counterparty", name: noi.payerName.trim() } } : {})
        },
        direction: "in",
        flowType: "receipt",
        entryKind: "original",
        isReversal: false,
        amountCents: noi.amountCents,
        sourceType: "non_operating_income",
        sourceBusinessId: noi.id,
        paymentExecutionId: null,
        sourceSnapshot: {
          ...(noi.payerName.trim() ? { payerName: noi.payerName.trim() } : {})
        },
        paymentRequestId: null,
        expenseClaimId: null,
        spotPaymentId: null,
        temporaryAdvanceId: null,
        fundExecutionCaseKey: null,
        handlerName: actorId ? (userById.get(actorId) ?? null) : null,
        sourceBusinessCode: noi.code,
        description: noi.note?.trim() || "营业外收入实收到账"
      });
    }

    // Supplemental Branch 5: OfflinePaidBackfillRecord
    for (const opb of extras.offlinePaidBackfills ?? []) {
      if (
        !opb.projectId ||
        !projects.has(opb.projectId) ||
        opb.status !== "confirmed" ||
        opb.reversedAt !== null ||
        opb.openingTreatment === "included_in_opening" ||
        opb.paidAmountCents <= 0n ||
        existingOfflineBackfillFactKeys.has(`${opb.projectId}\0${opb.id}`) ||
        (opb.loanEntryId && existingLoanEntryFactKeys.has(`${opb.projectId}\0${opb.loanEntryId}`))
      ) {
        continue;
      }
      const acc = fundAccountById.get(opb.accountId);
      const isPub = (acc?.kind ?? opb.accountKind) === "public_cash";
      const coId = isPub ? null : opb.companyEntityId ?? acc?.companyEntityId ?? null;
      if (!isPub && !coId) continue;
      if (companyId && (isPub || coId !== companyId)) continue;
      const holderKind = isPub ? "public_cash" : "participating_company";
      const holderId = isPub ? "public_cash" : coId!;
      const coName = isPub ? "公共现金" : companyNameById.get(coId!) ?? opb.accountNameSnapshot ?? "公司资料待核对";
      const actorId = opb.createdByUserId || opb.confirmedByUserId;
      const handlerFallback = opb.createdByNameSnapshot?.trim() || opb.confirmedByNameSnapshot?.trim() || null;
      classified.push({
        factId: `offline-backfill:${opb.id}`,
        impactId: `offline-backfill:${opb.id}:funds`,
        projectId: opb.projectId,
        projectCode: projects.get(opb.projectId)?.code ?? "",
        projectName: projects.get(opb.projectId)?.name ?? "项目资料待核对",
        occurredAt: new Date(`${opb.paidOn}T04:00:00.000Z`),
        createdAt: opb.createdAt,
        holderKind,
        holderId,
        affiliateNameSnapshot: "",
        subjectSnapshot: {
          ...(isPub ? {} : { actualPayer: { id: holderId, name: coName } }),
          ...(opb.payeeName.trim() ? { payee: { id: "counterparty", name: opb.payeeName.trim() } } : {})
        },
        direction: "out",
        flowType: "payment",
        entryKind: "original",
        isReversal: false,
        amountCents: opb.paidAmountCents,
        sourceType: "offline_paid_backfill",
        sourceBusinessId: opb.id,
        paymentExecutionId: null,
        sourceSnapshot: {
          ...(opb.payeeName.trim() ? { payeeName: opb.payeeName.trim() } : {}),
          ...(handlerFallback ? { handlerName: handlerFallback } : {})
        },
        paymentRequestId: null,
        expenseClaimId: null,
        spotPaymentId: null,
        temporaryAdvanceId: null,
        fundExecutionCaseKey: null,
        handlerName: actorId ? (userById.get(actorId) ?? null) : null,
        sourceBusinessCode: opb.code,
        description: opb.summary.trim() || opb.reason.trim() || "线下已付补录实付扣款"
      });
    }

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
            row.holderKind === "public_cash" ? "公共现金" : "",
            snap.payee?.name ?? "",
            snap.creditor?.name ?? "",
            snap.actualPayer?.name ?? "",
            snap.debtor?.name ?? "",
            snap.counterparty?.name ?? "",
            snap.payer?.name ?? "",
            snap.supplier?.name ?? "",
            srcSnap.counterpartyName ?? "",
            srcSnap.payeeName ?? "",
            srcSnap.payeeNameSnapshot ?? "",
            srcSnap.payerName ?? "",
            srcSnap.supplierName ?? "",
            srcSnap.applicantName ?? "",
            srcSnap.handlerName ?? ""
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
      let inflow = 0n;
      let outflow = 0n;
      let refund = 0n;
      let netCashFlow = 0n;
      for (const r of filtered) {
        netCashFlow += r.direction === "in" ? r.amountCents : -r.amountCents;
        if (r.flowType === "refund") {
          refund += r.direction === "in" ? r.amountCents : -r.amountCents;
        } else if (!r.isReversal) {
          if (r.direction === "in") inflow += r.amountCents;
          else outflow += r.amountCents;
        } else if (r.direction === "out") {
          inflow -= r.amountCents;
        } else {
          outflow -= r.amountCents;
        }
      }
      return [
        {
          inflowCents: inflow.toString(),
          outflowCents: outflow.toString(),
          refundCents: refund.toString(),
          netCashFlowCents: netCashFlow.toString(),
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
    paymentRequest: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.paymentRequests ?? []).filter((req) => ids.has(req.id));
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
    paymentExecutionRefund: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        if (args.where?.id?.in) {
          const ids = new Set(args.where.id.in);
          return (extras.paymentExecutionRefunds ?? []).filter((r) => ids.has(r.id));
        }
        return extras.paymentExecutionRefunds ?? [];
      })
    },
    projectCashReturnRegistration: {
      findMany: jest.fn(async () => extras.projectCashReturns ?? [])
    },
    nonOperatingIncomeRegistration: {
      findMany: jest.fn(async () => extras.nonOperatingIncomes ?? [])
    },
    offlinePaidBackfillRecord: {
      findMany: jest.fn(async () => extras.offlinePaidBackfills ?? [])
    },
    registeredFundAccount: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.fundAccounts ?? []).filter((a) => ids.has(a.id));
      })
    },
    companyEntity: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.companies ?? []).filter((c) => ids.has(c.id));
      })
    },
    expenseClaimPaymentExecution: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.expenseExecutions ?? []).filter((e) => ids.has(e.id));
      })
    },
    expenseClaim: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.expenseClaims ?? []).filter((c) => ids.has(c.id));
      })
    },
    spotProcurementPaymentExecution: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.spotExecutions ?? []).filter((s) => ids.has(s.id));
      })
    },
    spotProcurementPayment: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.spotPayments ?? []).filter((p) => ids.has(p.id));
      })
    },
    temporaryContractAdvanceExecution: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.tempAdvanceExecutions ?? []).filter((t) => ids.has(t.id));
      })
    },
    temporaryContractAdvanceRefund: {
      findMany: jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
        const ids = new Set(args.where?.id?.in ?? []);
        return (extras.tempAdvanceRefunds ?? []).filter((t) => ids.has(t.id));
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

    const pageSql = harness.executedSqls.find(
      (sql) => sql.includes('LEFT JOIN "PaymentExecution" pe') && sql.includes("LIMIT")
    );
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
      },
      {
        id: "fe-6",
        projectId: "p2",
        sourceType: "fund_movement",
        sourceBusinessId: "fm-retired-1",
        sourceBusinessCode: "ZJYD-001",
        factKind: "fund_movement",
        occurredAt: new Date("2026-12-15T01:00:00.000Z"),
        createdAt: new Date("2026-12-15T01:00:00.000Z"),
        recordedByUserId: "u-fin",
        affiliateNameSnapshot: "施工企业B",
        subjectSnapshot: { participatingCompany: { id: "co2", name: "分公司" } },
        impacts: [
          {
            id: "i6",
            impactKind: "company_project_funds_increase",
            amountCents: 50_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co2",
            description: "历史资金移动记录"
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
      "fe-4": null,
      "fe-5": "/业主结算与收款?projectId=p1",
      "fe-6": null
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
    expect(byAmountDesc.rows.map((r) => r.factId)).toEqual(["fe-5", "fe-4", "fe-2", "fe-6", "fe-3", "fe-1"]);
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

describe("Wave 3B: 资金流水明细账 4 项 P0 口径与导出修复", () => {
  async function collectStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  it("1) 补齐 4 类缺失现金来源（银行退款、项目现金回流、营业外收入、核对日后线下已付补录），严格排除期初/冲销/非确认并去重避免与 OperatingFact 双计（SQL 与 JS 100% 一致）", async () => {
    const facts: MockFact[] = [
      // 原始合同实付 10万（用于挂接合同退款对手方与编号）
      {
        id: "f-pay-orig",
        projectId: "p1",
        sourceType: "payment_execution",
        sourceBusinessId: "pe-1",
        paymentExecutionId: "pe-1",
        sourceBusinessCode: "FK-001",
        factKind: "downstream_payment",
        entryKind: "original",
        occurredAt: new Date("2026-12-01T02:00:00.000Z"),
        recordedByUserId: "u-cashier",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "sup-1", name: "混凝土供应商" }
        },
        impacts: [
          {
            id: "i-pay-orig",
            impactKind: "company_project_funds_decrease",
            amountCents: 10_000_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "合同付款实付"
          }
        ]
      },
      // 已写入 OperatingFact 的一笔退款（应触发对 PaymentExecutionRefund 同 ID 去重）
      {
        id: "f-ref-already",
        projectId: "p1",
        sourceType: "payment_execution_refund",
        sourceBusinessId: "ref-dup",
        sourceBusinessCode: "TK-DUP",
        factKind: "refund",
        entryKind: "original",
        occurredAt: new Date("2026-12-02T00:00:00.000Z"),
        recordedByUserId: "u-cashier",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          payee: { id: "co1", name: "甲公司" },
          actualPayer: { id: "sup-1", name: "混凝土供应商" }
        },
        impacts: [
          {
            id: "i-ref-already",
            impactKind: "company_project_funds_increase",
            amountCents: 500_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "已入经营账退款"
          }
        ]
      },
      // 已写入 OperatingFact（含现金分录）的一笔线下已付补录（应去重）
      {
        id: "f-opb-already",
        projectId: "p1",
        sourceType: "offline_paid_backfill",
        sourceBusinessId: "opb-dup",
        sourceBusinessCode: "XXBL-DUP",
        factKind: "downstream_payment",
        entryKind: "original",
        occurredAt: new Date("2026-12-03T04:00:00.000Z"),
        recordedByUserId: "u-fin",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "v-dup", name: "已入账收款方" }
        },
        impacts: [
          {
            id: "i-opb-already",
            impactKind: "company_project_funds_decrease",
            amountCents: 200_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "已入经营账线下补录"
          }
        ]
      },
      // 已通过 employee_project_loan_entry 写入现金分录的员工借款补录（应去重）
      {
        id: "f-loan-already",
        projectId: "p1",
        sourceType: "employee_project_loan_entry",
        sourceBusinessId: "loan-entry-dup",
        sourceBusinessCode: "JK-DUP",
        factKind: "employee_loan",
        entryKind: "original",
        sourceSnapshot: { sourceOfflineBackfillId: "opb-loan-dup" },
        occurredAt: new Date("2026-12-03T06:00:00.000Z"),
        recordedByUserId: "u-fin",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "u-emp", name: "借款员工王五" }
        },
        impacts: [
          {
            id: "i-loan-already",
            impactKind: "company_project_funds_decrease",
            amountCents: 100_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "已入经营账员工暂支"
          }
        ]
      }
    ];

    const harness = makeSqlAndJsParityHarness(
      facts,
      [{ id: "pe-1", paymentRequestId: "pr-1", companyEntityIdSnapshot: "co1", companyEntityNameSnapshot: "甲公司" }],
      {
        users: [
          { id: "u-cashier", name: "出纳甲" },
          { id: "u-fin", name: "财务主管乙" }
        ],
        companies: [{ id: "co1", name: "甲公司" }],
        fundAccounts: [
          { id: "acc-co1", kind: "company", companyEntityId: "co1" },
          { id: "acc-pub", kind: "public_cash", companyEntityId: null }
        ],
        paymentRequests: [{ id: "pr-1", code: "FK-001", projectId: "p1" }],
        expenseExecutions: [{ id: "epe-1", expenseClaimId: "ec-1" }],
        expenseClaims: [
          { id: "ec-1", code: "BX-001", projectId: "p1", payeeNameSnapshot: "报销收款人李四", applicantNameSnapshot: "李四" }
        ],
        spotExecutions: [{ id: "spe-1", paymentId: "spp-1" }],
        spotPayments: [
          { id: "spp-1", code: "LC-001", projectId: "p1", payeeNameSnapshot: "零采砂石商", merchantNameSnapshot: "砂石商行" }
        ],
        paymentExecutionRefunds: [
          // 1a. 合同付款银行退款（新增补齐）
          {
            id: "ref-contract-1",
            executionType: "payment_execution",
            paymentExecutionId: "pe-1",
            paymentRequestId: "pr-1",
            projectId: "p1",
            accountId: "acc-co1",
            amountCents: 1_500_000n,
            receivedAt: new Date("2026-12-04T00:00:00.000Z"),
            reason: "供应商多付退回",
            recordedByUserId: "u-cashier",
            createdAt: new Date("2026-12-04T03:00:00.000Z")
          },
          // 1b. 报销付款退款（新增补齐）
          {
            id: "ref-exp-1",
            executionType: "expense_claim_payment_execution",
            expenseClaimPaymentExecutionId: "epe-1",
            projectId: "p1",
            accountId: "acc-pub",
            amountCents: 300_000n,
            receivedAt: new Date("2026-12-05T00:00:00.000Z"),
            reason: "差旅报销多付退回公共现金",
            recordedByUserId: "u-fin",
            createdAt: new Date("2026-12-05T03:00:00.000Z")
          },
          // 1c. 零采付款退款（新增补齐）
          {
            id: "ref-spot-1",
            executionType: "spot_procurement_payment_execution",
            spotProcurementPaymentExecutionId: "spe-1",
            projectId: "p1",
            accountId: "acc-co1",
            amountCents: 400_000n,
            receivedAt: new Date("2026-12-06T00:00:00.000Z"),
            reason: "零星材料退货退款",
            recordedByUserId: "u-cashier",
            createdAt: new Date("2026-12-06T03:00:00.000Z")
          },
          // 1d. 与 OperatingFact 重复的退款 -> 必须去重
          {
            id: "ref-dup",
            executionType: "payment_execution",
            paymentExecutionId: "pe-1",
            paymentRequestId: "pr-1",
            projectId: "p1",
            accountId: "acc-co1",
            amountCents: 500_000n,
            receivedAt: new Date("2026-12-02T00:00:00.000Z"),
            reason: "重复退款",
            recordedByUserId: "u-cashier",
            createdAt: new Date("2026-12-02T03:00:00.000Z")
          },
          // 1e. 公司互转退回 -> 已有 company_transfer_event OperatingFact，必须排除
          {
            id: "ref-transfer-ignored",
            executionType: "company_transfer_repayment",
            companyTransferReturnEventId: "ct-evt-1",
            projectId: "p1",
            accountId: "acc-co1",
            amountCents: 999_000n,
            receivedAt: new Date("2026-12-06T00:00:00.000Z"),
            reason: "互转退回不应双计",
            recordedByUserId: "u-cashier",
            createdAt: new Date("2026-12-06T05:00:00.000Z")
          }
        ],
        projectCashReturns: [
          // 2a. 核对日后已确认项目现金回流（按 netCashReceivedCents 计入）
          {
            id: "pcr-1",
            code: "HL-001",
            status: "confirmed",
            openingTreatment: "post_opening_add",
            attributionScope: "project",
            projectId: "p1",
            accountId: "acc-pub",
            counterpartyName: "分包商A",
            netCashReceivedCents: 800_000n,
            receivedOn: "2026-12-07",
            note: "材料款现金回流",
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-07T06:00:00.000Z"),
            reversedAt: null
          },
          // 2b. 期初已含 -> 必须排除
          {
            id: "pcr-opening-ignored",
            code: "HL-OPEN",
            status: "confirmed",
            openingTreatment: "included_in_opening",
            attributionScope: "project",
            projectId: "p1",
            accountId: "acc-pub",
            counterpartyName: "期初分包商",
            netCashReceivedCents: 777_000n,
            receivedOn: "2026-12-07",
            note: null,
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-07T06:00:00.000Z"),
            reversedAt: null
          },
          // 2c. 已冲销 -> 必须排除
          {
            id: "pcr-reversed-ignored",
            code: "HL-REV",
            status: "confirmed",
            openingTreatment: "post_opening_add",
            attributionScope: "project",
            projectId: "p1",
            accountId: "acc-pub",
            counterpartyName: "冲销分包商",
            netCashReceivedCents: 666_000n,
            receivedOn: "2026-12-07",
            note: null,
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-07T06:00:00.000Z"),
            reversedAt: new Date("2026-12-08T00:00:00.000Z")
          },
          // 2d. 公司统筹混池 -> 必须排除
          {
            id: "pcr-pool-ignored",
            code: "HL-POOL",
            status: "confirmed",
            openingTreatment: "post_opening_add",
            attributionScope: "company_pool",
            projectId: "p1",
            accountId: "acc-co1",
            counterpartyName: "混池方",
            netCashReceivedCents: 555_000n,
            receivedOn: "2026-12-07",
            note: null,
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-07T06:00:00.000Z"),
            reversedAt: null
          }
        ],
        nonOperatingIncomes: [
          // 3a. 核对日后已确认营业外收入（进公司户）
          {
            id: "noi-1",
            code: "YYW-001",
            status: "confirmed",
            openingTreatment: "post_opening_add",
            accountId: "acc-co1",
            accountKind: "company",
            accountNameSnapshot: "甲公司",
            companyEntityId: "co1",
            projectId: "p1",
            incomeCategory: "scrap_sale",
            payerName: "废料回收站",
            amountCents: 600_000n,
            receivedOn: "2026-12-08",
            note: "废钢筋变卖收入",
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-08T06:00:00.000Z"),
            reversedAt: null
          },
          // 3b. 期初已含 -> 排除
          {
            id: "noi-opening-ignored",
            code: "YYW-OPEN",
            status: "confirmed",
            openingTreatment: "included_in_opening",
            accountId: "acc-co1",
            accountKind: "company",
            accountNameSnapshot: "甲公司",
            companyEntityId: "co1",
            projectId: "p1",
            incomeCategory: "scrap_sale",
            payerName: "期初废料站",
            amountCents: 111_000n,
            receivedOn: "2026-12-08",
            note: null,
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-08T06:00:00.000Z"),
            reversedAt: null
          },
          // 3c. 已冲销 -> 排除
          {
            id: "noi-rev-ignored",
            code: "YYW-REV",
            status: "confirmed",
            openingTreatment: "post_opening_add",
            accountId: "acc-co1",
            accountKind: "company",
            accountNameSnapshot: "甲公司",
            companyEntityId: "co1",
            projectId: "p1",
            incomeCategory: "scrap_sale",
            payerName: "冲销方",
            amountCents: 222_000n,
            receivedOn: "2026-12-08",
            note: null,
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-08T06:00:00.000Z"),
            reversedAt: new Date("2026-12-09T00:00:00.000Z")
          }
        ],
        offlinePaidBackfills: [
          // 4a. 核对日后线下已付补录（进公共现金扣减）
          {
            id: "opb-1",
            code: "XXBL-001",
            status: "confirmed",
            businessType: "incidental_expense",
            accountId: "acc-pub",
            accountKind: "public_cash",
            accountNameSnapshot: "公共现金",
            companyEntityId: null,
            openingTreatment: "post_opening_deduct",
            paidOn: "2026-12-09",
            paidAmountCents: 250_000n,
            projectId: "p1",
            payeeName: "临时吊车队",
            summary: "线下已付急用吊车费",
            reason: "现场急付",
            loanEntryId: null,
            createdByUserId: "u-fin",
            createdByNameSnapshot: "财务主管乙",
            confirmedByUserId: "u-fin",
            confirmedByNameSnapshot: "财务主管乙",
            createdAt: new Date("2026-12-09T06:00:00.000Z"),
            reversedAt: null
          },
          // 4b. 期初已含 -> 排除
          {
            id: "opb-opening-ignored",
            code: "XXBL-OPEN",
            status: "confirmed",
            businessType: "incidental_expense",
            accountId: "acc-co1",
            accountKind: "company",
            accountNameSnapshot: "甲公司",
            companyEntityId: "co1",
            openingTreatment: "included_in_opening",
            paidOn: "2026-12-09",
            paidAmountCents: 333_000n,
            projectId: "p1",
            payeeName: "期初供应商",
            summary: "期初已含",
            reason: "期初",
            loanEntryId: null,
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-09T06:00:00.000Z"),
            reversedAt: null
          },
          // 4c. 与 OperatingFact(offline_paid_backfill) 重复 -> 去重
          {
            id: "opb-dup",
            code: "XXBL-DUP",
            status: "confirmed",
            businessType: "incidental_expense",
            accountId: "acc-co1",
            accountKind: "company",
            accountNameSnapshot: "甲公司",
            companyEntityId: "co1",
            openingTreatment: "post_opening_deduct",
            paidOn: "2026-12-03",
            paidAmountCents: 200_000n,
            projectId: "p1",
            payeeName: "已入账收款方",
            summary: "重复补录",
            reason: "重复",
            loanEntryId: null,
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-03T06:00:00.000Z"),
            reversedAt: null
          },
          // 4d. 与 OperatingFact(employee_project_loan_entry) 重复 -> 去重
          {
            id: "opb-loan-dup",
            code: "XXBL-LOAN-DUP",
            status: "confirmed",
            businessType: "employee_loan",
            accountId: "acc-co1",
            accountKind: "company",
            accountNameSnapshot: "甲公司",
            companyEntityId: "co1",
            openingTreatment: "post_opening_deduct",
            paidOn: "2026-12-03",
            paidAmountCents: 100_000n,
            projectId: "p1",
            payeeName: "借款员工王五",
            summary: "重复员工借款补录",
            reason: "重复",
            loanEntryId: "loan-entry-dup",
            createdByUserId: "u-fin",
            confirmedByUserId: "u-fin",
            createdAt: new Date("2026-12-03T07:00:00.000Z"),
            reversedAt: null
          }
        ]
      }
    );

    const sqlAll = await harness.sqlService.list(null, "u-1", {});
    const jsAll = await harness.jsService.list(null, "u-1", {});
    expect(sqlAll).toEqual(jsAll);

    // 4 original facts + 3 non-dup refunds + 1 cash return + 1 non-operating income + 1 offline backfill = 10 rows
    expect(sqlAll.rows).toHaveLength(10);
    const byFactId = new Map(sqlAll.rows.map((r) => [r.factId, r]));

    expect(byFactId.get("payment-refund:ref-contract-1")).toMatchObject({
      type: "refund",
      sourceType: "payment_execution_refund",
      sourceTypeLabel: "付款退款",
      sourceBusinessCode: "FK-001",
      amountCents: "1500000",
      holderKind: "participating_company",
      holderId: "co1",
      holderName: "甲公司",
      counterpartyName: "混凝土供应商",
      handlerName: "出纳甲",
      paymentRequestId: "pr-1",
      targetPath: "/付款管理/pr-1"
    });
    expect(byFactId.get("payment-refund:ref-exp-1")).toMatchObject({
      type: "refund",
      sourceType: "expense_claim_refund",
      sourceTypeLabel: "费用报销退款",
      sourceBusinessCode: "BX-001",
      amountCents: "300000",
      holderKind: "public_cash",
      holderName: "公共现金",
      counterpartyName: "报销收款人李四",
      targetPath: "/费用与报销/ec-1"
    });
    expect(byFactId.get("payment-refund:ref-spot-1")).toMatchObject({
      type: "refund",
      sourceType: "spot_procurement_refund",
      sourceTypeLabel: "零星材料退款",
      sourceBusinessCode: "LC-001",
      amountCents: "400000",
      holderName: "甲公司",
      counterpartyName: "零采砂石商",
      targetPath: "/零星材料付款/spp-1"
    });
    expect(byFactId.get("cash-return:pcr-1")).toMatchObject({
      type: "receipt",
      sourceType: "project_cash_return",
      sourceTypeLabel: "项目现金回流",
      sourceBusinessCode: "HL-001",
      amountCents: "800000",
      holderKind: "public_cash",
      holderName: "公共现金",
      counterpartyName: "分包商A",
      targetPath: "/资金账户/项目现金回流/pcr-1"
    });
    expect(byFactId.get("non-operating-income:noi-1")).toMatchObject({
      type: "receipt",
      sourceType: "non_operating_income",
      sourceTypeLabel: "营业外收入",
      sourceBusinessCode: "YYW-001",
      amountCents: "600000",
      holderName: "甲公司",
      counterpartyName: "废料回收站",
      targetPath: "/资金账户/营业外收入/noi-1"
    });
    expect(byFactId.get("offline-backfill:opb-1")).toMatchObject({
      type: "payment",
      direction: "out",
      sourceType: "offline_paid_backfill",
      sourceTypeLabel: "线下已付补录",
      sourceBusinessCode: "XXBL-001",
      amountCents: "250000",
      holderKind: "public_cash",
      holderName: "公共现金",
      counterpartyName: "临时吊车队",
      handlerName: "财务主管乙",
      targetPath: "/线下已付补录/opb-1"
    });

    // Public cash running balance: +300_000 (ref-exp-1) + 800_000 (pcr-1) - 250_000 (opb-1) = +850_000
    expect(byFactId.get("offline-backfill:opb-1")?.balanceAfterCents).toBe("850000");
    // Company co1 running balance: -10_000_000 + 500_000 - 200_000 - 100_000 + 1_500_000 + 400_000 + 600_000 = -7_300_000
    expect(byFactId.get("non-operating-income:noi-1")?.balanceAfterCents).toBe("-7300000");

    // Summary conservation: inflow(800k+600k=1.4M) - outflow(10M+200k+100k+250k=10.55M) + refund(500k+1.5M+300k+400k=2.7M) = -6.45M
    expect(sqlAll.summary).toEqual({
      inflowCents: "1400000",
      outflowCents: "10550000",
      refundCents: "2700000",
      netCashFlowCents: "-6450000",
      rowCount: 10
    });

    // Verify companyEntityId & keyword filters match identically in SQL & JS
    for (const q of [{ companyEntityId: "co1" }, { type: "refund" }, { keyword: "废料回收站" }, { keyword: "吊车队" }]) {
      const s = await harness.sqlService.list(null, "u-1", q);
      const j = await harness.jsService.list(null, "u-1", q);
      expect(s).toEqual(j);
    }

    // Verify real SQL contains all 4 UNION ALL tables and NOT EXISTS dedup guards
    const fullSql = harness.executedSqls[0] ?? "";
    expect(fullSql).toContain('FROM "PaymentExecutionRefund" r');
    expect(fullSql).toContain('FROM "ProjectCashReturnRegistration" pcr');
    expect(fullSql).toContain('FROM "NonOperatingIncomeRegistration" noi');
    expect(fullSql).toContain('FROM "OfflinePaidBackfillRecord" opb');
    expect(fullSql).toContain("AND NOT EXISTS (");
  });

  it("2) 修复冲销方向倒挂与负向更正：10万付款冲销绝不虚增总流入，汇总流入/流出/净现金流严格守恒（SQL 与 JS 100% 一致）", async () => {
    const facts: MockFact[] = [
      // 10万付款 + 10万付款冲销（entryKind='reversal'，现金分录 direction='increase'）
      {
        id: "f-pay-10w",
        projectId: "p1",
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "exp-10w",
        sourceBusinessCode: "BX-10W",
        factKind: "downstream_payment",
        entryKind: "original",
        occurredAt: new Date("2026-12-10T01:00:00.000Z"),
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: { actualPayer: { id: "co1", name: "甲公司" }, payee: { id: "u-emp", name: "报销人甲" } },
        impacts: [
          {
            id: "i-pay-10w",
            impactKind: "company_project_funds_decrease",
            amountCents: 10_000_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "10万费用实付"
          }
        ]
      },
      {
        id: "f-pay-10w-rev",
        projectId: "p1",
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "exp-10w-rev",
        sourceBusinessCode: "BX-10W-REV",
        factKind: "downstream_payment",
        entryKind: "reversal",
        occurredAt: new Date("2026-12-10T02:00:00.000Z"),
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: { actualPayer: { id: "co1", name: "甲公司" }, payee: { id: "u-emp", name: "报销人甲" } },
        impacts: [
          {
            id: "i-pay-10w-rev",
            impactKind: "company_project_funds_decrease",
            amountCents: 10_000_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "冲销10万费用实付"
          }
        ]
      },
      // 10万收款 + 2万负向更正（entryKind='correction'，impactKind=_increase 但 direction='decrease'）
      {
        id: "f-up-10w",
        projectId: "p1",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "up-10w",
        sourceBusinessCode: "UP-10W",
        factKind: "fund_movement",
        entryKind: "original",
        occurredAt: new Date("2026-12-11T01:00:00.000Z"),
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: { payee: { id: "co1", name: "甲公司" }, actualPayer: { id: "aff-1", name: "施工企业A" } },
        impacts: [
          {
            id: "i-up-10w",
            impactKind: "company_project_funds_increase",
            amountCents: 10_000_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "施工企业拨款10万"
          }
        ]
      },
      {
        id: "f-up-2w-corr",
        projectId: "p1",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "up-2w-corr",
        sourceBusinessCode: "UP-10W-CORR",
        factKind: "fund_movement",
        entryKind: "correction",
        occurredAt: new Date("2026-12-11T02:00:00.000Z"),
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: { payee: { id: "co1", name: "甲公司" }, actualPayer: { id: "aff-1", name: "施工企业A" } },
        impacts: [
          {
            id: "i-up-2w-corr",
            impactKind: "company_project_funds_increase",
            amountCents: 2_000_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "施工企业拨款负向更正调减2万"
          }
        ]
      }
    ];

    const harness = makeSqlAndJsParityHarness(facts);
    const sqlAll = await harness.sqlService.list(null, "u-1", {});
    const jsAll = await harness.jsService.list(null, "u-1", {});
    expect(sqlAll).toEqual(jsAll);

    // 顶部汇总严格守恒：10万付款被10万冲销抵清 -> outflow=0；10万转入被2万负向更正调减 -> inflow=8万；net=8万
    expect(sqlAll.summary).toEqual({
      inflowCents: "8000000",
      outflowCents: "0",
      refundCents: "0",
      netCashFlowCents: "8000000",
      rowCount: 4
    });

    const payRevRow = sqlAll.rows.find((r) => r.factId === "f-pay-10w-rev");
    expect(payRevRow).toMatchObject({
      type: "payment",
      typeLabel: "付款冲销",
      entryKind: "reversal",
      isReversal: true,
      direction: "in",
      amountCents: "10000000",
      balanceAfterCents: "0",
      counterpartyName: "报销人甲"
    });

    const corrRow = sqlAll.rows.find((r) => r.factId === "f-up-2w-corr");
    expect(corrRow).toMatchObject({
      type: "transfer_in",
      typeLabel: "转入调减",
      entryKind: "correction",
      isReversal: true,
      direction: "out",
      amountCents: "2000000",
      balanceAfterCents: "8000000"
    });

    // 按 receipt 筛选绝不包含 10万付款冲销；按 payment 筛选包含原付款与付款冲销且净流出为 0
    const receiptOnly = await harness.sqlService.list(null, "u-1", { type: "receipt" });
    expect(receiptOnly.rows).toHaveLength(0);
    expect(receiptOnly).toEqual(await harness.jsService.list(null, "u-1", { type: "receipt" }));

    const paymentOnly = await harness.sqlService.list(null, "u-1", { type: "payment" });
    expect(paymentOnly.rows).toHaveLength(2);
    expect(paymentOnly.summary).toEqual({
      inflowCents: "0",
      outflowCents: "0",
      refundCents: "0",
      netCashFlowCents: "0",
      rowCount: 2
    });
    expect(paymentOnly).toEqual(await harness.jsService.list(null, "u-1", { type: "payment" }));
  });

  it("3) 修复待补合同暂付款 temporary_contract_advance_event 的 sourceType 标签、退款分类与原单跳转链接（SQL 与 JS 100% 一致）", async () => {
    const facts: MockFact[] = [
      // 暂付款实付（sourceSnapshot 带 temporaryAdvanceId）
      {
        id: "f-tca-exec",
        projectId: "p1",
        sourceType: "temporary_contract_advance_event",
        sourceBusinessId: "exec:tca-exec-100",
        sourceBusinessCode: "ZFK-100",
        factKind: "downstream_payment",
        entryKind: "original",
        sourceSnapshot: {
          eventKind: "execution",
          temporaryAdvanceId: "tca-adv-100",
          payeeNameSnapshot: "急采钢筋厂"
        },
        occurredAt: new Date("2026-12-12T02:00:00.000Z"),
        recordedByUserId: "u-fin",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "sup-9", name: "急采钢筋厂" }
        },
        impacts: [
          {
            id: "i-tca-exec",
            impactKind: "company_project_funds_decrease",
            amountCents: 5_000_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "待补合同暂付款实付"
          }
        ]
      },
      // 暂付款对方退款（factKind='fund_movement' 但 eventKind='refund' & sourceBusinessId='refund:...'，且测试缺省 sourceSnapshot.temporaryAdvanceId 时通过去前缀 JOIN 回查）
      {
        id: "f-tca-refund",
        projectId: "p1",
        sourceType: "temporary_contract_advance_event",
        sourceBusinessId: "refund:tca-ref-100",
        sourceBusinessCode: "ZFK-100",
        factKind: "fund_movement",
        entryKind: "original",
        sourceSnapshot: {
          eventKind: "refund",
          payeeNameSnapshot: "急采钢筋厂"
        },
        occurredAt: new Date("2026-12-13T02:00:00.000Z"),
        recordedByUserId: "u-fin",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "co1", name: "甲公司" }
        },
        impacts: [
          {
            id: "i-tca-refund",
            impactKind: "company_project_funds_increase",
            amountCents: 2_000_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "待补合同暂付款对方退款回流项目资金"
          }
        ]
      }
    ];

    const harness = makeSqlAndJsParityHarness(facts, [], {
      users: [{ id: "u-fin", name: "财务甲" }],
      tempAdvanceExecutions: [{ id: "tca-exec-100", temporaryAdvanceId: "tca-adv-100" }],
      tempAdvanceRefunds: [{ id: "tca-ref-100", temporaryAdvanceId: "tca-adv-100" }]
    });

    const sqlAll = await harness.sqlService.list(null, "u-1", {});
    const jsAll = await harness.jsService.list(null, "u-1", {});
    expect(sqlAll).toEqual(jsAll);

    const execRow = sqlAll.rows.find((r) => r.factId === "f-tca-exec");
    expect(execRow).toMatchObject({
      type: "payment",
      typeLabel: "付款",
      sourceType: "temporary_contract_advance_event",
      sourceTypeLabel: "待补合同暂付款",
      targetPath: "/待补合同暂付款/tca-adv-100",
      counterpartyName: "急采钢筋厂"
    });

    const refundRow = sqlAll.rows.find((r) => r.factId === "f-tca-refund");
    expect(refundRow).toMatchObject({
      type: "refund",
      typeLabel: "退款",
      sourceType: "temporary_contract_advance_event",
      sourceTypeLabel: "待补合同暂付款退款",
      targetPath: "/待补合同暂付款/tca-adv-100",
      counterpartyName: "急采钢筋厂",
      balanceAfterCents: "-3000000"
    });
    expect(sqlAll.summary).toEqual({
      inflowCents: "0",
      outflowCents: "5000000",
      refundCents: "2000000",
      netCashFlowCents: "-3000000",
      rowCount: 2
    });

    const pageSql = harness.executedSqls.find((sql) => sql.includes('LEFT JOIN "TemporaryContractAdvanceRefund" tar'));
    expect(pageSql).toContain("SUBSTRING(m.\"sourceBusinessId\" FROM 6)");
    expect(pageSql).toContain("SUBSTRING(m.\"sourceBusinessId\" FROM 8)");
    expect(pageSql).toContain("f.\"sourceSnapshot\"->>'eventKind' = 'refund'");
  });

  it("4) 修复 Excel 导出（缓冲 export 与流式 exportStream）：禁止把流入+流出无符号翻倍求和，拆分流入/流出/净变动合计并补回对手方与经办人列", async () => {
    const ExcelJS = await import("exceljs");
    const facts: MockFact[] = [
      // 10万收款流入
      {
        id: "f-ex-in",
        projectId: "p1",
        sourceType: "project_receipt",
        sourceBusinessCode: "SK-10W",
        factKind: "receipt",
        entryKind: "original",
        occurredAt: new Date("2026-12-20T02:00:00.000Z"),
        recordedByUserId: "u-1",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          payee: { id: "co1", name: "甲公司" },
          actualPayer: { id: "owner-1", name: "发包业主公司" }
        },
        impacts: [
          {
            id: "i-ex-in",
            impactKind: "company_project_funds_increase",
            amountCents: 10_000_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "业主进度款到账"
          }
        ]
      },
      // 8万付款流出
      {
        id: "f-ex-out",
        projectId: "p1",
        sourceType: "payment_execution",
        sourceBusinessId: "pe-8w",
        sourceBusinessCode: "FK-8W",
        factKind: "downstream_payment",
        entryKind: "original",
        occurredAt: new Date("2026-12-21T02:00:00.000Z"),
        recordedByUserId: "u-2",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "sup-1", name: "钢材供应商" }
        },
        impacts: [
          {
            id: "i-ex-out",
            impactKind: "company_project_funds_decrease",
            amountCents: 8_000_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "钢材合同付款"
          }
        ]
      },
      // 2万付款冲销（红字冲减流出，不虚增流入）
      {
        id: "f-ex-rev",
        projectId: "p1",
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "exp-2w-rev",
        sourceBusinessCode: "BX-2W-REV",
        factKind: "downstream_payment",
        entryKind: "reversal",
        occurredAt: new Date("2026-12-22T02:00:00.000Z"),
        recordedByUserId: "u-2",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "u-emp", name: "=危险公式对手方" }
        },
        impacts: [
          {
            id: "i-ex-rev",
            impactKind: "company_project_funds_decrease",
            amountCents: 2_000_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "冲销误付报销"
          }
        ]
      },
      // 1万退款
      {
        id: "f-ex-ref",
        projectId: "p1",
        sourceType: "payment_execution_refund",
        sourceBusinessId: "ref-1w",
        sourceBusinessCode: "TK-1W",
        factKind: "refund",
        entryKind: "original",
        occurredAt: new Date("2026-12-23T02:00:00.000Z"),
        recordedByUserId: "u-1",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          payee: { id: "co1", name: "甲公司" },
          actualPayer: { id: "sup-1", name: "钢材供应商" }
        },
        impacts: [
          {
            id: "i-ex-ref",
            impactKind: "company_project_funds_increase",
            amountCents: 1_000_000n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "供应商部分退款"
          }
        ]
      }
    ];

    const harness = makeSqlAndJsParityHarness(facts, [], {
      users: [
        { id: "u-1", name: "出纳张三" },
        { id: "u-2", name: "财务李四" }
      ]
    });

    const buffered = await harness.jsService.export(null, "u-1", {});
    const streamed = await harness.sqlService.exportStream(null, "u-1", {});
    const streamedBuffer = await collectStream(streamed.file.getStream());
    await streamed.done;

    for (const buf of [buffered.buffer, streamedBuffer]) {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
      const sheet = wb.getWorksheet("资金流水")!;
      const colByHeader = new Map<string, number>();
      sheet.getRow(1).eachCell((cell, col) => {
        colByHeader.set(cell.text, col);
      });

      expect(colByHeader.get("金额（元）")).toBe(7);
      expect(colByHeader.has("流入金额（元）")).toBe(true);
      expect(colByHeader.has("流出金额（元）")).toBe(true);
      expect(colByHeader.has("净变动（元）")).toBe(true);
      expect(colByHeader.has("对手方")).toBe(true);
      expect(colByHeader.has("经办人")).toBe(true);

      // 1 header + 4 data rows + 1 totals row = 6
      expect(sheet.rowCount).toBe(6);
      const totalsRow = sheet.getRow(6);

      // 金额（元）列严禁无符号翻倍求和（必须为空，绝不是 210000）
      expect(totalsRow.getCell(colByHeader.get("金额（元）")!).value).toBeNull();
      // 流入合计 = 100000 + 10000 = 110000（不被 20000 付款冲销虚增）
      expect(totalsRow.getCell(colByHeader.get("流入金额（元）")!).value).toBe(110000);
      // 流出合计 = 80000 + (-20000) = 60000
      expect(totalsRow.getCell(colByHeader.get("流出金额（元）")!).value).toBe(60000);
      // 净变动合计 = 100000 - 80000 + 20000 + 10000 = 50000 === 110000 - 60000
      expect(totalsRow.getCell(colByHeader.get("净变动（元）")!).value).toBe(50000);

      // 按业务编号核对各行对手方、经办人（含公式注入转义）与红字冲销列
      const rowByCode = new Map<string, number>();
      for (let r = 2; r <= 5; r++) {
        rowByCode.set(sheet.getRow(r).getCell(colByHeader.get("业务编号")!).text, r);
      }
      const inRow = sheet.getRow(rowByCode.get("SK-10W")!);
      expect(inRow.getCell(colByHeader.get("流入金额（元）")!).value).toBe(100000);
      expect(inRow.getCell(colByHeader.get("流出金额（元）")!).value).toBeNull();
      expect(inRow.getCell(colByHeader.get("对手方")!).value).toBe("发包业主公司");
      expect(inRow.getCell(colByHeader.get("经办人")!).value).toBe("出纳张三");

      const outRow = sheet.getRow(rowByCode.get("FK-8W")!);
      expect(outRow.getCell(colByHeader.get("流入金额（元）")!).value).toBeNull();
      expect(outRow.getCell(colByHeader.get("流出金额（元）")!).value).toBe(80000);
      expect(outRow.getCell(colByHeader.get("对手方")!).value).toBe("钢材供应商");
      expect(outRow.getCell(colByHeader.get("经办人")!).value).toBe("财务李四");

      const revRow = sheet.getRow(rowByCode.get("BX-2W-REV")!);
      expect(revRow.getCell(colByHeader.get("类型")!).value).toBe("付款冲销");
      expect(revRow.getCell(colByHeader.get("流入金额（元）")!).value).toBeNull();
      expect(revRow.getCell(colByHeader.get("流出金额（元）")!).value).toBe(-20000);
      expect(revRow.getCell(colByHeader.get("净变动（元）")!).value).toBe(20000);
      expect(revRow.getCell(colByHeader.get("对手方")!).value).toBe("'=危险公式对手方");
      expect(revRow.getCell(colByHeader.get("经办人")!).value).toBe("财务李四");
    }
  });

  it("R1 Audit Item 7: subtracts confirmed outboundLoanOffset when payment correction updates cash outflow in both SQL and in-memory paths", async () => {
    const facts: MockFact[] = [
      // Partial offset: original total 100,000 (cash 60,000 + offset 40,000), corrected total 90,000 => net cash outflow = 50,000
      {
        id: "f-pay-partial",
        projectId: "p1",
        sourceType: "payment_execution",
        sourceBusinessId: "pe-partial",
        paymentExecutionId: "pe-partial",
        sourceBusinessCode: "FK-OFF-1",
        factKind: "downstream_payment",
        entryKind: "original",
        sourceSnapshot: { outboundLoanOffset: { offsetAmountCents: "40000" } },
        occurredAt: new Date("2026-12-10T02:00:00.000Z"),
        recordedByUserId: "u-1",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "sup-1", name: "抵扣供应商甲" }
        },
        impacts: [
          {
            id: "i-pay-partial",
            impactKind: "company_project_funds_decrease",
            amountCents: 60_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "部分抵扣付款现金支出"
          }
        ]
      },
      // Reversed offset: DB offset is reversed, so corrected total 75,000 is full cash outflow 75,000 (must NOT leak snapshot)
      {
        id: "f-pay-reversed-offset",
        projectId: "p1",
        sourceType: "payment_execution",
        sourceBusinessId: "pe-rev-off",
        paymentExecutionId: "pe-rev-off",
        sourceBusinessCode: "FK-OFF-2",
        factKind: "downstream_payment",
        entryKind: "original",
        sourceSnapshot: { outboundLoanOffset: { offsetAmountCents: "20000" } },
        occurredAt: new Date("2026-12-11T02:00:00.000Z"),
        recordedByUserId: "u-1",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "sup-2", name: "冲销抵扣供应商乙" }
        },
        impacts: [
          {
            id: "i-pay-reversed-offset",
            impactKind: "company_project_funds_decrease",
            amountCents: 80_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "已冲销抵扣付款"
          }
        ]
      },
      // Corrected total <= offset (corrected 30,000 vs offset 40,000) => clamped to 0 and omitted from cash flow
      {
        id: "f-pay-zeroed",
        projectId: "p1",
        sourceType: "payment_execution",
        sourceBusinessId: "pe-zeroed",
        paymentExecutionId: "pe-zeroed",
        sourceBusinessCode: "FK-OFF-3",
        factKind: "downstream_payment",
        entryKind: "original",
        sourceSnapshot: { outboundLoanOffset: { offsetAmountCents: "40000" } },
        occurredAt: new Date("2026-12-12T02:00:00.000Z"),
        recordedByUserId: "u-1",
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: {
          actualPayer: { id: "co1", name: "甲公司" },
          payee: { id: "sup-3", name: "全额抵扣供应商丙" }
        },
        impacts: [
          {
            id: "i-pay-zeroed",
            impactKind: "company_project_funds_decrease",
            amountCents: 10_000n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "更正后现金归零"
          }
        ]
      }
    ];

    const jsPrisma = {
      $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work({})),
      operatingFact: { findMany: jest.fn().mockResolvedValue(facts) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", code: "XM-01", name: "一号项目" }]) },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pe-partial", paymentRequestId: "pr-1", companyEntityIdSnapshot: "co1", companyEntityNameSnapshot: "甲公司" },
          { id: "pe-rev-off", paymentRequestId: "pr-2", companyEntityIdSnapshot: "co1", companyEntityNameSnapshot: "甲公司" },
          { id: "pe-zeroed", paymentRequestId: "pr-3", companyEntityIdSnapshot: "co1", companyEntityNameSnapshot: "甲公司" }
        ])
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentExecutionId: "pe-partial",
            originalPaidAt: new Date("2026-12-10T02:00:00.000Z"),
            correctedPaidAt: new Date("2026-12-10T02:00:00.000Z"),
            correctedAmountCents: 90_000n
          },
          {
            paymentExecutionId: "pe-rev-off",
            originalPaidAt: new Date("2026-12-11T02:00:00.000Z"),
            correctedPaidAt: new Date("2026-12-11T02:00:00.000Z"),
            correctedAmountCents: 75_000n
          },
          {
            paymentExecutionId: "pe-zeroed",
            originalPaidAt: new Date("2026-12-12T02:00:00.000Z"),
            correctedPaidAt: new Date("2026-12-12T02:00:00.000Z"),
            correctedAmountCents: 30_000n
          }
        ])
      },
      paymentExecutionOutboundLoanOffset: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "pe-partial", offsetAmountCents: 40_000n, status: "confirmed", reversedAt: null },
          { paymentExecutionId: "pe-rev-off", offsetAmountCents: 20_000n, status: "reversed", reversedAt: new Date("2026-12-11T03:00:00.000Z") },
          { paymentExecutionId: "pe-zeroed", offsetAmountCents: 40_000n, status: "confirmed", reversedAt: null }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "出纳甲" }]) }
    };

    const visibility = {
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p1"]),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([["p1", ["finance_director"]]])
      )
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const jsService = new FundFlowService(jsPrisma as never, visibility as never, audit as never);
    const jsRes = await jsService.list(null, "u-1", {});
    expect(jsRes.rows.map((item) => ({ code: item.sourceBusinessCode, amountCents: item.amountCents }))).toEqual([
      { code: "FK-OFF-2", amountCents: "75000" },
      { code: "FK-OFF-1", amountCents: "50000" }
    ]);
    expect(jsRes.summary.outflowCents).toBe("125000");

    // Verify SQL pushdown query joins PaymentExecutionOutboundLoanOffset and applies GREATEST(corrected - offset, 0)
    const capturedSql: string[] = [];
    const sqlTx = {
      $queryRaw: jest.fn(async (query: { sql?: string; strings?: readonly string[] }) => {
        const text = query.sql ?? (query.strings ? query.strings.join("?") : "");
        capturedSql.push(text);
        if (text.includes("totalCount")) {
          return [{ totalCount: 0, totalInCents: "0", totalOutCents: "0", netCents: "0" }];
        }
        return [];
      }),
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", code: "XM-01", name: "一号项目" }]) }
    };
    const sqlPrisma = {
      $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work(sqlTx)),
      $queryRaw: sqlTx.$queryRaw,
      operatingFact: { aggregate: jest.fn() },
      project: sqlTx.project
    };
    const sqlService = new FundFlowService(sqlPrisma as never, visibility as never, audit as never);
    await sqlService.list(null, "u-1", {});
    expect(capturedSql.some((s) => s.includes('LEFT JOIN "PaymentExecutionOutboundLoanOffset" olo'))).toBe(true);
    expect(capturedSql.some((s) => s.includes('GREATEST(') && s.includes('olo."offsetAmountCents"'))).toBe(true);
  });

  it("B5 & B19: classifies owner_payment_to_company and owner_payment_to_affiliate as receipt (到账) while keeping affiliate_remittance_to_company as transfer_in and fixing project deep-links", async () => {
    const facts = [
      {
        id: "f-owner-direct",
        projectId: "p1",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "up-owner-co",
        sourceBusinessCode: "YZ-DIRECT-1",
        factKind: "owner_payment",
        entryKind: "original",
        occurredAt: new Date("2026-12-12T01:00:00.000Z"),
        affiliateNameSnapshot: "总包公司",
        subjectSnapshot: { actualPayer: { id: "owner-1", name: "建设单位甲" }, payee: { id: "co1", name: "甲公司" } },
        sourceSnapshot: { factType: "owner_payment_to_company" },
        impacts: [
          {
            id: "i-owner-co",
            impactKind: "company_project_funds_increase",
            amountCents: 500_000n,
            direction: "increase" as const,
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "业主直接向我方总包公司付款"
          }
        ]
      },
      {
        id: "f-owner-aff",
        projectId: "p1",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "up-owner-aff",
        sourceBusinessCode: "YZ-AFF-1",
        factKind: "owner_payment",
        entryKind: "original",
        occurredAt: new Date("2026-12-12T02:00:00.000Z"),
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: { actualPayer: { id: "owner-1", name: "建设单位甲" }, payee: { id: "aff-1", name: "施工企业A" } },
        sourceSnapshot: { factType: "owner_payment_to_affiliate" },
        impacts: [
          {
            id: "i-owner-aff",
            impactKind: "construction_enterprise_funds_increase",
            amountCents: 300_000n,
            direction: "increase" as const,
            subjectKind: "construction_enterprise",
            subjectId: "aff-1",
            description: "业主向施工企业付款"
          }
        ]
      },
      {
        id: "f-remit",
        projectId: "p1",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "up-remit",
        sourceBusinessCode: "SG-REMIT-1",
        factKind: "fund_movement",
        entryKind: "original",
        occurredAt: new Date("2026-12-12T03:00:00.000Z"),
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: { actualPayer: { id: "aff-1", name: "施工企业A" }, payee: { id: "co1", name: "甲公司" } },
        sourceSnapshot: { factType: "affiliate_remittance_to_company" },
        impacts: [
          {
            id: "i-remit",
            impactKind: "company_project_funds_increase",
            amountCents: 200_000n,
            direction: "increase" as const,
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "施工企业向我方拨款"
          }
        ]
      }
    ];

    const harness = makeSqlAndJsParityHarness(facts);
    const receiptSql = await harness.sqlService.list(null, "u-1", { type: "receipt" });
    const receiptJs = await harness.jsService.list(null, "u-1", { type: "receipt" });
    expect(receiptSql).toEqual(receiptJs);
    expect(receiptSql.rows.map((r) => r.factId).sort()).toEqual(["f-owner-aff", "f-owner-direct"]);
    expect(receiptSql.rows.every((r) => r.targetPath === "/业主结算与收款?projectId=p1")).toBe(true);

    const transferSql = await harness.sqlService.list(null, "u-1", { type: "transfer_in" });
    const transferJs = await harness.jsService.list(null, "u-1", { type: "transfer_in" });
    expect(transferSql).toEqual(transferJs);
    expect(transferSql.rows.map((r) => r.factId)).toEqual(["f-remit"]);
    expect(transferSql.rows[0]?.targetPath).toBe("/项目经营?projectId=p1&tab=affiliate-business");
  });

  it("B6 P1-1: preserves 1st date correction when 2nd correction changes only amount (SQL and JS parity)", async () => {
    const facts = [
      {
        id: "f-pay-b6",
        projectId: "p1",
        sourceType: "payment_execution",
        sourceBusinessId: "exec-b6",
        paymentExecutionId: "exec-b6",
        sourceBusinessCode: "FK-B6-01",
        factKind: "payment",
        entryKind: "original",
        occurredAt: new Date("2026-11-01T06:00:00.000Z"),
        affiliateNameSnapshot: "施工企业A",
        subjectSnapshot: { actualPayer: { id: "co1", name: "甲公司" }, payee: { id: "cp1", name: "供应商" } },
        impacts: [
          {
            id: "i-pay-b6",
            impactKind: "company_project_funds_decrease",
            amountCents: 100_000n,
            direction: "decrease" as const,
            subjectKind: "participating_company",
            subjectId: "co1",
            description: "合同实付"
          }
        ]
      }
    ];
    const harness = makeSqlAndJsParityHarness(facts, [{ id: "exec-b6", paymentRequestId: "req-b6" }], {
      paymentCorrections: [
        {
          id: "corr-b6-1",
          paymentExecutionId: "exec-b6",
          status: "confirmed",
          originalPaidAt: new Date("2026-11-01T00:00:00.000Z"),
          correctedPaidAt: new Date("2026-11-05T00:00:00.000Z"),
          correctedAmountCents: 100_000n,
          confirmedAt: new Date("2026-11-06T01:00:00.000Z"),
          createdAt: new Date("2026-11-06T00:00:00.000Z")
        },
        {
          id: "corr-b6-2",
          paymentExecutionId: "exec-b6",
          status: "confirmed",
          originalPaidAt: new Date("2026-11-05T00:00:00.000Z"),
          correctedPaidAt: new Date("2026-11-05T00:00:00.000Z"),
          correctedAmountCents: 85_000n,
          confirmedAt: new Date("2026-11-07T01:00:00.000Z"),
          createdAt: new Date("2026-11-07T00:00:00.000Z")
        }
      ]
    });

    const sqlRes = await harness.sqlService.list(null, "u-1", {});
    const jsRes = await harness.jsService.list(null, "u-1", {});
    expect(sqlRes).toEqual(jsRes);
    expect(sqlRes.rows[0]).toMatchObject({
      factId: "f-pay-b6",
      occurredAt: "2026-11-05T00:00:00.000Z",
      amountCents: "85000"
    });
    const joinedSql = harness.executedSqls.join("\n");
    expect(joinedSql).toContain('((f."occurredAt" AT TIME ZONE \'UTC\') AT TIME ZONE \'Asia/Shanghai\')::date');
    expect(joinedSql).not.toContain('IS DISTINCT FROM lpc."originalPaidAt"');
  });
});
