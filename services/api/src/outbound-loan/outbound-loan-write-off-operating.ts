import { chinaDateOnly } from "@jiangkong/shared-domain";
import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { translateOperatingLedgerWriteConstraint } from "../operating-ledger/operating-ledger.service";
import { createOperatingImpactInvalidator } from "../project-close-profit/project-close-impact-invalidation";

type Tx = Prisma.TransactionClient;

export const OUTBOUND_LOAN_WRITE_OFF_OPERATING_SOURCE_TYPE = "outbound_loan_write_off";

export interface OutboundLoanWriteOffOperatingInput {
  id: string;
  code: string;
  outboundLoanId: string;
  originKind: string;
  outboundLoanDisbursementId: string | null;
  counterpartyKey: string;
  borrowerNameSnapshot: string;
  projectId: string | null;
  fundingChannel: string;
  sourceCompanyEntityId: string | null;
  amountYuan: Prisma.Decimal | string;
  reason: string;
}

export interface OutboundLoanWriteOffOperatingResult {
  operatingFactId: string | null;
  operatingImpactEntryId: string | null;
}

function jsonbWriteValue(value: unknown): Prisma.Sql {
  if (value === null || value === undefined) return Prisma.sql`NULL::jsonb`;
  return Prisma.sql`${JSON.stringify(value)}::jsonb`;
}

export function writeOffAmountYuanToCents(amountYuan: Prisma.Decimal | string): bigint {
  const dec = amountYuan instanceof Prisma.Decimal ? amountYuan : new Prisma.Decimal(amountYuan);
  return BigInt(dec.mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0));
}

/**
 * Appends `OperatingFact(factKind='outbound_loan_write_off')` +
 * `OperatingImpactEntry(impactKind='confirmed_cost', costCategoryCode='bad_debt_loss')`
 * inside the write-off final approval transaction when `projectId IS NOT NULL`.
 *
 * Strictly enforces three-layer attribution:
 * - Company-channel origin (`fundingChannel='company'` & `sourceCompanyEntityId` is an active
 *   participating company on the project): books to project consolidated cost AND that company's
 *   subledger (`operatingLevel='participating_company'`, `costBearingCompanySubjectKind='participating_company'`).
 * - Public cash or external channel (or non-participating company): books ONLY to project
 *   consolidated cost (`operatingLevel='project'`, `costBearingCompany*=null`, impact subject=null),
 *   never forcing a single company subledger to bear the loss.
 * - `projectId IS NULL`: never writes any `OperatingFact` / `OperatingImpactEntry`.
 */
export async function appendOutboundLoanWriteOffOperatingFactInTransaction(
  tx: Tx,
  writeOff: OutboundLoanWriteOffOperatingInput,
  actorUserId: string,
  approvedAt: Date
): Promise<OutboundLoanWriteOffOperatingResult> {
  if (!writeOff.projectId) {
    return { operatingFactId: null, operatingImpactEntryId: null };
  }

  const project = await tx.project.findUnique({
    where: { id: writeOff.projectId },
    select: {
      id: true,
      name: true,
      isActive: true,
      operatingLedgerEffectiveDate: true
    }
  });
  if (!project?.isActive || !project.operatingLedgerEffectiveDate) {
    return { operatingFactId: null, operatingImpactEntryId: null };
  }

  const secret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET?.trim();
  if (!secret) {
    throw new Error("OPERATING_LEDGER_DB_WRITE_SECRET 未配置，已拒绝坏账核销经营账写入");
  }

  const amountYuanStr =
    writeOff.amountYuan instanceof Prisma.Decimal
      ? writeOff.amountYuan.toFixed(4)
      : new Prisma.Decimal(writeOff.amountYuan).toFixed(4);
  const amountCents = writeOffAmountYuanToCents(amountYuanStr);
  if (amountCents <= 0n) {
    throw new ConflictException("挂项目坏账核销入账经营成本金额必须至少为 0.01 元");
  }

  const occurredDayStr = chinaDateOnly(approvedAt);
  const occurredDayUtc = new Date(`${occurredDayStr}T00:00:00.000Z`);
  const effectiveDateStr = project.operatingLedgerEffectiveDate.toISOString().slice(0, 10);
  const isBeforeOperatingLedgerEffectiveDate = occurredDayStr < effectiveDateStr;

  const assignment = await tx.projectAffiliateAssignment.findFirst({
    where: {
      projectId: writeOff.projectId,
      AND: [
        { effectiveFrom: { lte: occurredDayUtc } },
        { OR: [{ endedAt: null }, { endedAt: { gt: occurredDayUtc } }] }
      ]
    },
    select: {
      id: true,
      businessPartyVersionId: true,
      affiliateNameSnapshot: true,
      affiliateCreditCodeSnapshot: true
    },
    orderBy: { effectiveFrom: "desc" }
  });
  if (!assignment) {
    throw new ConflictException("该项目在核销生效日缺少有效施工企业档案，无法写入坏账核销经营成本");
  }

  let participant: {
    companyEntityId: string;
    companyEntityVersionId: string;
    companyNameSnapshot: string;
    companyCreditCodeSnapshot: string | null;
  } | null = null;

  if (writeOff.fundingChannel === "company" && writeOff.sourceCompanyEntityId) {
    participant = await tx.projectParticipatingCompany.findFirst({
      where: {
        projectId: writeOff.projectId,
        AND: [
          {
            OR: [
              { companyEntityId: writeOff.sourceCompanyEntityId },
              { companyEntityVersionId: writeOff.sourceCompanyEntityId }
            ]
          },
          { effectiveFrom: { lte: occurredDayUtc } },
          { OR: [{ endedAt: null }, { endedAt: { gt: occurredDayUtc } }] }
        ]
      },
      select: {
        companyEntityId: true,
        companyEntityVersionId: true,
        companyNameSnapshot: true,
        companyCreditCodeSnapshot: true
      },
      orderBy: { effectiveFrom: "desc" }
    });
  }

  const isCompanyAttributed = Boolean(
    writeOff.fundingChannel === "company" && writeOff.sourceCompanyEntityId && participant
  );
  const operatingLevel = isCompanyAttributed ? "participating_company" : "project";
  const costBearingCompanySubjectKind = isCompanyAttributed ? "participating_company" : null;
  const costBearingCompanySubjectId = isCompanyAttributed ? writeOff.sourceCompanyEntityId : null;

  const subjectSnapshot: Record<string, unknown> = isCompanyAttributed && participant
    ? {
        costBearingCompany: {
          kind: "participating_company",
          id: writeOff.sourceCompanyEntityId,
          companyEntityId: participant.companyEntityId,
          companyEntityVersionId: participant.companyEntityVersionId,
          name: participant.companyNameSnapshot,
          creditCode: participant.companyCreditCodeSnapshot ?? null
        }
      }
    : {};

  const sourceSnapshot: Record<string, unknown> = {
    contractRelationship: "non_contract",
    writeOffId: writeOff.id,
    writeOffCode: writeOff.code,
    outboundLoanId: writeOff.outboundLoanId,
    originKind: writeOff.originKind,
    outboundLoanDisbursementId: writeOff.outboundLoanDisbursementId,
    counterpartyKey: writeOff.counterpartyKey,
    borrowerNameSnapshot: writeOff.borrowerNameSnapshot,
    fundingChannel: writeOff.fundingChannel,
    sourceCompanyEntityId: writeOff.sourceCompanyEntityId,
    attributedToCompanySubledger: isCompanyAttributed,
    amountYuan: amountYuanStr,
    amountCents: amountCents.toString(),
    reason: writeOff.reason
  };

  const basisSnapshot: Record<string, unknown> = {
    authority: "outbound_loan_write_off_approval",
    writeOffId: writeOff.id,
    writeOffCode: writeOff.code,
    originKind: writeOff.originKind,
    fundingChannel: writeOff.fundingChannel
  };

  const factId = randomUUID();
  const impactId = randomUUID();
  const factIdempotencyKey = `${OUTBOUND_LOAN_WRITE_OFF_OPERATING_SOURCE_TYPE}:${writeOff.id}:v1`;
  const impactIdempotencyKey = `${OUTBOUND_LOAN_WRITE_OFF_OPERATING_SOURCE_TYPE}:${writeOff.id}:bad_debt_loss`;
  const description = `对外出借坏账核销转损失（${writeOff.code} · ${writeOff.borrowerNameSnapshot}）：${writeOff.reason}`;

  const factRows = await translateOperatingLedgerWriteConstraint(
    tx.$queryRaw<Array<{ id: string; projectId: string; sourceType: string; sourceBusinessId: string }>>(
      Prisma.sql`
        SELECT *
        FROM public."appendOperatingFactThroughService"(
          ROW(
            ${factId}::text,
            ${writeOff.projectId}::text,
            ${OUTBOUND_LOAN_WRITE_OFF_OPERATING_SOURCE_TYPE}::text,
            ${writeOff.id}::text,
            ${1}::integer,
            ${writeOff.code}::text,
            ${approvedAt}::timestamptz,
            ${approvedAt}::timestamptz,
            ${assignment.id}::text,
            ${assignment.businessPartyVersionId}::text,
            ${assignment.affiliateNameSnapshot}::text,
            ${assignment.affiliateCreditCodeSnapshot ?? null}::text,
            ${project.operatingLedgerEffectiveDate}::date,
            ${isBeforeOperatingLedgerEffectiveDate}::boolean,
            ${null}::text,
            ${"outbound_loan_write_off"}::text,
            ${operatingLevel}::text,
            ${"A"}::text,
            ${amountCents}::bigint,
            ${"CNY"}::text,
            ${"neutral"}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text,
            ${costBearingCompanySubjectKind}::text,
            ${costBearingCompanySubjectId}::text,
            ${jsonbWriteValue(subjectSnapshot)},
            ${jsonbWriteValue(sourceSnapshot)},
            ${jsonbWriteValue(basisSnapshot)},
            ${"original"}::text,
            ${null}::text,
            ${factIdempotencyKey}::text,
            ${actorUserId}::text,
            ${"confirmed"}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text
          )::public."OperatingLedgerFactWritePayload",
          ${actorUserId},
          ${secret}
        )
      `
    )
  );
  const writtenFact = factRows[0];
  if (!writtenFact) {
    throw new Error("坏账核销经营事实写入未返回记录");
  }

  const impactSnapshot: Record<string, unknown> = {
    sourceImpactKey: "bad_debt_loss",
    costCategoryCode: "bad_debt_loss",
    fundingChannel: writeOff.fundingChannel,
    attributedToCompanySubledger: isCompanyAttributed,
    amountYuan: amountYuanStr,
    ...(isCompanyAttributed && participant
      ? {
          subject: {
            kind: "participating_company",
            id: writeOff.sourceCompanyEntityId,
            companyEntityId: participant.companyEntityId,
            companyEntityVersionId: participant.companyEntityVersionId,
            name: participant.companyNameSnapshot,
            creditCode: participant.companyCreditCodeSnapshot ?? null
          }
        }
      : {})
  };

  const impactRows = await translateOperatingLedgerWriteConstraint(
    tx.$queryRaw<Array<{ id: string; createdAt?: Date }>>(
      Prisma.sql`
        SELECT *
        FROM public."appendOperatingImpactThroughService"(
          ROW(
            ${impactId}::text,
            ${writtenFact.id}::text,
            ${writeOff.projectId}::text,
            ${OUTBOUND_LOAN_WRITE_OFF_OPERATING_SOURCE_TYPE}::text,
            ${writeOff.id}::text,
            ${"bad_debt_loss"}::text,
            ${impactIdempotencyKey}::text,
            ${"confirmed_cost"}::text,
            ${amountCents}::bigint,
            ${"increase"}::text,
            ${isCompanyAttributed ? "cost_bearing_company" : null}::text,
            ${isCompanyAttributed ? "participating_company" : null}::text,
            ${isCompanyAttributed ? writeOff.sourceCompanyEntityId : null}::text,
            ${"bad_debt_loss"}::text,
            ${null}::text,
            ${description}::text,
            ${jsonbWriteValue(impactSnapshot)},
            ${null}::text,
            ${null}::text,
            ${null}::text,
            ${null}::text
          )::public."OperatingLedgerImpactWritePayload",
          ${actorUserId},
          ${secret}
        )
      `
    )
  );
  const writtenImpact = impactRows[0];
  if (!writtenImpact) {
    throw new Error("坏账核销经营影响分录写入未返回记录");
  }

  const invalidate = createOperatingImpactInvalidator(tx, writeOff.projectId);
  await invalidate({
    id: writtenImpact.id,
    projectId: writeOff.projectId,
    sourceType: OUTBOUND_LOAN_WRITE_OFF_OPERATING_SOURCE_TYPE,
    sourceBusinessId: writeOff.id,
    sourceImpactKey: "bad_debt_loss",
    impactKind: "confirmed_cost",
    amountCents,
    direction: "increase",
    ...(isCompanyAttributed && writeOff.sourceCompanyEntityId
      ? { subjectId: writeOff.sourceCompanyEntityId }
      : {}),
    observedAt: writtenImpact.createdAt ?? approvedAt,
    actorUserId
  });

  return {
    operatingFactId: writtenFact.id,
    operatingImpactEntryId: writtenImpact.id
  };
}
