import { chinaDateOnly, type RoleKey } from "@jiangkong/shared-domain";
import {
  planAccountSourceAllocations,
  planAccountSourceAllocationsBatch
} from "./fund-source-auto-allocation.helper";
import { readRegisteredCompanyOwnedSources } from "./registered-company-owned-fund-source";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { linkExpensePublicCashCost } from "../expense-claim/expense-public-cash-cost-link";
import { parseMoneyCentsInput } from "../money/decimal-money";
import { assertPaymentExecutionAuthority } from "../payment/payment-execution-authority";
import { assertRegisteredPaymentActor, availableRegisteredBalance, RegisteredBalanceDecimal } from "../payment/registered-payment-funding";

export type OperationalOpeningTreatment = "not_included" | "included_in_opening";

export interface RegisteredOperationalFunding {
  scopeKey: string;
  expectedRegistrationId: string;
  openingTreatment?: OperationalOpeningTreatment;
  openingReason?: string;
  openingEvidence?: string;
  sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
  autoAllocateSources?: boolean;
  costAllocations?: Array<{ costImpactId: string; amountCents: string }>;
}

export type OperationalPaymentSource = "expense_claim_payment_execution" | "spot_procurement_payment_execution";

interface OperationalPayment {
  sourceType: OperationalPaymentSource;
  executionId: string;
  actorUserId: string;
  projectId: string | null;
  originalDebtorCompanyId: string | null;
  amountCents: bigint;
  paidAt: Date;
  directorProxyReason?: string;
  effectiveRoles?: readonly RoleKey[];
}

function executionReference(input: Pick<OperationalPayment, "sourceType" | "executionId">) {
  return input.sourceType === "expense_claim_payment_execution"
    ? { expenseExecutionId: input.executionId }
    : { spotExecutionId: input.executionId };
}

function validateFunding(input: OperationalPayment, funding: RegisteredOperationalFunding) {
  const openingTreatment: OperationalOpeningTreatment =
    funding.openingTreatment === "included_in_opening" ? "included_in_opening" : "not_included";
  if (funding.openingTreatment !== undefined && funding.openingTreatment !== "not_included" && funding.openingTreatment !== "included_in_opening") {
    throw new BadRequestException("期初核对口径不正确");
  }
  if (openingTreatment === "included_in_opening") {
    if ((funding.sourceAllocations?.length ?? 0) > 0) {
      throw new BadRequestException("已含在当前核对余额内的历史付款不能填写资金来源扣减分摊");
    }
    if (funding.costAllocations?.length) {
      throw new BadRequestException("已含在当前核对余额内的历史付款不能填写公共现金费用分摊");
    }
    const openingReason = funding.openingReason?.trim() ?? "";
    if (!openingReason) {
      throw new BadRequestException("请填写已含在当前核对余额内的核对说明");
    }
    const openingEvidence = funding.openingEvidence?.trim() || null;
    const payloadFingerprint = createHash("sha256").update(JSON.stringify([
      input.sourceType, input.executionId, input.actorUserId, input.projectId, input.originalDebtorCompanyId,
      input.amountCents.toString(), input.paidAt.toISOString(), funding.scopeKey, funding.expectedRegistrationId,
      "included_in_opening", openingReason, openingEvidence
    ])).digest("hex");
    return {
      openingTreatment,
      openingReason,
      openingEvidence,
      autoAllocate: false,
      lines: [] as Array<{ sourceBatchId: string; amountCents: bigint }>,
      costLines: undefined,
      payloadFingerprint
    };
  }
  if (funding.autoAllocateSources === true && (funding.sourceAllocations?.length ?? 0) > 0) {
    throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
  }
  const autoAllocate =
    funding.autoAllocateSources === true || funding.sourceAllocations === undefined;
  const lines = autoAllocate
    ? ([] as Array<{ sourceBatchId: string; amountCents: bigint }>)
    : funding.sourceAllocations!.map(line => ({
        sourceBatchId: line.sourceBatchId, amountCents: parseMoneyCentsInput(line.amountCents, "金额", "请填写有效的资金来源金额"),
      })).sort((a, b) => a.sourceBatchId.localeCompare(b.sourceBatchId));
  if (
    !autoAllocate &&
    (new Set(lines.map(line => line.sourceBatchId)).size !== lines.length ||
      lines.some(line => line.amountCents <= 0n) ||
      lines.reduce((sum, line) => sum + line.amountCents, 0n) !== input.amountCents)
  ) {
    throw new BadRequestException("资金来源必须逐笔明确，合计等于实际付款金额");
  }
  const costAllocations = funding.costAllocations;
  if (costAllocations && (funding.scopeKey !== "public_cash" || input.sourceType !== "expense_claim_payment_execution")) {
    throw new BadRequestException("只有费用公共现金实付可记录原确认费用分摊");
  }
  const costLines = costAllocations?.map(line => ({
    costImpactId: line.costImpactId,
    amountCents: parseMoneyCentsInput(line.amountCents, "金额", "请填写有效的费用分摊金额")
  })).sort((a, b) => a.costImpactId.localeCompare(b.costImpactId));
  if (costLines && (!costLines.length || new Set(costLines.map(line => line.costImpactId)).size !== costLines.length ||
      costLines.some(line => line.amountCents <= 0n) ||
      costLines.reduce((sum, line) => sum + line.amountCents, 0n) > input.amountCents)) {
    throw new BadRequestException("原确认费用应逐笔明确，合计不能超过公共现金实付金额");
  }
  const payloadFingerprint = createHash("sha256").update(JSON.stringify([
    input.sourceType, input.executionId, input.actorUserId, input.projectId, input.originalDebtorCompanyId,
    input.amountCents.toString(), input.paidAt.toISOString(), funding.scopeKey, funding.expectedRegistrationId,
    autoAllocate ? "auto_allocate_sources" : lines.map(line => [line.sourceBatchId, line.amountCents.toString()]),
    ...(costLines ? [costLines.map(line => [line.costImpactId, line.amountCents.toString()])] : []),
  ])).digest("hex");
  return { openingTreatment, openingReason: null, openingEvidence: null, autoAllocate, lines, costLines, payloadFingerprint };
}

type StoredOperationalPayer = {
  id: string;
  actualPayerCompanyId: string | null;
  originalDebtorCompanyId: string | null;
  openingTreatment?: string;
};
type CompanyOperationalPayment = {
  actualPayerCompanyId: string;
  relationshipEntryId: string | null;
  openingTreatment?: OperationalOpeningTreatment;
};
type CashOperationalPayment = {
  actualPayerKind: "public_cash";
  actualPayerCompanyId: null;
  relationshipEntryId: null;
  openingTreatment?: OperationalOpeningTreatment;
};
export type OperationalPaymentResult = CompanyOperationalPayment | CashOperationalPayment;

function result(row: StoredOperationalPayer): OperationalPaymentResult {
  const openingExtra = row.openingTreatment === "included_in_opening"
    ? { openingTreatment: "included_in_opening" as const }
    : {};
  if (row.actualPayerCompanyId === null) {
    return { actualPayerKind: "public_cash", actualPayerCompanyId: null, relationshipEntryId: null, ...openingExtra };
  }
  return {
    actualPayerCompanyId: row.actualPayerCompanyId,
    relationshipEntryId: row.originalDebtorCompanyId !== null && row.actualPayerCompanyId !== row.originalDebtorCompanyId ? row.id : null,
    ...openingExtra,
  };
}

export function observeRegisteredOperationalPaymentSource(
  tx: Prisma.TransactionClient, input: Pick<OperationalPayment, "sourceType" | "executionId">,
) {
  return tx.registeredOperationalPayment.findUnique({ where: executionReference(input), select: {
    id: true, actualPayerCompanyId: true, actualPayerName: true, originalDebtorCompanyId: true, openingTreatment: true,
  } });
}

export async function readRegisteredOperationalPayment(
  tx: Prisma.TransactionClient, input: OperationalPayment & { funding?: RegisteredOperationalFunding },
): Promise<OperationalPaymentResult | null> {
  const row = await tx.registeredOperationalPayment.findUnique({ where: executionReference(input) });
  if (!row && !input.funding) return null;
  if (!row || !input.funding || validateFunding(input, input.funding).payloadFingerprint !== row.payloadFingerprint) {
    throw new ConflictException("原实付记录的资金凭据与本次提交不同，请查询原实付结果");
  }
  return result(row);
}

export interface OperationalPaymentSettledMeta {
  operationalPaymentId: string;
  accountId: string;
  registrationId: string | null;
  sourceBatchIdMap: Map<string, string>;
  allocatedSourceBatchIds: string[];
}

export interface OperationalPaymentBatchSettledMeta {
  accountId: string;
  finalRegistrationId: string | null;
  sourceBatchIdMap: Map<string, string>;
  allocatedSourceBatchIds: string[];
}

export async function appendRegisteredOperationalPayment(
  tx: Prisma.TransactionClient, input: OperationalPayment & { funding: RegisteredOperationalFunding; onSettled?: (meta: OperationalPaymentSettledMeta) => void },
): Promise<OperationalPaymentResult> {
  const { projectId, originalDebtorCompanyId, funding, actorUserId, paidAt } = input;
  if (input.sourceType === "spot_procurement_payment_execution" && !projectId) {
    throw new ConflictException("零星采购项目尚未明确，请核对原单");
  }
  const { openingTreatment, openingReason, openingEvidence, autoAllocate, lines: validatedLines, costLines, payloadFingerprint } = validateFunding(input, funding);
  const roles = await assertRegisteredPaymentActor(tx, actorUserId);
  const account = await tx.registeredFundAccount.findUnique({ where: { scopeKey: funding.scopeKey }, include: { company: true } });
  const isPublicCash = funding.scopeKey === "public_cash";
  const company = account?.company;
  if (!account || (isPublicCash
    ? account.kind !== "public_cash" || account.companyEntityId !== null
    : account.kind !== "company" || !company?.isActive || !company.unifiedSocialCreditCode)) {
    throw new ConflictException(isPublicCash ? "公共现金账户尚未核对登记" : "请选择具有有效法人资料的登记公司账户");
  }
  await tx.$queryRaw(Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${account.id} FOR UPDATE`);
  await assertPaymentExecutionAuthority(tx, {
    actorUserId,
    accountKind: isPublicCash ? "public_cash" : "company",
    accountId: account.id,
    directorProxyReason: input.directorProxyReason,
    globalRoles: roles,
    ...(input.effectiveRoles ? { effectiveRoles: input.effectiveRoles } : {})
  });
  const current = await tx.fundAccountBalanceRegistration.findFirst({
    where: { accountId: account.id, status: "confirmed" }, orderBy: { version: "desc" }, include: { sources: true },
  });
  if (!current || current.id !== funding.expectedRegistrationId) throw new ConflictException("登记余额版本已变化，请核对原实付结果并刷新");
  const paidDay = chinaDateOnly(paidAt);
  if (openingTreatment === "included_in_opening") {
    if (paidDay > current.asOfDate) {
      throw new ConflictException(`付款日期（${paidDay}）晚于所选账户最近核对日期（${current.asOfDate}），尚未含在当前核对余额内，请按核对后实付登记`);
    }
    const id = randomUUID();
    const row = await tx.registeredOperationalPayment.create({ data: {
      id, ...executionReference(input), accountId: account.id, registrationId: null,
      previousRegistrationId: current.id, openingTreatment: "included_in_opening",
      openingReason, openingEvidence,
      actualPayerCompanyId: isPublicCash ? null : company!.id, originalDebtorCompanyId,
      actualPayerName: isPublicCash ? "公共现金" : company!.name, projectId, actorUserId,
      amountCents: input.amountCents, paidAt, payloadFingerprint,
    } });
    await tx.$executeRaw`SET CONSTRAINTS public."RegisteredOperationalPayment_conservation" IMMEDIATE`;
    input.onSettled?.({
      operationalPaymentId: row.id,
      accountId: account.id,
      registrationId: null,
      sourceBatchIdMap: new Map(),
      allocatedSourceBatchIds: []
    });
    return result(row);
  }
  if (paidDay < current.asOfDate) {
    throw new ConflictException("所选登记余额已覆盖付款日期，请先核对历史实付或改选「已含在当前核对余额内」，避免再次扣减");
  }
  const available = await availableRegisteredBalance(tx, current);
  const amountYuan = new RegisteredBalanceDecimal(input.amountCents.toString()).div(100);
  if (available.balanceYuan === null || available.balanceYuan.lt(amountYuan) ||
      available.heldTransferAllocations.some(hold => hold.candidateSourceIds.length !== 1)) {
    throw new ConflictException("实际付款账户余额不足或待核对");
  }
  const isCrossCompanyProxy = Boolean(
    !isPublicCash && company && originalDebtorCompanyId && company.id !== originalDebtorCompanyId
  );
  let resolvedLines = validatedLines;
  if (autoAllocate) {
    const ownedCandidateIds = isCrossCompanyProxy
      ? available.sources.filter(source => source.projectStatus !== "project").map(source => source.id)
      : [];
    const provenOwned = ownedCandidateIds.length
      ? await readRegisteredCompanyOwnedSources(tx, ownedCandidateIds)
      : new Map<string, string>();
    const planned = planAccountSourceAllocations({
      available,
      amountCents: input.amountCents,
      ownedByCompanyIdMap: provenOwned,
      context: {
        accountKind: isPublicCash ? "public_cash" : "company",
        payerCompanyId: isPublicCash ? null : company!.id,
        originalDebtorCompanyId,
        isCrossCompanyProxy,
        projectId,
        crossCompanyPolicy: "operational"
      }
    });
    resolvedLines = planned.allocations.map(line => ({
      sourceBatchId: line.sourceBatchId,
      amountCents: BigInt(line.amountCents!)
    }));
  }
  const debit = new Map(resolvedLines.map(line => [line.sourceBatchId, new RegisteredBalanceDecimal(line.amountCents.toString()).div(100)]));
  if (!autoAllocate) {
    const unassigned = isCrossCompanyProxy
      ? available.sources.filter(source => debit.has(source.id) && source.projectStatus !== "project").map(source => source.id) : [];
    const provenOwned = unassigned.length
      ? await readRegisteredCompanyOwnedSources(tx, unassigned)
      : new Map<string, string>();
    for (const [sourceBatchId, amount] of debit) {
      const source = available.sources.find(item => item.id === sourceBatchId);
      const eligible = Boolean(
        source && (
          !isCrossCompanyProxy
            ? source.projectStatus === "project" || source.projectStatus === "pending" || source.projectStatus === "company_daily"
            : (projectId !== null && source.projectStatus === "project"
                ? source.projectId === projectId
                : source.projectStatus !== "project" && provenOwned.get(source.id) === company?.id)
        )
      );
      if (!source || !eligible || source.amountYuan.lt(amount) ||
          available.pendingAllocations.some(pending => pending.candidateSourceIds.includes(sourceBatchId))) {
        throw new ConflictException("所选项目资金来源余额不足或待核对");
      }
    }
  }
  await tx.registeredFundAccount.update({ where: { id: account.id }, data: { writeRevision: { increment: 1 } } });
  const id = randomUUID();
  const latest = await tx.fundAccountBalanceRegistration.findFirstOrThrow({ where: { accountId: account.id }, orderBy: { version: "desc" } });
  const registration = await tx.fundAccountBalanceRegistration.create({ data: {
    kind: "operational_payment", status: "confirmed", accountId: account.id, previousRegistrationId: current.id,
    version: latest.version + 1, balanceYuan: new RegisteredBalanceDecimal(current.balanceYuan!.toFixed(4)).minus(amountYuan),
    coveredExecutionIds: current.coveredExecutionIds, asOfDate: current.asOfDate,
    evidenceReference: input.executionId, reconciliationNote: "按原业务实际付款来源扣减", reason: "登记资金实际付款",
    idempotencyKey: `operational-payment:${id}`, payloadFingerprint,
    createdByUserId: actorUserId, confirmedByUserId: actorUserId, confirmedAt: new Date(),
  } });
  const sourceBatchIdMap = new Map<string, string>();
  const nextSourceBatches = current.sources.map(source => {
    const nextBatchId = randomUUID();
    sourceBatchIdMap.set(source.id, nextBatchId);
    return {
      id: nextBatchId,
      registrationId: registration.id, lineNo: source.lineNo, previousSourceBatchId: source.id, sourceStatus: source.sourceStatus,
      sourceName: source.sourceName, projectStatus: source.projectStatus, projectId: source.projectId,
      amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(debit.get(source.id) ?? 0),
    };
  });
  await tx.fundAccountSourceBatch.createMany({ data: nextSourceBatches });
  const row = await tx.registeredOperationalPayment.create({ data: {
    id, ...executionReference(input), accountId: account.id, registrationId: registration.id,
    previousRegistrationId: current.id, actualPayerCompanyId: isPublicCash ? null : company!.id, originalDebtorCompanyId,
    actualPayerName: isPublicCash ? "公共现金" : company!.name, projectId, actorUserId, amountCents: input.amountCents, paidAt, payloadFingerprint,
    allocations: { create: resolvedLines },
  } });
  if (costLines && projectId) await linkExpensePublicCashCost(tx, row.id, input.executionId, projectId, costLines);
  await tx.$executeRaw`SET CONSTRAINTS public."RegisteredOperationalPayment_conservation", public."FundAccountBalanceRegistration_operational_payment" IMMEDIATE`;
  if (isPublicCash) {
    await tx.$executeRaw`SET CONSTRAINTS public."FundAccountBalanceRegistration_transfer_capacity" IMMEDIATE`;
  }
  input.onSettled?.({
    operationalPaymentId: row.id,
    accountId: account.id,
    registrationId: registration.id,
    sourceBatchIdMap,
    allocatedSourceBatchIds: resolvedLines.map(line => line.sourceBatchId)
  });
  return result(row);
}

export interface RegisteredOperationalBatchItem {
  executionId: string;
  projectId: string | null;
  originalDebtorCompanyId: string | null;
  amountCents: bigint;
  sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
  autoAllocateSources?: boolean;
  costAllocations?: Array<{ costImpactId: string; amountCents: string }>;
}

export interface RegisteredOperationalBatchInput {
  actorUserId: string;
  paidAt: Date;
  scopeKey: string;
  expectedRegistrationId: string;
  openingTreatment?: OperationalOpeningTreatment;
  openingReason?: string;
  openingEvidence?: string;
  autoAllocateSources?: boolean;
  directorProxyReason?: string;
  effectiveRoles?: readonly RoleKey[];
  items: readonly RegisteredOperationalBatchItem[];
  onSettled?: (meta: OperationalPaymentBatchSettledMeta) => void;
}

export async function appendRegisteredOperationalPaymentBatch(
  tx: Prisma.TransactionClient,
  input: RegisteredOperationalBatchInput
): Promise<Map<string, OperationalPaymentResult>> {
  if (input.items.length < 2 || input.items.length > 50) {
    throw new BadRequestException("合并实付笔数须在 2 至 50 笔之间");
  }
  const rawOpeningTreatment = input.openingTreatment;
  if (
    rawOpeningTreatment !== undefined &&
    rawOpeningTreatment !== "not_included" &&
    rawOpeningTreatment !== "included_in_opening"
  ) {
    throw new BadRequestException("期初核对口径不正确");
  }
  const openingTreatment: OperationalOpeningTreatment =
    rawOpeningTreatment === "included_in_opening" ? "included_in_opening" : "not_included";
  const openingReason = input.openingReason?.trim() ?? "";
  const openingEvidence = input.openingEvidence?.trim() || null;

  if (openingTreatment === "included_in_opening") {
    if (!openingReason) {
      throw new BadRequestException("请填写已含在当前核对余额内的核对说明");
    }
    for (const item of input.items) {
      if ((item.sourceAllocations?.length ?? 0) > 0) {
        throw new BadRequestException("已含在当前核对余额内的历史付款不能填写资金来源扣减分摊");
      }
      if (item.costAllocations?.length) {
        throw new BadRequestException("已含在当前核对余额内的历史付款不能填写公共现金费用分摊");
      }
    }
  } else if (openingReason) {
    throw new BadRequestException("非已含期初付款无需填写期初核对说明");
  }

  const isPublicCash = input.scopeKey === "public_cash";
  const validatedItems = input.items.map((item) => {
    const validated = validateFunding(
      {
        sourceType: "expense_claim_payment_execution",
        executionId: item.executionId,
        actorUserId: input.actorUserId,
        projectId: item.projectId,
        originalDebtorCompanyId: item.originalDebtorCompanyId,
        amountCents: item.amountCents,
        paidAt: input.paidAt
      },
      {
        scopeKey: input.scopeKey,
        expectedRegistrationId: input.expectedRegistrationId,
        openingTreatment,
        openingReason: openingTreatment === "included_in_opening" ? openingReason : undefined,
        openingEvidence: openingTreatment === "included_in_opening" ? (openingEvidence ?? undefined) : undefined,
        sourceAllocations: item.sourceAllocations,
        autoAllocateSources: item.autoAllocateSources ?? input.autoAllocateSources,
        ...(item.costAllocations ? { costAllocations: item.costAllocations } : {})
      }
    );
    if (openingTreatment === "not_included" && item.costAllocations?.length && item.projectId === null) {
      throw new BadRequestException("公司日常报销单不能填写项目原确认费用分摊");
    }
    return { item, ...validated };
  });

  const roles = await assertRegisteredPaymentActor(tx, input.actorUserId);
  const account = await tx.registeredFundAccount.findUnique({
    where: { scopeKey: input.scopeKey },
    include: { company: true }
  });
  const company = account?.company;
  if (
    !account ||
    (isPublicCash
      ? account.kind !== "public_cash" || account.companyEntityId !== null
      : account.kind !== "company" || !company?.isActive || !company.unifiedSocialCreditCode)
  ) {
    throw new ConflictException(isPublicCash ? "公共现金账户尚未核对登记" : "请选择具有有效法人资料的登记公司账户");
  }

  await tx.$queryRaw(Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${account.id} FOR UPDATE`);
  await assertPaymentExecutionAuthority(tx, {
    actorUserId: input.actorUserId,
    accountKind: isPublicCash ? "public_cash" : "company",
    accountId: account.id,
    directorProxyReason: input.directorProxyReason,
    globalRoles: roles,
    ...(input.effectiveRoles ? { effectiveRoles: input.effectiveRoles } : {})
  });

  const current = await tx.fundAccountBalanceRegistration.findFirst({
    where: { accountId: account.id, status: "confirmed" },
    orderBy: { version: "desc" },
    include: { sources: true }
  });
  if (!current || current.id !== input.expectedRegistrationId) {
    throw new ConflictException("登记余额版本已变化，请核对原实付结果并刷新");
  }

  const paidDay = chinaDateOnly(input.paidAt);
  const results = new Map<string, OperationalPaymentResult>();

  if (openingTreatment === "included_in_opening") {
    if (paidDay > current.asOfDate) {
      throw new ConflictException(
        `付款日期（${paidDay}）晚于所选账户最近核对日期（${current.asOfDate}），尚未含在当前核对余额内，请按核对后实付登记`
      );
    }
    await tx.registeredFundAccount.update({
      where: { id: account.id },
      data: { writeRevision: { increment: 1 } }
    });
    for (const entry of validatedItems) {
      const id = randomUUID();
      const row = await tx.registeredOperationalPayment.create({
        data: {
          id,
          expenseExecutionId: entry.item.executionId,
          accountId: account.id,
          registrationId: null,
          previousRegistrationId: current.id,
          openingTreatment: "included_in_opening",
          openingReason: entry.openingReason,
          openingEvidence: entry.openingEvidence,
          actualPayerCompanyId: isPublicCash ? null : company!.id,
          originalDebtorCompanyId: entry.item.originalDebtorCompanyId,
          actualPayerName: isPublicCash ? "公共现金" : company!.name,
          projectId: entry.item.projectId,
          actorUserId: input.actorUserId,
          amountCents: entry.item.amountCents,
          paidAt: input.paidAt,
          payloadFingerprint: entry.payloadFingerprint
        }
      });
      results.set(entry.item.executionId, result(row));
    }
    await tx.$executeRaw`SET CONSTRAINTS public."RegisteredOperationalPayment_conservation" IMMEDIATE`;
    input.onSettled?.({
      accountId: account.id,
      finalRegistrationId: null,
      sourceBatchIdMap: new Map(),
      allocatedSourceBatchIds: []
    });
    return results;
  }

  if (paidDay < current.asOfDate) {
    throw new ConflictException(
      "所选登记余额已覆盖付款日期，请先核对历史实付或改选「已含在当前核对余额内」，避免再次扣减"
    );
  }

  const available = await availableRegisteredBalance(tx, current);
  const totalAmountCents = validatedItems.reduce((sum, entry) => sum + entry.item.amountCents, 0n);
  const totalAmountYuan = new RegisteredBalanceDecimal(totalAmountCents.toString()).div(100);
  if (
    available.balanceYuan === null ||
    available.balanceYuan.lt(totalAmountYuan) ||
    available.heldTransferAllocations.some((hold) => hold.candidateSourceIds.length !== 1)
  ) {
    throw new ConflictException("实际付款账户余额不足或待核对");
  }

  const anyAutoAllocate = validatedItems.some((entry) => entry.autoAllocate);
  const anyCrossCompany = validatedItems.some(
    (entry) =>
      !isPublicCash &&
      Boolean(company && entry.item.originalDebtorCompanyId && company.id !== entry.item.originalDebtorCompanyId)
  );
  const ownedCandidateIds = anyCrossCompany
    ? available.sources.filter((source) => source.projectStatus !== "project").map((source) => source.id)
    : [];
  const provenOwned = ownedCandidateIds.length
    ? await readRegisteredCompanyOwnedSources(tx, ownedCandidateIds)
    : new Map<string, string>();

  if (anyAutoAllocate) {
    const batchPlanned = planAccountSourceAllocationsBatch({
      available,
      accountKind: isPublicCash ? "public_cash" : "company",
      payerCompanyId: isPublicCash ? null : company!.id,
      crossCompanyPolicy: "operational",
      ownedByCompanyIdMap: provenOwned,
      items: validatedItems.map((entry) => ({
        itemKey: entry.item.executionId,
        amountCents: entry.item.amountCents,
        projectId: entry.item.projectId,
        originalDebtorCompanyId: entry.item.originalDebtorCompanyId,
        manualAllocations: entry.autoAllocate
          ? null
          : entry.lines.map((line) => ({
              sourceBatchId: line.sourceBatchId,
              amountCents: line.amountCents
            }))
      }))
    });
    batchPlanned.items.forEach((plannedItem, idx) => {
      validatedItems[idx]!.lines = plannedItem.allocations.map((line) => ({
        sourceBatchId: line.sourceBatchId,
        amountCents: BigInt(line.amountCents!)
      }));
    });
  } else {
    const totalDebitCentsBySource = new Map<string, bigint>();
    for (const entry of validatedItems) {
      for (const line of entry.lines) {
        totalDebitCentsBySource.set(
          line.sourceBatchId,
          (totalDebitCentsBySource.get(line.sourceBatchId) ?? 0n) + line.amountCents
        );
      }
    }

    const availableSourceById = new Map(available.sources.map((s) => [s.id, s]));

    for (const [sourceBatchId, debitCents] of totalDebitCentsBySource) {
      const source = availableSourceById.get(sourceBatchId);
      const debitYuan = new RegisteredBalanceDecimal(debitCents.toString()).div(100);
      if (
        !source ||
        source.amountYuan.lt(debitYuan) ||
        available.pendingAllocations.some((pending) => pending.candidateSourceIds.includes(sourceBatchId))
      ) {
        throw new ConflictException("所选项目资金来源余额不足或待核对");
      }
    }

    for (const entry of validatedItems) {
      const itemCrossCompany = Boolean(
        !isPublicCash &&
          company &&
          entry.item.originalDebtorCompanyId &&
          company.id !== entry.item.originalDebtorCompanyId
      );
      for (const line of entry.lines) {
        const source = availableSourceById.get(line.sourceBatchId);
        const eligible = Boolean(
          source &&
            (!itemCrossCompany
              ? source.projectStatus === "project" ||
                source.projectStatus === "pending" ||
                source.projectStatus === "company_daily"
              : entry.item.projectId !== null && source.projectStatus === "project"
                ? source.projectId === entry.item.projectId
                : source.projectStatus !== "project" && provenOwned.get(source.id) === company?.id)
        );
        if (!eligible) {
          throw new ConflictException("所选项目资金来源余额不足或待核对");
        }
      }
    }
  }

  await tx.registeredFundAccount.update({
    where: { id: account.id },
    data: { writeRevision: { increment: 1 } }
  });
  const latest = await tx.fundAccountBalanceRegistration.findFirstOrThrow({
    where: { accountId: account.id },
    orderBy: { version: "desc" }
  });

  let prevRegistrationId = current.id;
  let prevBalanceYuan = new RegisteredBalanceDecimal(current.balanceYuan!.toFixed(4));
  let nextVersion = latest.version + 1;
  const currentSourceState = new Map(
    current.sources.map((source) => [
      source.id,
      {
        currentBatchId: source.id,
        amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)),
        meta: source
      }
    ])
  );
  const confirmedAt = new Date();

  for (const entry of validatedItems) {
    const itemAmountYuan = new RegisteredBalanceDecimal(entry.item.amountCents.toString()).div(100);
    const nextBalanceYuan = prevBalanceYuan.minus(itemAmountYuan);
    const opId = randomUUID();
    const registration = await tx.fundAccountBalanceRegistration.create({
      data: {
        kind: "operational_payment",
        status: "confirmed",
        accountId: account.id,
        previousRegistrationId: prevRegistrationId,
        version: nextVersion,
        balanceYuan: nextBalanceYuan,
        coveredExecutionIds: current.coveredExecutionIds,
        asOfDate: current.asOfDate,
        evidenceReference: entry.item.executionId,
        reconciliationNote: "按原业务实际付款来源扣减",
        reason: "登记资金实际付款",
        idempotencyKey: `operational-payment:${opId}`,
        payloadFingerprint: entry.payloadFingerprint,
        createdByUserId: input.actorUserId,
        confirmedByUserId: input.actorUserId,
        confirmedAt
      }
    });

    const itemDebitByOrigin = new Map(
      entry.lines.map((line) => [
        line.sourceBatchId,
        new RegisteredBalanceDecimal(line.amountCents.toString()).div(100)
      ])
    );
    const allocationCreates = entry.lines.map((line) => {
      const parentState = currentSourceState.get(line.sourceBatchId);
      if (!parentState) {
        throw new ConflictException("所选项目资金来源余额不足或待核对");
      }
      return {
        sourceBatchId: parentState.currentBatchId,
        amountCents: line.amountCents
      };
    });

    const nextSourceBatchesData = current.sources.map((originSource) => {
      const state = currentSourceState.get(originSource.id)!;
      const debit = itemDebitByOrigin.get(originSource.id) ?? 0;
      const nextBatchId = randomUUID();
      const nextAmountYuan = state.amountYuan.minus(debit);
      return {
        originId: originSource.id,
        row: {
          id: nextBatchId,
          registrationId: registration.id,
          lineNo: originSource.lineNo,
          previousSourceBatchId: state.currentBatchId,
          sourceStatus: originSource.sourceStatus,
          sourceName: originSource.sourceName,
          projectStatus: originSource.projectStatus,
          projectId: originSource.projectId,
          amountYuan: nextAmountYuan
        },
        nextAmountYuan
      };
    });

    await tx.fundAccountSourceBatch.createMany({
      data: nextSourceBatchesData.map((batch) => batch.row)
    });

    for (const batch of nextSourceBatchesData) {
      const state = currentSourceState.get(batch.originId)!;
      state.currentBatchId = batch.row.id;
      state.amountYuan = batch.nextAmountYuan;
    }

    const row = await tx.registeredOperationalPayment.create({
      data: {
        id: opId,
        expenseExecutionId: entry.item.executionId,
        accountId: account.id,
        registrationId: registration.id,
        previousRegistrationId: prevRegistrationId,
        openingTreatment: "not_included",
        actualPayerCompanyId: isPublicCash ? null : company!.id,
        originalDebtorCompanyId: entry.item.originalDebtorCompanyId,
        actualPayerName: isPublicCash ? "公共现金" : company!.name,
        projectId: entry.item.projectId,
        actorUserId: input.actorUserId,
        amountCents: entry.item.amountCents,
        paidAt: input.paidAt,
        payloadFingerprint: entry.payloadFingerprint,
        allocations: { create: allocationCreates }
      }
    });

    if (entry.costLines && entry.item.projectId) {
      await linkExpensePublicCashCost(tx, row.id, entry.item.executionId, entry.item.projectId, entry.costLines);
    }

    results.set(entry.item.executionId, result(row));
    prevRegistrationId = registration.id;
    prevBalanceYuan = nextBalanceYuan;
    nextVersion += 1;
  }

  await tx.$executeRaw`SET CONSTRAINTS public."RegisteredOperationalPayment_conservation", public."FundAccountBalanceRegistration_operational_payment" IMMEDIATE`;
  if (isPublicCash) {
    await tx.$executeRaw`SET CONSTRAINTS public."FundAccountBalanceRegistration_transfer_capacity" IMMEDIATE`;
  }
  const sourceBatchIdMap = new Map<string, string>();
  for (const [originId, state] of currentSourceState) {
    sourceBatchIdMap.set(originId, state.currentBatchId);
  }
  const allocatedSourceBatchIds = [
    ...new Set(validatedItems.flatMap((entry) => entry.lines.map((line) => line.sourceBatchId)))
  ];
  input.onSettled?.({
    accountId: account.id,
    finalRegistrationId: prevRegistrationId,
    sourceBatchIdMap,
    allocatedSourceBatchIds
  });
  return results;
}
