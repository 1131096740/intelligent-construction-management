import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { canPerform, type RoleKey } from "@jiangkong/shared-domain";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";
import { PrismaService } from "../database/prisma.service";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import { lockSettlementLedger, syncAffiliatePaymentRequest } from "./project-affiliate-business.service";
import { SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE } from "./project-affiliate-subject";
import { validateRemittanceLineage } from "./project.service";
import { resolveUpwardRemittanceContract } from "./upward-remittance-lineage";
import { CONSTRUCTION_ENTERPRISE_FEE_SOURCE_TYPE } from "./project-construction-enterprise-fee-operating-source.adapter";
import { bumpProjectLedgerWatermarks } from "../operating-projection/projection-snapshot-cache";
import { lockActiveProjectForUpdate } from "../master-data/master-data-lifecycle";
import { assertPersistedProjectOwnCashNonNegative } from "./project-own-cash-coverage";
import type { FundReceiptOpeningTreatment } from "../fund-account/fund-receipt-opening-policy";
import {
  CROSS_CORRECTION_CONFIRMATION_REQUIRED_CODE,
  adjustAccountForSameCompanyCorrection,
  assertUpwardRemittanceActorCanConfirm,
  assertUpwardRemittanceActorCanCorrect,
  creditAccountForUpwardRemittance,
  debitAccountForUpwardRemittanceReversal,
  enforceUpwardRemittanceConstraintsImmediate,
  findLatestEffectiveRemittanceFact,
  inspectRemittanceBatchAdjustment,
  lockCompanyFundAccountsInOrder,
  normalizeUpwardRemittanceOpeningTreatment,
  resolveUpwardRemittanceOpeningTreatment,
  resolveUpwardRemittanceOriginLinkage,
  type UpwardRemittanceBaseFact
} from "./project-upward-remittance-fund";

export const CONSTRUCTION_PAYMENT_CORRECTION_SOURCES = [
  "downstream_payment",
  "affiliate_remittance_to_company",
  "owner_payment_to_company",
  "affiliate_deduction"
] as const;
export type ConstructionPaymentCorrectionSource =
  (typeof CONSTRUCTION_PAYMENT_CORRECTION_SOURCES)[number];

export interface RequestConstructionPaymentCorrectionInput {
  sourceType: ConstructionPaymentCorrectionSource;
  originalFactId: string;
  correctionReason: string;
  idempotencyKey: string;
  amountCents?: string;
  occurredAt?: string;
  counterpartyName?: string;
  feeName?: string;
  contractLedgerId?: string;
  settlementLedgerId?: string;
  paymentRequestId?: string;
  companyEntityId?: string;
  affiliateCompanyContractId?: string;
  affiliateSettlementFactId?: string | null;
  invoiceRecordId?: string | null;
  evidenceFileId?: string;
  evidenceReference?: string;
  fundOpeningTreatment?: FundReceiptOpeningTreatment;
  description?: string;
}

export interface ConfirmConstructionPaymentCorrectionInput {
  confirmationPassword: string;
  confirmationActionId: string;
  selfReviewReason?: string;
  skipFundBalanceOnCrossCorrection?: boolean;
  fundBalanceSkippedReason?: string;
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function requiredText(value: string | undefined, message: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new BadRequestException(message);
  return trimmed;
}

function optionalText(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function positiveMoney(value: string | undefined, fallback: bigint): bigint {
  if (value === undefined) return fallback;
  if (!/^[1-9][0-9]*$/u.test(value.trim())) {
    throw new BadRequestException("更正后的金额必须大于 0，请填写有效金额（元）");
  }
  return BigInt(value.trim());
}

function parseCorrectionDate(value: string | undefined, fallback: Date, message: string): Date {
  if (value === undefined) return fallback;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new BadRequestException(message);
  return parsed;
}

async function loadActorRoleKeys(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  projectId: string
): Promise<RoleKey[]> {
  const [globalPositions, projectPositions, projectMembers] = await Promise.all([
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId } }),
    tx.projectMember.findMany({ where: { userId: actorUserId, projectId } })
  ]);
  const positionIds = [
    ...new Set(
      [...globalPositions, ...projectPositions].map((position) => position.positionId)
    )
  ];
  const positions = positionIds.length
    ? await tx.position.findMany({ where: { id: { in: positionIds } } })
    : [];
  return [
    ...new Set([
      ...positions.map((position) => position.key as RoleKey),
      ...projectMembers.map((member) => member.positionKey as RoleKey)
    ])
  ];
}

/**
 * OPS-09「同一更正」，方案 A：反转 + 重登，零迁移。
 *
 * - 不新增更正实体，不新增文件列；
 * - 原事实保持 confirmed 不变，反向事实精确等额冲回；
 * - 重登事实以 entryKind=correction、adjustsFactId=原事实弱关联正确值；
 * - 综合部或财务提出（pending_confirm），财务主管确认；本人自审需原因 + 本人密码；
 * - 确认后两端（施工企业已付与项目资金投影）由同一事务重放，不改写原记录。
 */
@Injectable()
export class ProjectConstructionPaymentCorrectionService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit: AuditService = new AuditService(),
    @Optional() private readonly auth?: AuthService,
    @Optional()
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService()
  ) {}

  async getCorrectionCapability(projectId: string, actorUserId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, isActive: true },
      select: { id: true }
    });
    if (!project) throw new NotFoundException("项目不存在或已停用，请刷新后重试");
    const roleKeys = await loadActorRoleKeys(
      this.prisma as unknown as Prisma.TransactionClient,
      actorUserId,
      projectId
    );
    const availableActions: string[] = [];
    if (canPerform("project.construction_payment_correction.request", roleKeys)) {
      availableActions.push("request_construction_payment_correction");
    }
    if (canPerform("project.construction_payment_correction.confirm", roleKeys)) {
      availableActions.push("confirm_construction_payment_correction");
    }
    return { projectId, availableActions };
  }

  async requestCorrection(
    projectId: string,
    actorUserId: string,
    input: RequestConstructionPaymentCorrectionInput
  ) {
    const sourceType = input.sourceType;
    if (!CONSTRUCTION_PAYMENT_CORRECTION_SOURCES.includes(sourceType)) {
      throw new BadRequestException("施工企业付款更正来源类型不正确");
    }
    const originalFactId = requiredText(input.originalFactId, "请选择需要更正的施工企业付款事实");
    const correctionReason = requiredText(input.correctionReason, "请填写更正原因");
    const idempotencyKey = requiredText(input.idempotencyKey, "请提供施工企业付款更正幂等键");

    return this.prisma.$transaction(async (tx) => {
      const [lockedProject] = await tx.$queryRaw<
        Array<{
          id: string;
          contractingMode?: string | null;
          generalContractorCompanyEntityId?: string | null;
        }>
      >(
        Prisma.sql`SELECT "id", "contractingMode", "generalContractorCompanyEntityId" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`
      );
      const isSelfOperated = lockedProject?.contractingMode === "self_operated";
      const isOwnerDirect = sourceType === "owner_payment_to_company";
      const isFundLinkedReceipt =
        sourceType === "affiliate_remittance_to_company" || isOwnerDirect;
      if (isSelfOperated && !isOwnerDirect) {
        throw new BadRequestException(SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE);
      }
      if (!isSelfOperated && isOwnerDirect) {
        throw new BadRequestException("非自营总包项目不支持业主直付我方收款更正");
      }
      const roleKeys = await loadActorRoleKeys(tx, actorUserId, projectId);
      if (isFundLinkedReceipt) {
        assertUpwardRemittanceActorCanCorrect(roleKeys, sourceType);
      } else if (
        !roleKeys.some(
          (role) =>
            role === "comprehensive_director" ||
            role === "finance_accountant" ||
            role === "finance_director"
        )
      ) {
        throw new ForbiddenException("只有综合部主管、会计或财务主管可以提出施工企业付款/扣费更正");
      }
      const reversalKey = `${idempotencyKey}:reversal`;
      const existingReversal = await tx.$queryRaw<Array<{ id: string; adjustsFactId: string | null }>>(Prisma.sql`
        SELECT "id", "adjustsFactId" FROM "ProjectAffiliatePaymentFact"
        WHERE "idempotencyKey" = ${reversalKey}
        UNION ALL
        SELECT "id", "adjustsFactId" FROM "ProjectUpstreamFundFact"
        WHERE "idempotencyKey" = ${reversalKey}
      `);
      if (existingReversal.length > 0) {
        const pair = await this.readPendingPair(
          tx,
          sourceType,
          existingReversal[0]?.adjustsFactId ?? originalFactId,
          projectId
        );
        if (!pair) {
          throw new ConflictException("施工企业付款更正幂等键已用于不同动作");
        }
        return this.toCorrectionReadModel(pair);
      }

      if (sourceType === "downstream_payment") {
        const original = await tx.projectAffiliatePaymentFact.findFirst({
          where: { id: originalFactId, projectId }
        });
        if (!original) throw new NotFoundException("待更正的施工企业付款事实不存在");
        if (original.entryKind !== "original" || original.status !== "confirmed") {
          throw new BadRequestException("只能对已确认的原始施工企业付款事实发起更正");
        }
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "ProjectAffiliatePaymentFact"
          WHERE "id" = ${originalFactId} AND "projectId" = ${projectId} FOR UPDATE
        `);
        await this.assertNoOpenCorrection(tx, originalFactId);
        const corrected = await this.resolveDownstreamCorrection(
          tx,
          projectId,
          actorUserId,
          original,
          input
        );
        const reversal = await tx.projectAffiliatePaymentFact.create({
          data: {
            ...this.paymentFactCore(original),
            projectId,
            id: randomUUID(),
            entryKind: "reversal",
            adjustsFactId: original.id,
            effectDirection: "decrease",
            externalPaymentReference: null,
            idempotencyKey: reversalKey,
            requestFingerprint: fingerprint({
              correctionKind: "reversal",
              originalFactId,
              idempotencyKey
            }),
            recordedByUserId: actorUserId,
            recordedByRoleKey: this.roleKeyFor(roleKeys),
            status: "pending_confirm"
          }
        });
        const replacement = await tx.projectAffiliatePaymentFact.create({
          data: {
            ...corrected,
            projectId,
            id: randomUUID(),
            ledgerId: original.ledgerId,
            entryKind: "correction",
            adjustsFactId: original.id,
            effectDirection: "increase",
            externalPaymentReference: null,
            idempotencyKey: `${idempotencyKey}:correction`,
            requestFingerprint: fingerprint({
              correctionKind: "correction",
              originalFactId,
              idempotencyKey,
              request: input
            }),
            recordedByUserId: actorUserId,
            recordedByRoleKey: this.roleKeyFor(roleKeys),
            status: "pending_confirm"
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project.construction_payment_correction.request",
          businessType: "project_affiliate_payment_fact",
          businessId: original.id,
          metadata: {
            projectId,
            sourceType,
            originalFactId,
            reversalFactId: reversal.id,
            replacementFactId: replacement.id,
            correctionReason,
            idempotencyKey
          }
        });
        return this.toCorrectionReadModel({
          sourceType,
          originalFactId,
          reversalFactId: reversal.id,
          replacementFactId: replacement.id
        });
      }

      if (sourceType === "affiliate_deduction") {
        const deduction = await tx.projectUpstreamFundFact.findFirst({
          where: { id: originalFactId, projectId }
        });
        if (!deduction) throw new NotFoundException("待更正的施工企业扣费事实不存在");
        if (
          deduction.factType !== "affiliate_deduction" ||
          deduction.entryKind !== "original" ||
          deduction.status !== "confirmed"
        ) {
          throw new BadRequestException("只能对已确认的施工企业扣费原始事实发起更正");
        }
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "ProjectUpstreamFundFact"
          WHERE "id" = ${originalFactId} AND "projectId" = ${projectId} FOR UPDATE
        `);
        await this.assertNoOpenCorrection(tx, originalFactId);
        const corrected = await this.resolveDeductionCorrection(
          tx,
          actorUserId,
          deduction,
          input
        );
        const reversal = await tx.projectUpstreamFundFact.create({
          data: {
            ...this.remittanceFactCore(deduction),
            projectId,
            id: randomUUID(),
            entryKind: "reversal",
            adjustsFactId: deduction.id,
            effectDirection: "decrease",
            idempotencyKey: reversalKey,
            requestFingerprint: fingerprint({
              correctionKind: "reversal",
              originalFactId,
              idempotencyKey
            }),
            recordedByUserId: actorUserId,
            recordedByRoleKey: this.roleKeyFor(roleKeys),
            status: "pending_confirm"
          }
        });
        const replacement = await tx.projectUpstreamFundFact.create({
          data: {
            ...corrected,
            projectId,
            id: randomUUID(),
            entryKind: "correction",
            adjustsFactId: deduction.id,
            effectDirection: "increase",
            idempotencyKey: `${idempotencyKey}:correction`,
            requestFingerprint: fingerprint({
              correctionKind: "correction",
              originalFactId,
              idempotencyKey,
              request: input
            }),
            recordedByUserId: actorUserId,
            recordedByRoleKey: this.roleKeyFor(roleKeys),
            status: "pending_confirm"
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project.construction_payment_correction.request",
          businessType: "project_upstream_fund_fact",
          businessId: deduction.id,
          metadata: {
            projectId,
            sourceType,
            originalFactId,
            reversalFactId: reversal.id,
            replacementFactId: replacement.id,
            correctionReason,
            idempotencyKey
          }
        });
        return this.toCorrectionReadModel({
          sourceType,
          originalFactId,
          reversalFactId: reversal.id,
          replacementFactId: replacement.id
        });
      }

      const effectiveOriginal = await findLatestEffectiveRemittanceFact<
        Prisma.ProjectUpstreamFundFactGetPayload<Record<string, never>> &
          UpwardRemittanceBaseFact
      >(tx, projectId, originalFactId);
      const receiptFactLabel = isOwnerDirect ? "业主直付我方收款" : "施工企业拨款";
      const receiptTransferLabel = isOwnerDirect ? "业主直付我方收款" : "施工企业向我方转款";
      if (!effectiveOriginal) throw new NotFoundException(`待更正的${receiptFactLabel}事实不存在`);
      if (
        effectiveOriginal.factType !== sourceType ||
        !["original", "correction"].includes(effectiveOriginal.entryKind) ||
        effectiveOriginal.status !== "confirmed"
      ) {
        throw new BadRequestException(`只能对已确认的${receiptFactLabel}事实发起更正`);
      }
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "ProjectUpstreamFundFact"
        WHERE "id" = ${effectiveOriginal.id} AND "projectId" = ${projectId} FOR UPDATE
      `);
      await this.assertNoOpenCorrection(tx, effectiveOriginal.id);
      const corrected = isOwnerDirect
        ? await this.resolveOwnerDirectPaymentCorrection(
            tx,
            projectId,
            actorUserId,
            effectiveOriginal,
            input,
            lockedProject?.generalContractorCompanyEntityId ?? null
          )
        : await this.resolveRemittanceCorrection(
            tx,
            projectId,
            actorUserId,
            effectiveOriginal,
            input
          );
      const lockedAccounts = await lockCompanyFundAccountsInOrder(
        tx,
        [effectiveOriginal.companyEntityId, corrected.companyEntityId].filter(
          (id): id is string => Boolean(id)
        )
      );
      const targetState = lockedAccounts.get(corrected.companyEntityId!)!;
      const requestedOpeningTreatment = normalizeUpwardRemittanceOpeningTreatment(
        input.fundOpeningTreatment
      );
      const sameCompany =
        effectiveOriginal.companyEntityId === corrected.companyEntityId;
      const fallbackSameDate =
        sameCompany &&
        (effectiveOriginal.fundOpeningTreatment === "post_opening_add" ||
          effectiveOriginal.fundOpeningTreatment === "included_in_opening")
          ? (effectiveOriginal.fundOpeningTreatment as FundReceiptOpeningTreatment)
          : undefined;
      const targetOpeningTreatment = resolveUpwardRemittanceOpeningTreatment({
        occurredAt: corrected.occurredAt,
        asOfDate: targetState.currentReg.asOfDate,
        currentBalanceKnown: targetState.currentReg.balanceYuan !== null,
        pendingReview: targetState.pendingReview,
        requestedTreatment: requestedOpeningTreatment,
        requireExplicitSameDateChoice: false,
        fallbackSameDateTreatment: fallbackSameDate,
        factType: sourceType
      });
      if (
        targetOpeningTreatment === "post_opening_add" &&
        !corrected.evidenceReference
      ) {
        throw new BadRequestException(`${receiptTransferLabel}核对后实收必须填写核对文字依据`);
      }

      const originLinkage = await resolveUpwardRemittanceOriginLinkage(
        tx,
        effectiveOriginal
      );

      let crossedCorrection = false;
      let crossCorrectionWarning: string | null = null;
      if (originLinkage.hasLinkedFundHistory) {
        const origState = lockedAccounts.get(effectiveOriginal.companyEntityId!)!;
        const requiredDebitCents =
          sameCompany && targetOpeningTreatment === "post_opening_add"
            ? corrected.amountCents < effectiveOriginal.amountCents
              ? effectiveOriginal.amountCents - corrected.amountCents
              : 0n
            : effectiveOriginal.amountCents;
        const inspection = await inspectRemittanceBatchAdjustment({
          tx,
          accountState: origState,
          baseFact: effectiveOriginal,
          requiredDebitCents,
          originLinkage
        });
        if (inspection.crossedCorrection) {
          crossedCorrection = true;
          crossCorrectionWarning = inspection.blockedReason;
        } else if (inspection.blockedReason) {
          throw new ConflictException(inspection.blockedReason);
        }
      }

      const reversal = await tx.projectUpstreamFundFact.create({
        data: {
          ...this.remittanceFactCore(effectiveOriginal),
          id: randomUUID(),
          entryKind: "reversal",
          adjustsFactId: effectiveOriginal.id,
          effectDirection: "decrease",
          evidenceReference: effectiveOriginal.evidenceReference,
          idempotencyKey: reversalKey,
          requestFingerprint: fingerprint({
            correctionKind: "reversal",
            originalFactId: effectiveOriginal.id,
            idempotencyKey
          }),
          recordedByUserId: actorUserId,
          recordedByRoleKey: this.roleKeyFor(roleKeys),
          status: "pending_confirm"
        }
      });
      const replacement = await tx.projectUpstreamFundFact.create({
        data: {
          ...corrected,
          id: randomUUID(),
          entryKind: "correction",
          adjustsFactId: effectiveOriginal.id,
          effectDirection: "increase",
          fundOpeningTreatment: targetOpeningTreatment,
          fundAccountId: targetState.accountId,
          fundAnchorAsOfDate: targetState.currentReg.asOfDate,
          idempotencyKey: `${idempotencyKey}:correction`,
          requestFingerprint: fingerprint({
            correctionKind: "correction",
            originalFactId: effectiveOriginal.id,
            idempotencyKey,
            targetOpeningTreatment,
            request: input
          }),
          recordedByUserId: actorUserId,
          recordedByRoleKey: this.roleKeyFor(roleKeys),
          status: "pending_confirm"
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.construction_payment_correction.request",
        businessType: "project_upstream_fund_fact",
        businessId: effectiveOriginal.id,
        metadata: {
          projectId,
          sourceType,
          originalFactId: effectiveOriginal.id,
          requestedFactId: originalFactId,
          reversalFactId: reversal.id,
          replacementFactId: replacement.id,
          targetOpeningTreatment,
          crossedCorrection,
          correctionReason,
          idempotencyKey
        }
      });
      return {
        ...this.toCorrectionReadModel({
          sourceType,
          originalFactId: effectiveOriginal.id,
          reversalFactId: reversal.id,
          replacementFactId: replacement.id
        }),
        crossedCorrection,
        crossCorrectionWarning,
        targetOpeningTreatment
      };
    });
  }

  async confirmCorrection(
    projectId: string,
    sourceType: ConstructionPaymentCorrectionSource,
    originalFactId: string,
    actorUserId: string,
    input: ConfirmConstructionPaymentCorrectionInput
  ) {
    const confirmationPassword = requiredText(
      input.confirmationPassword,
      "请输入当前登录密码"
    );
    const confirmationActionId = requiredText(
      input.confirmationActionId,
      "请提供施工企业付款更正确认幂等键"
    );
    if (!this.auth) {
      throw new Error("施工企业付款更正需要密码确认服务");
    }
    if (
      typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function" &&
      typeof (this.prisma as unknown as { projectAffiliatePaymentFact?: { findFirst?: unknown } })?.projectAffiliatePaymentFact?.findFirst === "function" &&
      typeof (this.prisma as unknown as { projectUpstreamFundFact?: { findFirst?: unknown } })?.projectUpstreamFundFact?.findFirst === "function"
    ) {
      const preClient = this.prisma as unknown as Prisma.TransactionClient;
      const roleKeys = await loadActorRoleKeys(preClient, actorUserId, projectId);
      if (
        sourceType === "affiliate_remittance_to_company" ||
        sourceType === "owner_payment_to_company"
      ) {
        assertUpwardRemittanceActorCanConfirm(roleKeys, sourceType);
      } else if (!canPerform("project.construction_payment_correction.confirm", roleKeys)) {
        throw new ForbiddenException("施工企业付款更正必须由财务主管确认");
      }
      const pair = await this.readPendingPair(preClient, sourceType, originalFactId, projectId);
      if (!pair) {
        throw new BadRequestException("没有待确认的施工企业付款更正，请刷新后核对");
      }
      const proposerUserId =
        sourceType === "downstream_payment"
          ? (await this.prisma.projectAffiliatePaymentFact.findUnique?.({
              where: { id: pair.reversalFactId },
              select: { recordedByUserId: true }
            }))?.recordedByUserId
          : (await this.prisma.projectUpstreamFundFact.findUnique?.({
              where: { id: pair.reversalFactId },
              select: { recordedByUserId: true }
            }))?.recordedByUserId;
      if (proposerUserId === actorUserId && !optionalText(input.selfReviewReason)) {
        throw new BadRequestException("本人提出的施工企业付款更正自审必须填写原因");
      }
    }
    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

    return this.prisma.$transaction(async (tx) => {
      const [lockedProject] = await tx.$queryRaw<
        Array<{ id: string; contractingMode?: string | null }>
      >(
        Prisma.sql`SELECT "id", "contractingMode" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`
      );
      const isSelfOperated = lockedProject?.contractingMode === "self_operated";
      const isOwnerDirect = sourceType === "owner_payment_to_company";
      const isFundLinkedReceipt =
        sourceType === "affiliate_remittance_to_company" || isOwnerDirect;
      if (isSelfOperated && !isOwnerDirect) {
        throw new BadRequestException(SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE);
      }
      if (!isSelfOperated && isOwnerDirect) {
        throw new BadRequestException("非自营总包项目不支持业主直付我方收款更正");
      }
      const roleKeys = await loadActorRoleKeys(tx, actorUserId, projectId);
      if (isFundLinkedReceipt) {
        assertUpwardRemittanceActorCanConfirm(roleKeys, sourceType);
      } else if (!canPerform("project.construction_payment_correction.confirm", roleKeys)) {
        throw new ForbiddenException("施工企业付款更正必须由财务主管确认");
      }
      const pair = await this.readPendingPair(tx, sourceType, originalFactId, projectId);
      if (!pair) {
        throw new BadRequestException("没有待确认的施工企业付款更正，请刷新后核对");
      }
      const proposerUserId =
        sourceType === "downstream_payment"
          ? (await tx.projectAffiliatePaymentFact.findUnique({
              where: { id: pair.reversalFactId },
              select: { recordedByUserId: true }
            }))?.recordedByUserId
          : (await tx.projectUpstreamFundFact.findUnique({
              where: { id: pair.reversalFactId },
              select: { recordedByUserId: true }
            }))?.recordedByUserId;
      const selfReview = proposerUserId === actorUserId;
      const selfReviewReason = optionalText(input.selfReviewReason);
      if (selfReview && !selfReviewReason) {
        throw new BadRequestException("本人提出的施工企业付款更正自审必须填写原因");
      }
      await assertPasswordInTx(tx);
      const signature = await snapshotApprovalSignature(tx, actorUserId, {
        required: true
      });
      const now = new Date();
      let remittanceFundAudit: Record<string, unknown> = {};
      if (sourceType === "downstream_payment") {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "ProjectAffiliatePaymentFact"
          WHERE "id" = ${pair.originalFactId} AND "projectId" = ${projectId} FOR UPDATE
        `);
        const priorConfirmedReversal = await tx.projectAffiliatePaymentFact.findFirst({
          where: {
            projectId,
            entryKind: "reversal",
            adjustsFactId: pair.originalFactId,
            status: "confirmed",
            id: { not: pair.reversalFactId }
          },
          select: { id: true }
        });
        if (priorConfirmedReversal) {
          throw new ConflictException("该笔施工企业付款原记录已冲正，不能重复确认更正");
        }
        for (const [factId, suffix] of [
          [pair.reversalFactId, "reversal"],
          [pair.replacementFactId, "correction"]
        ] as const) {
          const updated = await tx.projectAffiliatePaymentFact.updateMany({
            where: {
              id: factId,
              projectId,
              status: "pending_confirm",
              confirmationActionId: null
            },
            data: {
              status: "confirmed",
              confirmedByUserId: actorUserId,
              confirmedAt: now,
              confirmationActionId: `${confirmationActionId}:${suffix}`,
              confirmationSignatureVersionId: signature.versionId,
              confirmationSignatureFileId: signature.fileId,
              confirmationSignatureSha256: signature.sha256
            }
          });
          if (updated.count !== 1) {
            throw new ConflictException("施工企业付款更正已被其他操作确认，请刷新后核对");
          }
        }
        const confirmedFacts = await tx.projectAffiliatePaymentFact.findMany({
          where: { id: { in: [pair.reversalFactId, pair.replacementFactId] } }
        });
        for (const fact of confirmedFacts) {
          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId,
              sourceType: "project_affiliate_payment_fact",
              sourceBusinessId: fact.id
            },
            actorUserId
          );
        }
        const requestIds = new Set(
          confirmedFacts
            .map((fact) => fact.paymentRequestId)
            .filter((id): id is string => Boolean(id))
        );
        for (const requestId of requestIds) {
          await syncAffiliatePaymentRequest(tx, projectId, requestId);
        }
      } else if (
        sourceType === "affiliate_remittance_to_company" ||
        sourceType === "owner_payment_to_company"
      ) {
        const receiptTransferLabel =
          sourceType === "owner_payment_to_company" ? "业主直付我方收款" : "施工企业向我方转款";
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "ProjectUpstreamFundFact"
          WHERE "id" = ${pair.originalFactId} AND "projectId" = ${projectId} FOR UPDATE
        `);
        const priorConfirmedReversal = await tx.projectUpstreamFundFact.findFirst({
          where: {
            projectId,
            entryKind: "reversal",
            adjustsFactId: pair.originalFactId,
            status: "confirmed",
            id: { not: pair.reversalFactId }
          },
          select: { id: true }
        });
        if (priorConfirmedReversal) {
          throw new ConflictException(`该笔${receiptTransferLabel}原记录已冲正，不能重复确认更正`);
        }
        const [effectiveBase, reversalFact, replacementFact] = await Promise.all([
          tx.projectUpstreamFundFact.findFirst({
            where: { id: pair.originalFactId, projectId }
          }),
          tx.projectUpstreamFundFact.findFirst({
            where: { id: pair.reversalFactId, projectId, status: "pending_confirm" }
          }),
          tx.projectUpstreamFundFact.findFirst({
            where: { id: pair.replacementFactId, projectId, status: "pending_confirm" }
          })
        ]);
        if (!effectiveBase || effectiveBase.status !== "confirmed" || !reversalFact || !replacementFact) {
          throw new ConflictException(`${receiptTransferLabel}更正状态已变化，请刷新后核对`);
        }
        const decreasesProjectCash = replacementFact.amountCents < effectiveBase.amountCents;
        if (decreasesProjectCash) {
          await lockActiveProjectForUpdate(tx, projectId);
        }
        const lockedAccounts = await lockCompanyFundAccountsInOrder(
          tx,
          [effectiveBase.companyEntityId, replacementFact.companyEntityId].filter(
            (id): id is string => Boolean(id)
          )
        );
        const targetState = lockedAccounts.get(replacementFact.companyEntityId!)!;
        const sameCompany =
          effectiveBase.companyEntityId === replacementFact.companyEntityId;
        const fallbackSameDate =
          sameCompany &&
          (effectiveBase.fundOpeningTreatment === "post_opening_add" ||
            effectiveBase.fundOpeningTreatment === "included_in_opening")
            ? (effectiveBase.fundOpeningTreatment as FundReceiptOpeningTreatment)
            : undefined;
        const targetOpeningTreatment = resolveUpwardRemittanceOpeningTreatment({
          occurredAt: replacementFact.occurredAt,
          asOfDate: targetState.currentReg.asOfDate,
          currentBalanceKnown: targetState.currentReg.balanceYuan !== null,
          pendingReview: targetState.pendingReview,
          requestedTreatment:
            (replacementFact.fundOpeningTreatment as FundReceiptOpeningTreatment | null) ??
            undefined,
          requireExplicitSameDateChoice: false,
          fallbackSameDateTreatment: fallbackSameDate,
          factType: sourceType
        });
        const originLinkage = await resolveUpwardRemittanceOriginLinkage(
          tx,
          effectiveBase
        );

        let reversalData: Prisma.ProjectUpstreamFundFactUncheckedUpdateManyInput = {
          fundOpeningTreatment:
            effectiveBase.fundOpeningTreatment ?? "included_in_opening",
          fundAccountId: effectiveBase.fundAccountId ?? null,
          fundAnchorAsOfDate: effectiveBase.fundAnchorAsOfDate ?? null,
          fundRegistrationId: null,
          fundSourceBatchId: null,
          fundBalanceSkippedReason: null
        };
        let replacementData: Prisma.ProjectUpstreamFundFactUncheckedUpdateManyInput = {
          fundOpeningTreatment: targetOpeningTreatment,
          fundAccountId: targetState.accountId,
          fundAnchorAsOfDate: targetState.currentReg.asOfDate,
          fundRegistrationId: null,
          fundSourceBatchId: null,
          fundBalanceSkippedReason: null
        };
        let crossedCorrectionSkipped = false;
        let skipReason: string | null = null;
        let reversalFundRegistrationId: string | null = null;
        let replacementFundRegistrationId: string | null = null;

        const requireCrossSkip = (blockedReason: string) => {
          if (input.skipFundBalanceOnCrossCorrection !== true) {
            throw new ConflictException({
              code: CROSS_CORRECTION_CONFIRMATION_REQUIRED_CODE,
              message: `${blockedReason}；如财务主管已核实当前余额无需调整，请勾选「已核实当前余额无需回退，仅更正业务台账」并填写原因`
            });
          }
          skipReason = requiredText(
            input.fundBalanceSkippedReason,
            "跨余额核对更正纯业务调整必须填写原因"
          );
          crossedCorrectionSkipped = true;
        };

        if (originLinkage.hasLinkedFundHistory) {
          const origState = lockedAccounts.get(effectiveBase.companyEntityId!)!;
          if (sameCompany && targetOpeningTreatment === "post_opening_add") {
            // Scenario 2: same-company post_opening_add net-diff adjustment
            const deltaCents = replacementFact.amountCents - effectiveBase.amountCents;
            const inspection = await inspectRemittanceBatchAdjustment({
              tx,
              accountState: origState,
              baseFact: effectiveBase,
              requiredDebitCents: deltaCents < 0n ? -deltaCents : 0n,
              originLinkage
            });
            if (inspection.crossedCorrection) {
              requireCrossSkip(inspection.blockedReason);
              reversalData = {
                fundOpeningTreatment: "post_opening_add",
                fundAccountId: origState.accountId,
                fundAnchorAsOfDate: origState.currentReg.asOfDate,
                fundRegistrationId: null,
                fundSourceBatchId: null,
                fundBalanceSkippedReason: skipReason
              };
              replacementData = {
                fundOpeningTreatment: "post_opening_add",
                fundAccountId: origState.accountId,
                fundAnchorAsOfDate: origState.currentReg.asOfDate,
                fundRegistrationId: null,
                fundSourceBatchId: null,
                fundBalanceSkippedReason: skipReason
              };
            } else if (inspection.blockedReason || !inspection.descendantBatchId) {
              throw new ConflictException(
                inspection.blockedReason ?? "原收款来源批次不可调整，请核对后重试"
              );
            } else {
              const adjusted = await adjustAccountForSameCompanyCorrection({
                tx,
                accountState: origState,
                baseFact: effectiveBase,
                descendantBatchId: inspection.descendantBatchId,
                newAmountCents: replacementFact.amountCents,
                evidenceReference:
                  replacementFact.evidenceReference ??
                  effectiveBase.evidenceReference ??
                  `${receiptTransferLabel}同公司更正`,
                reason:
                  replacementFact.description ??
                  `${receiptTransferLabel}更正（原单 ${effectiveBase.id}）`,
                actorUserId,
                idempotencyKey: `${confirmationActionId}:upward_correction`,
                now
              });
              replacementFundRegistrationId = adjusted.fundRegistrationId;
              reversalData = {
                fundOpeningTreatment: "post_opening_add",
                fundAccountId: origState.accountId,
                fundAnchorAsOfDate: origState.currentReg.asOfDate,
                fundRegistrationId: null,
                fundSourceBatchId: null,
                fundBalanceSkippedReason: null
              };
              replacementData = {
                fundOpeningTreatment: "post_opening_add",
                fundAccountId: adjusted.fundAccountId,
                fundAnchorAsOfDate: adjusted.fundAnchorAsOfDate,
                fundRegistrationId: adjusted.fundRegistrationId,
                fundSourceBatchId: adjusted.fundSourceBatchId,
                fundBalanceSkippedReason: null
              };
            }
          } else {
            // Scenario 3 (to included_in_opening) or Scenario 4 (company A -> company B)
            const inspection = await inspectRemittanceBatchAdjustment({
              tx,
              accountState: origState,
              baseFact: effectiveBase,
              requiredDebitCents: effectiveBase.amountCents,
              originLinkage
            });
            if (inspection.crossedCorrection) {
              requireCrossSkip(inspection.blockedReason);
              reversalData = {
                fundOpeningTreatment: "post_opening_add",
                fundAccountId: origState.accountId,
                fundAnchorAsOfDate: origState.currentReg.asOfDate,
                fundRegistrationId: null,
                fundSourceBatchId: null,
                fundBalanceSkippedReason: skipReason
              };
            } else if (inspection.blockedReason || !inspection.descendantBatchId) {
              throw new ConflictException(
                inspection.blockedReason ?? "原收款来源批次不可整笔回退，请核对后重试"
              );
            } else {
              const debited = await debitAccountForUpwardRemittanceReversal({
                tx,
                accountState: origState,
                baseFact: effectiveBase,
                descendantBatchId: inspection.descendantBatchId,
                evidenceReference:
                  effectiveBase.evidenceReference ??
                  replacementFact.evidenceReference ??
                  `${receiptTransferLabel}更正回退`,
                reason: sameCompany
                  ? `${receiptTransferLabel}日期回调至核对日及之前（原单 ${effectiveBase.id}）`
                  : `${receiptTransferLabel}变更收款公司回退原账户（原单 ${effectiveBase.id}）`,
                actorUserId,
                idempotencyKey: `${confirmationActionId}:upward_reversal`,
                now
              });
              reversalFundRegistrationId = debited.fundRegistrationId;
              reversalData = {
                fundOpeningTreatment: "post_opening_add",
                fundAccountId: debited.fundAccountId,
                fundAnchorAsOfDate: debited.fundAnchorAsOfDate,
                fundRegistrationId: debited.fundRegistrationId,
                fundSourceBatchId: null,
                fundBalanceSkippedReason: null
              };
            }

            if (!sameCompany && targetOpeningTreatment === "post_opening_add") {
              // Company B: re-lock targetState fresh view if same accountId? Already A != B so distinct accounts!
              const refText =
                replacementFact.evidenceReference ??
                effectiveBase.evidenceReference ??
                `${receiptTransferLabel}变更收款公司重登`;
              const credited = await creditAccountForUpwardRemittance({
                tx,
                accountState: targetState,
                projectId,
                affiliateName: effectiveBase.affiliateNameSnapshot,
                sourceCounterpartyName:
                  sourceType === "owner_payment_to_company"
                    ? replacementFact.counterpartyName
                    : effectiveBase.affiliateNameSnapshot,
                factType: sourceType,
                amountCents: replacementFact.amountCents,
                evidenceReference: refText,
                reason:
                  replacementFact.description ??
                  `${receiptTransferLabel}更正重登（原单 ${effectiveBase.id}）`,
                actorUserId,
                idempotencyKey: `${confirmationActionId}:upward_receipt`,
                now
              });
              replacementFundRegistrationId = credited.fundRegistrationId;
              replacementData = {
                fundOpeningTreatment: "post_opening_add",
                fundAccountId: credited.fundAccountId,
                fundAnchorAsOfDate: credited.fundAnchorAsOfDate,
                fundRegistrationId: credited.fundRegistrationId,
                fundSourceBatchId: credited.fundSourceBatchId,
                fundBalanceSkippedReason: null
              };
            }
          }
        } else if (targetOpeningTreatment === "post_opening_add") {
          // Scenario 5: included_in_opening -> post_opening_add
          const refText =
            replacementFact.evidenceReference ??
            effectiveBase.evidenceReference ??
            `${receiptTransferLabel}更正转入核对后实收`;
          const credited = await creditAccountForUpwardRemittance({
            tx,
            accountState: targetState,
            projectId,
            affiliateName: effectiveBase.affiliateNameSnapshot,
            sourceCounterpartyName:
              sourceType === "owner_payment_to_company"
                ? replacementFact.counterpartyName
                : effectiveBase.affiliateNameSnapshot,
            factType: sourceType,
            amountCents: replacementFact.amountCents,
            evidenceReference: refText,
            reason:
              replacementFact.description ??
              `${receiptTransferLabel}更正重登（原单 ${effectiveBase.id}）`,
            actorUserId,
            idempotencyKey: `${confirmationActionId}:upward_receipt`,
            now
          });
          replacementFundRegistrationId = credited.fundRegistrationId;
          replacementData = {
            fundOpeningTreatment: "post_opening_add",
            fundAccountId: credited.fundAccountId,
            fundAnchorAsOfDate: credited.fundAnchorAsOfDate,
            fundRegistrationId: credited.fundRegistrationId,
            fundSourceBatchId: credited.fundSourceBatchId,
            fundBalanceSkippedReason: null
          };
        }

        const revUpdated = await tx.projectUpstreamFundFact.updateMany({
          where: {
            id: pair.reversalFactId,
            projectId,
            status: "pending_confirm",
            confirmationActionId: null
          },
          data: {
            status: "confirmed",
            confirmedByUserId: actorUserId,
            confirmedAt: now,
            confirmationActionId: `${confirmationActionId}:reversal`,
            confirmationSignatureVersionId: signature.versionId,
            confirmationSignatureFileId: signature.fileId,
            confirmationSignatureSha256: signature.sha256,
            ...reversalData
          }
        });
        if (revUpdated.count !== 1) {
          throw new ConflictException(`${receiptTransferLabel}更正已被其他操作确认，请刷新后核对`);
        }
        const repUpdated = await tx.projectUpstreamFundFact.updateMany({
          where: {
            id: pair.replacementFactId,
            projectId,
            status: "pending_confirm",
            confirmationActionId: null
          },
          data: {
            status: "confirmed",
            confirmedByUserId: actorUserId,
            confirmedAt: now,
            confirmationActionId: `${confirmationActionId}:correction`,
            confirmationSignatureVersionId: signature.versionId,
            confirmationSignatureFileId: signature.fileId,
            confirmationSignatureSha256: signature.sha256,
            ...replacementData
          }
        });
        if (repUpdated.count !== 1) {
          throw new ConflictException(`${receiptTransferLabel}更正已被其他操作确认，请刷新后核对`);
        }

        await enforceUpwardRemittanceConstraintsImmediate(tx);
        if (decreasesProjectCash) {
          await assertPersistedProjectOwnCashNonNegative(tx, projectId);
        }

        for (const factId of [pair.reversalFactId, pair.replacementFactId]) {
          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId,
              sourceType: "project_upstream_fund_fact",
              sourceBusinessId: factId
            },
            actorUserId
          );
        }
        await bumpProjectLedgerWatermarks(tx, [projectId]);
        remittanceFundAudit = {
          effectiveBaseFactId: pair.originalFactId,
          targetOpeningTreatment,
          crossedCorrectionSkipped,
          fundBalanceSkippedReason: skipReason,
          reversalFundRegistrationId,
          replacementFundRegistrationId
        };
      } else {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "ProjectUpstreamFundFact"
          WHERE "id" = ${pair.originalFactId} AND "projectId" = ${projectId} FOR UPDATE
        `);
        const priorConfirmedReversal = await tx.projectUpstreamFundFact.findFirst({
          where: {
            projectId,
            entryKind: "reversal",
            adjustsFactId: pair.originalFactId,
            status: "confirmed",
            id: { not: pair.reversalFactId }
          },
          select: { id: true }
        });
        if (priorConfirmedReversal) {
          throw new ConflictException("该笔施工企业扣费原记录已冲正，不能重复确认更正");
        }
        for (const [factId, suffix] of [
          [pair.reversalFactId, "reversal"],
          [pair.replacementFactId, "correction"]
        ] as const) {
          const updated = await tx.projectUpstreamFundFact.updateMany({
            where: {
              id: factId,
              projectId,
              status: "pending_confirm",
              confirmationActionId: null
            },
            data: {
              status: "confirmed",
              confirmedByUserId: actorUserId,
              confirmedAt: now,
              confirmationActionId: `${confirmationActionId}:${suffix}`,
              confirmationSignatureVersionId: signature.versionId,
              confirmationSignatureFileId: signature.fileId,
              confirmationSignatureSha256: signature.sha256
            }
          });
          if (updated.count !== 1) {
            throw new ConflictException("施工企业拨款更正已被其他操作确认，请刷新后核对");
          }
        }
        for (const factId of [pair.reversalFactId, pair.replacementFactId]) {
          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId,
              sourceType: "project_upstream_fund_fact",
              sourceBusinessId: factId
            },
            actorUserId
          );
          if (sourceType === "affiliate_deduction") {
            await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
              tx,
              {
                projectId,
                sourceType: CONSTRUCTION_ENTERPRISE_FEE_SOURCE_TYPE,
                sourceBusinessId: factId
              },
              actorUserId
            );
          }
        }
      }
      await this.audit.record(tx, {
        actorUserId,
        action: "project.construction_payment_correction.confirm",
        businessType:
          sourceType === "downstream_payment"
            ? "project_affiliate_payment_fact"
            : "project_upstream_fund_fact",
        businessId: pair.originalFactId,
        metadata: {
          projectId,
          sourceType,
          originalFactId: pair.originalFactId,
          requestedFactId: originalFactId,
          reversalFactId: pair.reversalFactId,
          replacementFactId: pair.replacementFactId,
          confirmationActionId,
          confirmationSignatureVersionId: signature.versionId,
          confirmedAt: now.toISOString(),
          selfReview,
          selfReviewReason: selfReview ? selfReviewReason : null,
          ...remittanceFundAudit
        }
      });
      return this.toCorrectionReadModel(pair);
    });
  }

  private roleKeyFor(roleKeys: readonly RoleKey[]) {
    if (roleKeys.includes("finance_director")) return "finance_director";
    if (roleKeys.includes("finance_staff")) return "finance_staff";
    if (roleKeys.includes("finance_accountant")) return "finance_accountant";
    if (roleKeys.includes("comprehensive_director")) return "comprehensive_director";
    return "finance_accountant";
  }

  private async assertNoOpenCorrection(
    tx: Prisma.TransactionClient,
    originalFactId: string
  ) {
    const [paymentReversal, remittanceReversal] = await Promise.all([
      tx.projectAffiliatePaymentFact.findFirst({
        where: {
          entryKind: "reversal",
          adjustsFactId: originalFactId,
          status: { in: ["pending_confirm", "confirmed"] }
        },
        select: { id: true, status: true }
      }),
      tx.projectUpstreamFundFact.findFirst({
        where: {
          entryKind: "reversal",
          adjustsFactId: originalFactId,
          status: { in: ["pending_confirm", "confirmed"] }
        },
        select: { id: true, status: true }
      })
    ]);
    const existingReversal = paymentReversal ?? remittanceReversal;
    if (existingReversal) {
      if (existingReversal.status === "confirmed") {
        throw new ConflictException("该笔施工企业付款/扣费原记录已冲正，不能重复冲正或再次更正");
      }
      throw new ConflictException("该施工企业付款已有待确认更正，请先完成或等待确认");
    }
  }

  private async readPendingPair(
    tx: Prisma.TransactionClient,
    sourceType: ConstructionPaymentCorrectionSource,
    originalFactId: string,
    projectId?: string
  ): Promise<{
    sourceType: ConstructionPaymentCorrectionSource;
    originalFactId: string;
    reversalFactId: string;
    replacementFactId: string;
  } | null> {
    let targetFactId = originalFactId;
    if (
      (sourceType === "affiliate_remittance_to_company" ||
        sourceType === "owner_payment_to_company") &&
      projectId &&
      typeof tx.projectUpstreamFundFact?.findMany === "function"
    ) {
      const effective = await findLatestEffectiveRemittanceFact(
        tx,
        projectId,
        originalFactId
      ).catch(() => null);
      if (effective) targetFactId = effective.id;
    }
    const whereBase = {
      ...(projectId ? { projectId } : {}),
      ...(sourceType !== "downstream_payment" ? { factType: sourceType } : {}),
      adjustsFactId: targetFactId,
      status: "pending_confirm" as const
    };
    const whereReversal = {
      ...whereBase,
      entryKind: "reversal" as const
    };
    const whereCorrection = {
      ...whereBase,
      entryKind: "correction" as const
    };
    const [reversal, replacement] =
      sourceType === "downstream_payment"
        ? await Promise.all([
            tx.projectAffiliatePaymentFact.findFirst({
              where: whereReversal,
              select: { id: true }
            }),
            tx.projectAffiliatePaymentFact.findFirst({
              where: whereCorrection,
              select: { id: true }
            })
          ])
        : await Promise.all([
            tx.projectUpstreamFundFact.findFirst({
              where: whereReversal,
              select: { id: true }
            }),
            tx.projectUpstreamFundFact.findFirst({
              where: whereCorrection,
              select: { id: true }
            })
          ]);
    if (!reversal || !replacement || reversal.id === replacement.id) return null;
    return {
      sourceType,
      originalFactId: targetFactId,
      reversalFactId: reversal.id,
      replacementFactId: replacement.id
    };
  }

  private toCorrectionReadModel(pair: {
    sourceType: ConstructionPaymentCorrectionSource;
    originalFactId: string;
    reversalFactId: string;
    replacementFactId: string;
  }) {
    return {
      ...pair,
      correctionMode: "reversal_and_re_register" as const,
      status: "pending_confirm" as const,
      availableAction: "confirm_construction_payment_correction" as const
    };
  }

  private paymentFactCore(
    original: Prisma.ProjectAffiliatePaymentFactGetPayload<Record<string, never>>
  ) {
    return {
      ledgerId: original.ledgerId,
      projectId: original.projectId,
      contractLedgerId: original.contractLedgerId,
      settlementLedgerId: original.settlementLedgerId,
      paymentRequestId: original.paymentRequestId,
      counterpartyName: original.counterpartyName,
      paidAt: original.paidAt,
      amountCents: original.amountCents,
      paymentKind: original.paymentKind,
      externalPaymentReference: null,
      affiliateAssignmentId: original.affiliateAssignmentId,
      affiliateBusinessPartyVersionId: original.affiliateBusinessPartyVersionId,
      affiliateNameSnapshot: original.affiliateNameSnapshot,
      basisType: original.basisType,
      description: original.description,
      evidenceFileId: original.evidenceFileId,
      documentVersion: original.documentVersion,
      fileContentSha256Snapshot: original.fileContentSha256Snapshot
    };
  }

  private remittanceFactCore(
    original: Prisma.ProjectUpstreamFundFactGetPayload<Record<string, never>>
  ) {
    return {
      projectId: original.projectId,
      factType: original.factType,
      occurredAt: original.occurredAt,
      amountCents: original.amountCents,
      counterpartyName: original.counterpartyName,
      basisType: original.basisType,
      deductionCategory: original.deductionCategory,
      upstreamSettlementId: original.upstreamSettlementId,
      companyEntityId: original.companyEntityId,
      affiliateCompanyContractId: original.affiliateCompanyContractId,
      affiliateSettlementFactId: original.affiliateSettlementFactId,
      invoiceRecordId: original.invoiceRecordId,
      affiliateAssignmentId: original.affiliateAssignmentId,
      affiliateBusinessPartyVersionId: original.affiliateBusinessPartyVersionId,
      affiliateNameSnapshot: original.affiliateNameSnapshot,
      description: original.description,
      evidenceFileId: original.evidenceFileId,
      documentVersion: original.documentVersion,
      fileContentSha256Snapshot: original.fileContentSha256Snapshot,
      bankObservationReference: null
    };
  }

  private async resolveDownstreamCorrection(
    tx: Prisma.TransactionClient,
    projectId: string,
    actorUserId: string,
    original: Prisma.ProjectAffiliatePaymentFactGetPayload<Record<string, never>>,
    input: RequestConstructionPaymentCorrectionInput
  ) {
    const contractLedgerId =
      optionalText(input.contractLedgerId) ?? original.contractLedgerId;
      const contract = await tx.projectAffiliateContractFact.findFirst({
      where: { id: contractLedgerId, projectId, status: "confirmed" },
      select: {
        id: true,
        ledgerId: true,
        externalContractReference: true,
        counterpartyName: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true
      }
    });
    if (!contract) {
      throw new BadRequestException("更正后的施工企业合同不存在或尚未确认");
    }
    const counterpartyName =
      optionalText(input.counterpartyName) ?? original.counterpartyName;
    if (counterpartyName !== contract.counterpartyName) {
      throw new BadRequestException("更正后的付款对象必须与施工企业合同相对方完全一致");
    }
    const settlementLedgerId =
      input.settlementLedgerId === undefined
        ? original.settlementLedgerId
        : optionalText(input.settlementLedgerId) ?? null;
    let settlement: {
      id?: string;
      ledgerId?: string;
      periodLabel?: string;
      contractLedgerId: string;
      counterpartyName: string;
      affiliateAssignmentId: string;
      affiliateBusinessPartyVersionId: string;
    } | null = null;
    if (original.paymentKind === "normal") {
      if (!settlementLedgerId) {
        throw new BadRequestException("正常施工企业付款更正后仍必须关联已确认结算");
      }
      settlement = await tx.projectAffiliateSettlementFact.findFirst({
        where: { ledgerId: settlementLedgerId, projectId, status: "confirmed" },
        select: {
          id: true,
          ledgerId: true,
          periodLabel: true,
          contractLedgerId: true,
          counterpartyName: true,
          affiliateAssignmentId: true,
          affiliateBusinessPartyVersionId: true
        }
      });
      if (
        !settlement ||
        settlement.contractLedgerId !== contractLedgerId ||
        settlement.counterpartyName !== counterpartyName ||
        settlement.affiliateAssignmentId !== contract.affiliateAssignmentId ||
        settlement.affiliateBusinessPartyVersionId !==
          contract.affiliateBusinessPartyVersionId
      ) {
        throw new BadRequestException("更正后的合同、结算、相对方或施工企业主体不一致");
      }
      await lockSettlementLedger(tx, projectId, settlementLedgerId);
    } else if (settlementLedgerId) {
      throw new BadRequestException("预付款或直接付款更正不得伪装成结算付款");
    }
    const nextAmountCents = positiveMoney(input.amountCents, original.amountCents);
    const paymentRequestId =
      input.paymentRequestId === undefined
        ? original.paymentRequestId
        : optionalText(input.paymentRequestId) ?? null;
    if (paymentRequestId) {
      await lockAffiliatePaymentRequest(tx, projectId, paymentRequestId);
      const request = await tx.paymentRequest.findFirst({
        where: { projectId, id: paymentRequestId },
        select: {
          id: true,
          status: true,
          paymentSubjectType: true,
          sourceType: true,
          contractId: true,
          contractVersionId: true,
          settlementId: true,
          affiliateContractFactId: true,
          affiliateContractLedgerId: true,
          affiliateSettlementFactId: true,
          approvedAmountCents: true,
          requestedAmountCents: true,
          remainingWithdrawnCents: true
        }
      });
      const allowedSourceTypes =
        original.paymentKind === "normal"
          ? ["settlement", "signed_settlement", "affiliate_settlement_fact"]
          : original.paymentKind === "advance"
            ? ["contract_advance"]
            : ["contract_due", "affiliate_direct_payment"];
      const samePaymentRequest = paymentRequestId === original.paymentRequestId;
      const keepsPaidSameRequest =
        request?.status === "paid" &&
        samePaymentRequest &&
        contractLedgerId === original.contractLedgerId &&
        settlementLedgerId === original.settlementLedgerId;
      const switchesToWithdrawnRequest =
        request?.remainingWithdrawnCents != null && !samePaymentRequest;
      if (
        !request ||
        switchesToWithdrawnRequest ||
        (!["approved_pending_payment", "partially_paid"].includes(request.status) &&
          !keepsPaidSameRequest) ||
        request.paymentSubjectType !== "affiliate" ||
        !allowedSourceTypes.includes(request.sourceType)
      ) {
        throw new BadRequestException(
          "更正后的付款申请必须已审批且付款主体、来源与施工企业付款类型一致"
        );
      }
      await assertDownstreamCorrectionPaymentRequestMatchesDebt(tx, {
        projectId,
        paymentRequest: request,
        contract: {
          ledgerId: contract.ledgerId ?? contractLedgerId,
          externalContractReference: contract.externalContractReference ?? null,
          affiliateAssignmentId: contract.affiliateAssignmentId,
          affiliateBusinessPartyVersionId: contract.affiliateBusinessPartyVersionId
        },
        settlement: settlement
          ? {
              ledgerId: settlement.ledgerId ?? settlementLedgerId!,
              periodLabel: settlement.periodLabel ?? null
            }
          : null,
        counterpartyName
      });
      if (typeof tx.projectAffiliatePaymentFact?.findMany === "function") {
        const existingFacts = await tx.projectAffiliatePaymentFact.findMany({
          where: {
            projectId,
            paymentRequestId,
            status: { in: ["pending_confirm", "confirmed"] }
          },
          select: { amountCents: true, effectDirection: true }
        });
        const currentNet = existingFacts.reduce(
          (sum, fact) =>
            sum +
            (fact.effectDirection === "decrease"
              ? -BigInt(fact.amountCents)
              : BigInt(fact.amountCents)),
          0n
        );
        const netDelta = samePaymentRequest
          ? nextAmountCents - BigInt(original.amountCents)
          : nextAmountCents;
        const nextNet = currentNet + netDelta;
        const approvedAmount =
          request.approvedAmountCents ?? request.requestedAmountCents;
        if (approvedAmount != null) {
          const effectiveApproved =
            BigInt(approvedAmount) - BigInt(request.remainingWithdrawnCents ?? 0n);
          if (nextNet < 0n || nextNet > effectiveApproved) {
            throw new BadRequestException(
              request.remainingWithdrawnCents != null
                ? "原付款申请已撤回未付余款，更正后的施工企业付款不得超过可核销上限"
                : "更正后的施工企业付款超过已审批付款申请剩余金额"
            );
          }
        }
      }
    }
    const evidence = await this.resolveEvidence(
      tx,
      actorUserId,
      original.evidenceFileId,
      input.evidenceFileId,
      original.basisType
    );
    return {
      contractLedgerId,
      settlementLedgerId,
      paymentRequestId,
      counterpartyName,
      paidAt: parseCorrectionDate(
        input.occurredAt,
        original.paidAt,
        "更正后的付款日期格式不正确"
      ),
      amountCents: nextAmountCents,
      paymentKind: original.paymentKind,
      affiliateAssignmentId: contract.affiliateAssignmentId,
      affiliateBusinessPartyVersionId: contract.affiliateBusinessPartyVersionId,
      affiliateNameSnapshot: contract.affiliateNameSnapshot,
      basisType: original.basisType,
      description: optionalText(input.description) ?? original.description,
      evidenceFileId: evidence.evidenceFileId,
      fileContentSha256Snapshot: evidence.fileContentSha256Snapshot
    };
  }

  private async resolveOwnerDirectPaymentCorrection(
    tx: Prisma.TransactionClient,
    projectId: string,
    actorUserId: string,
    original: Prisma.ProjectUpstreamFundFactGetPayload<Record<string, never>>,
    input: RequestConstructionPaymentCorrectionInput,
    generalContractorCompanyEntityId: string | null
  ) {
    if (
      input.affiliateCompanyContractId ||
      input.affiliateSettlementFactId ||
      input.invoiceRecordId ||
      input.contractLedgerId ||
      input.settlementLedgerId ||
      input.paymentRequestId ||
      input.feeName
    ) {
      throw new BadRequestException("业主直付我方收款更正不能关联外部施工企业合同、结算或发票");
    }
    const requestedCompanyId = optionalText(input.companyEntityId);
    const companyEntityId = original.companyEntityId ?? generalContractorCompanyEntityId;
    if (!companyEntityId) {
      throw new BadRequestException("业主直付我方收款缺少收款总包公司主体");
    }
    if (requestedCompanyId && requestedCompanyId !== companyEntityId) {
      throw new BadRequestException("自营总包项目业主直付更正不得变更收款总包公司");
    }
    if (
      generalContractorCompanyEntityId &&
      companyEntityId !== generalContractorCompanyEntityId
    ) {
      throw new BadRequestException("自营总包项目业主直付收款公司必须为项目绑定的自营总包公司");
    }
    const counterpartyName =
      optionalText(input.counterpartyName) ?? original.counterpartyName;
    const occurredAt = parseCorrectionDate(
      input.occurredAt,
      original.occurredAt,
      "更正后的到账日期格式不正确"
    );
    if (typeof tx.projectParticipatingCompany?.findFirst === "function") {
      const participant = await tx.projectParticipatingCompany.findFirst({
        where: {
          projectId,
          companyEntityId,
          effectiveFrom: { lte: occurredAt },
          OR: [{ endedAt: null }, { endedAt: { gt: occurredAt } }]
        },
        select: { companyEntityId: true }
      });
      if (!participant) {
        throw new BadRequestException("自营总包公司在更正后的到账日未参与当前项目");
      }
    }
    const evidence = await this.resolveEvidence(
      tx,
      actorUserId,
      original.evidenceFileId,
      input.evidenceFileId,
      original.basisType,
      false
    );
    const evidenceReference =
      optionalText(input.evidenceReference) ??
      original.evidenceReference ??
      null;
    return {
      projectId,
      factType: "owner_payment_to_company",
      occurredAt,
      amountCents: positiveMoney(input.amountCents, original.amountCents),
      counterpartyName,
      basisType: "written",
      deductionCategory: null,
      upstreamSettlementId: original.upstreamSettlementId,
      companyEntityId,
      affiliateCompanyContractId: null,
      affiliateSettlementFactId: null,
      invoiceRecordId: null,
      affiliateAssignmentId: original.affiliateAssignmentId,
      affiliateBusinessPartyVersionId: original.affiliateBusinessPartyVersionId,
      affiliateNameSnapshot: original.affiliateNameSnapshot,
      description: optionalText(input.description) ?? original.description,
      evidenceFileId: evidence.evidenceFileId,
      evidenceReference,
      fileContentSha256Snapshot: evidence.fileContentSha256Snapshot,
      bankObservationReference: original.bankObservationReference
    };
  }

  private async resolveRemittanceCorrection(
    tx: Prisma.TransactionClient,
    projectId: string,
    actorUserId: string,
    original: Prisma.ProjectUpstreamFundFactGetPayload<Record<string, never>>,
    input: RequestConstructionPaymentCorrectionInput
  ) {
    const explicitCounterpartyName = optionalText(input.counterpartyName);
    const explicitCompanyEntityId = optionalText(input.companyEntityId);
    const explicitContractId = optionalText(input.affiliateCompanyContractId);
    const affiliateCompanyContractId =
      explicitContractId ?? original.affiliateCompanyContractId;
    const contractChanged =
      Boolean(affiliateCompanyContractId) &&
      affiliateCompanyContractId !== original.affiliateCompanyContractId;
    let companyEntityId = explicitCompanyEntityId ?? original.companyEntityId;
    let counterpartyName = explicitCounterpartyName ?? original.counterpartyName;
    if (affiliateCompanyContractId && (contractChanged || explicitCompanyEntityId)) {
      const targetContract = await resolveUpwardRemittanceContract(
        tx,
        projectId,
        affiliateCompanyContractId
      );
      if (targetContract) {
        if (!explicitCompanyEntityId && contractChanged) {
          companyEntityId = targetContract.companyEntityId;
        }
        if (
          !explicitCounterpartyName &&
          (contractChanged || companyEntityId !== original.companyEntityId)
        ) {
          counterpartyName = targetContract.companyEntityNameSnapshot;
        }
      }
    }
    const companyChanged = companyEntityId !== original.companyEntityId;
    if (!explicitCounterpartyName && companyChanged && companyEntityId) {
      const company = await tx.companyEntity?.findUnique?.({
        where: { id: companyEntityId },
        select: { name: true }
      });
      if (company?.name) {
        counterpartyName = company.name;
      }
    }
    const affiliateSettlementFactId =
      input.affiliateSettlementFactId === undefined
        ? contractChanged || companyChanged
          ? null
          : original.affiliateSettlementFactId
        : optionalText(input.affiliateSettlementFactId) ?? null;
    const invoiceRecordId =
      input.invoiceRecordId === undefined
        ? companyChanged
          ? null
          : original.invoiceRecordId
        : optionalText(input.invoiceRecordId) ?? null;
    if (!companyEntityId || !affiliateCompanyContractId) {
      throw new BadRequestException(
        "施工企业向我方拨款更正后仍必须保留收款我方公司和对应对上合同"
      );
    }
    await validateRemittanceLineage(tx, {
      projectId,
      counterpartyName,
      affiliate: {
        assignmentId: original.affiliateAssignmentId,
        businessPartyVersionId: original.affiliateBusinessPartyVersionId,
        name: original.affiliateNameSnapshot
      },
      companyEntityId,
      affiliateCompanyContractId,
      affiliateSettlementFactId: affiliateSettlementFactId ?? undefined,
      invoiceRecordId: invoiceRecordId ?? undefined
    });
    const evidence = await this.resolveEvidence(
      tx,
      actorUserId,
      original.evidenceFileId,
      input.evidenceFileId,
      original.basisType,
      false
    );
    const evidenceReference =
      optionalText(input.evidenceReference) ??
      original.evidenceReference ??
      null;
    return {
      projectId,
      factType: original.factType,
      occurredAt: parseCorrectionDate(
        input.occurredAt,
        original.occurredAt,
        "更正后的到账日期格式不正确"
      ),
      amountCents: positiveMoney(input.amountCents, original.amountCents),
      counterpartyName,
      basisType: original.basisType,
      deductionCategory: original.deductionCategory,
      upstreamSettlementId: original.upstreamSettlementId,
      companyEntityId,
      affiliateCompanyContractId,
      affiliateSettlementFactId,
      invoiceRecordId,
      affiliateAssignmentId: original.affiliateAssignmentId,
      affiliateBusinessPartyVersionId: original.affiliateBusinessPartyVersionId,
      affiliateNameSnapshot: original.affiliateNameSnapshot,
      description: optionalText(input.description) ?? original.description,
      evidenceFileId: evidence.evidenceFileId,
      evidenceReference,
      fileContentSha256Snapshot: evidence.fileContentSha256Snapshot,
      bankObservationReference: original.bankObservationReference
    };
  }

  private async resolveDeductionCorrection(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    original: Prisma.ProjectUpstreamFundFactGetPayload<Record<string, never>>,
    input: RequestConstructionPaymentCorrectionInput
  ) {
    const feeName =
      optionalText(input.feeName) ??
      optionalText(input.description) ??
      optionalText(original.description ?? undefined);
    if (!feeName) {
      throw new BadRequestException("更正后的费用名称不能为空");
    }
    const counterpartyName = optionalText(input.counterpartyName);
    if (counterpartyName && counterpartyName !== original.counterpartyName) {
      throw new BadRequestException("施工企业扣费更正不得改变施工企业主体");
    }
    if (input.companyEntityId || input.affiliateCompanyContractId ||
        input.affiliateSettlementFactId || input.invoiceRecordId ||
        input.contractLedgerId || input.settlementLedgerId ||
        input.paymentRequestId) {
      throw new BadRequestException("施工企业扣费更正不能关联资金链路的合同、结算或付款申请");
    }
    const evidence = await this.resolveEvidence(
      tx,
      actorUserId,
      original.evidenceFileId,
      input.evidenceFileId,
      original.basisType
    );
    return {
      factType: original.factType,
      occurredAt: parseCorrectionDate(
        input.occurredAt,
        original.occurredAt,
        "更正后的扣费日期格式不正确"
      ),
      amountCents: positiveMoney(input.amountCents, original.amountCents),
      counterpartyName: original.counterpartyName,
      basisType: evidence.evidenceFileId ? "written" : "oral",
      deductionCategory: original.deductionCategory ?? "other",
      upstreamSettlementId: null,
      companyEntityId: null,
      affiliateCompanyContractId: null,
      affiliateSettlementFactId: null,
      invoiceRecordId: null,
      affiliateAssignmentId: original.affiliateAssignmentId,
      affiliateBusinessPartyVersionId: original.affiliateBusinessPartyVersionId,
      affiliateNameSnapshot: original.affiliateNameSnapshot,
      description: feeName,
      evidenceFileId: evidence.evidenceFileId,
      fileContentSha256Snapshot: evidence.fileContentSha256Snapshot,
      documentVersion: original.documentVersion,
      bankObservationReference: null
    };
  }

  private async resolveEvidence(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    originalFileId: string | null,
    requestedFileId: string | undefined,
    basisType: string,
    requireFile = true
  ): Promise<{
    evidenceFileId: string | null;
    fileContentSha256Snapshot: string | null;
  }> {
    const nextFileId = optionalText(requestedFileId);
    if (!nextFileId || nextFileId === originalFileId) {
      if (requireFile && basisType === "written" && !originalFileId) {
        throw new BadRequestException("书面依据的施工企业付款更正必须上传依据文件");
      }
      if (!originalFileId) {
        return { evidenceFileId: null, fileContentSha256Snapshot: null };
      }
      const original = await tx.fileObject.findUnique({
        where: { id: originalFileId },
        select: { id: true, contentSha256: true }
      });
      if (!original) {
        throw new BadRequestException("原施工企业付款依据文件不存在，请重新上传");
      }
      return {
        evidenceFileId: original.id,
        fileContentSha256Snapshot: original.contentSha256
      };
    }
    const file = await tx.fileObject.findUnique({
      where: { id: nextFileId },
      select: {
        id: true,
        uploadedByUserId: true,
        storageStatus: true,
        contentSha256: true
      }
    });
    if (!file) throw new NotFoundException("施工企业付款更正依据文件不存在，请重新上传");
    if (file.uploadedByUserId !== actorUserId) {
      throw new BadRequestException("只能使用本人上传的施工企业付款更正依据文件");
    }
    if (
      file.storageStatus !== "active" ||
      typeof file.contentSha256 !== "string" ||
      file.contentSha256.length !== 64
    ) {
      throw new BadRequestException("施工企业付款更正依据文件尚未完成有效性校验");
    }
    return {
      evidenceFileId: file.id,
      fileContentSha256Snapshot: file.contentSha256
    };
  }
}

async function lockAffiliatePaymentRequest(
  tx: Prisma.TransactionClient,
  projectId: string,
  paymentRequestId: string
) {
  if (typeof tx.$queryRaw !== "function") return;
  await tx.$queryRaw(Prisma.sql`
    SELECT "id"
    FROM "PaymentRequest"
    WHERE "projectId" = ${projectId}
      AND "id" = ${paymentRequestId}
    FOR UPDATE
  `);
}

async function assertDownstreamCorrectionPaymentRequestMatchesDebt(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    paymentRequest: {
      sourceType: string;
      contractId: string | null;
      contractVersionId: string | null;
      settlementId: string | null;
      affiliateContractLedgerId?: string | null;
      affiliateSettlementFactId?: string | null;
    };
    contract: {
      ledgerId: string;
      externalContractReference: string | null;
      affiliateAssignmentId: string;
      affiliateBusinessPartyVersionId: string;
    };
    settlement: {
      ledgerId: string;
      periodLabel: string | null;
    } | null;
    counterpartyName: string;
  }
) {
  const { paymentRequest } = input;
  if (paymentRequest.affiliateContractLedgerId) {
    if (paymentRequest.affiliateContractLedgerId !== input.contract.ledgerId) {
      throw new BadRequestException("更正后的付款申请与当前施工企业合同不一致");
    }
    if (paymentRequest.sourceType === "affiliate_direct_payment") {
      if (input.settlement) {
        throw new BadRequestException("表外直接付款申请不得关联施工企业结算");
      }
      return;
    }
    if (paymentRequest.affiliateSettlementFactId && input.settlement) {
      const reqSettlement = await tx.projectAffiliateSettlementFact.findUnique({
        where: { id: paymentRequest.affiliateSettlementFactId },
        select: { ledgerId: true }
      });
      if (!reqSettlement || reqSettlement.ledgerId !== input.settlement.ledgerId) {
        throw new BadRequestException("更正后的付款申请关联的表外结算与本次结算不一致");
      }
    }
    return;
  }

  if (!paymentRequest.contractVersionId || !paymentRequest.contractId) {
    throw new BadRequestException("施工企业付款申请缺少关联合同信息");
  }
  const version = await tx.contractVersion.findUnique({
    where: { id: paymentRequest.contractVersionId },
    select: {
      id: true,
      contractId: true,
      signingSubjectType: true,
      affiliateBusinessPartyVersionId: true
    }
  });
  const linkedContract = version
    ? await tx.contract.findUnique({
        where: { id: version.contractId },
        select: { projectId: true, counterparty: true, code: true }
      })
    : null;
  if (
    !version ||
    !linkedContract ||
    version.contractId !== paymentRequest.contractId ||
    linkedContract.projectId !== input.projectId ||
    linkedContract.counterparty !== input.counterpartyName ||
    version.signingSubjectType !== "affiliate" ||
    version.affiliateBusinessPartyVersionId !== input.contract.affiliateBusinessPartyVersionId
  ) {
    throw new BadRequestException(
      "更正后的付款申请必须与当前合同、结算、相对方和施工企业主体一致"
    );
  }
  if (
    input.contract.externalContractReference &&
    linkedContract.code !== input.contract.externalContractReference
  ) {
    throw new BadRequestException("更正后的付款申请必须与外部合同台账一致");
  }
  if (["contract_advance", "contract_due"].includes(paymentRequest.sourceType)) {
    if (paymentRequest.settlementId || input.settlement) {
      throw new BadRequestException("合同预付款或直接付款申请不得关联施工企业结算");
    }
    return;
  }
  if (paymentRequest.sourceType === "signed_settlement") {
    if (!input.settlement) {
      throw new BadRequestException("施工企业正常付款申请必须关联有效施工企业结算");
    }
    return;
  }
  const requestSettlement = paymentRequest.settlementId
    ? await tx.settlement.findUnique({
        where: { id: paymentRequest.settlementId },
        select: {
          id: true,
          projectId: true,
          contractVersionId: true,
          status: true,
          periodLabel: true
        }
      })
    : null;
  if (
    paymentRequest.sourceType !== "settlement" ||
    !paymentRequest.settlementId ||
    !requestSettlement ||
    requestSettlement.projectId !== input.projectId ||
    requestSettlement.contractVersionId !== version.id ||
    !["effective", "partially_paid", "paid"].includes(requestSettlement.status) ||
    !input.settlement
  ) {
    throw new BadRequestException("施工企业正常付款申请必须关联有效施工企业结算");
  }
  if (
    input.settlement.periodLabel &&
    requestSettlement.periodLabel !== input.settlement.periodLabel
  ) {
    throw new BadRequestException("更正后的付款申请必须与外部结算台账一致");
  }
}
