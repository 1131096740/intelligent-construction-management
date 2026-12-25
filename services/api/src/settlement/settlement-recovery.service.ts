import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { resolveEffectiveRoleKeys } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { sensitiveBusinessReadAllowed } from "../auth/sensitive-business-read";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import { formatMoneyCentsAsYuan, parseMoneyCentsInput } from "../money/decimal-money";
import { RecordSettlementRecoveryDto, ReverseSettlementRecoveryDto } from "./dto/record-settlement-recovery.dto";

const FINANCE_POSITIONS = ["finance_staff"] as const;

@Injectable()
export class SettlementRecoveryService {
  private readonly visibility: ProjectVisibilityService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly files: FileService
  ) {
    this.visibility = new ProjectVisibilityService(prisma);
  }

  async ensureBalanceForEffectiveSettlement(
    tx: Prisma.TransactionClient,
    settlement: { id: string; projectId: string; contractId: string; amountCents: bigint },
    actorUserId: string
  ) {
    if (settlement.amountCents >= 0n) return null;
    const originalAmountCents = -settlement.amountCents;
    const existing = await tx.settlementRecoveryBalance.findUnique({ where: { settlementId: settlement.id } });
    if (existing) {
      if (existing.originalAmountCents !== originalAmountCents) {
        throw new ConflictException("负结算回收余额与已冻结结算金额不一致");
      }
      return existing;
    }
    const balance = await tx.settlementRecoveryBalance.create({
      data: {
        settlementId: settlement.id,
        projectId: settlement.projectId,
        contractId: settlement.contractId,
        originalAmountCents,
        outstandingAmountCents: originalAmountCents
      }
    });
    await this.audit.record(tx, {
      actorUserId,
      action: "settlement.recovery_balance.create",
      businessType: "settlement",
      businessId: settlement.id,
      metadata: { balanceId: balance.id, originalAmountCents: originalAmountCents.toString() }
    });
    return balance;
  }

  async listForSettlement(
    settlementId: string,
    visibleProjectIds: string[],
    actorUserId?: string
  ) {
    const balance = await this.prisma.settlementRecoveryBalance.findUnique({ where: { settlementId } });
    if (actorUserId) {
      const settlement =
        typeof this.prisma.settlement?.findUnique === "function"
          ? await this.prisma.settlement.findUnique({
              where: { id: settlementId },
              select: { id: true, projectId: true, preparedByUserId: true }
            })
          : null;
      const projectId = balance?.projectId ?? settlement?.projectId;
      if (projectId) {
        if (!visibleProjectIds.includes(projectId)) {
          throw new NotFoundException("未找到结算回收余额");
        }
        const roleScopes = await this.visibility.effectiveRoleScopes(actorUserId, projectId);
        if (roleScopes.globalRoleKeys.includes("super_admin")) {
          throw new ForbiddenException("系统管理员账号不可查看负结算追回明细");
        }
        const effectiveRoles = resolveEffectiveRoleKeys(
          roleScopes.globalRoleKeys,
          roleScopes.projectRoleKeys
        );
        const allowed = await sensitiveBusinessReadAllowed(
          this.prisma,
          "settlement",
          settlementId,
          actorUserId,
          effectiveRoles,
          settlement?.preparedByUserId ?? null
        );
        if (!allowed) {
          throw new ForbiddenException("当前账号无权查看该结算的负结算追回明细");
        }
      }
    }
    if (!balance) return null;
    if (!visibleProjectIds.includes(balance.projectId)) throw new NotFoundException("未找到结算回收余额");
    const entries = await this.prisma.settlementRecoveryEntry.findMany({
      where: { balanceId: balance.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    const relatedPaymentIds = [
      ...new Set(
        entries
          .map((entry) => entry.relatedPaymentId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const paymentCodeById = new Map<string, string>();
    if (relatedPaymentIds.length > 0 && typeof this.prisma.paymentRequest?.findMany === "function") {
      const payments = await this.prisma.paymentRequest.findMany({
        where: { id: { in: relatedPaymentIds } },
        select: { id: true, code: true }
      });
      for (const payment of payments) {
        if (payment?.id && payment?.code) {
          paymentCodeById.set(payment.id, payment.code);
        }
      }
    }
    return {
      balance,
      entries: entries.map((entry) => ({
        ...entry,
        relatedPaymentCode: entry.relatedPaymentId
          ? (paymentCodeById.get(entry.relatedPaymentId) ?? null)
          : null
      }))
    };
  }

  async record(settlementId: string, actorUserId: string, input: RecordSettlementRecoveryDto) {
    const amountCents = parsePositive(input.amountCents, "回收金额");
    const occurredAt = parseDate(input.occurredOn);
    const idempotencyKey = required(input.idempotencyKey, "幂等键");
    const relatedPaymentId = input.relatedPaymentId?.trim() || null;
    const evidenceFileId = required(input.evidenceFileId, "回收凭证");
    const reason = required(input.reason, "回收原因");
    let skipPasswordForReplay = false;
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { settlementRecoveryBalance?: { findUnique?: unknown } })?.settlementRecoveryBalance?.findUnique === "function" &&
      typeof (this.prisma as unknown as { projectMember?: { findFirst?: unknown } })?.projectMember?.findFirst === "function" &&
      typeof (this.prisma as unknown as { settlementRecoveryEntry?: { findUnique?: unknown } })?.settlementRecoveryEntry?.findUnique === "function";
    if (hasPreCheckPrisma) {
      const balance = await this.prisma.settlementRecoveryBalance.findUnique({ where: { settlementId } });
      if (balance === null) throw new NotFoundException("该结算不存在待处理退款或抵扣余额");
      if (balance) {
        await this.requireFinance(this.prisma as unknown as Prisma.TransactionClient, actorUserId, balance.projectId);
        const existing = await this.prisma.settlementRecoveryEntry.findUnique({ where: { idempotencyKey } });
        if (existing) {
          let comparableRelatedPaymentId = relatedPaymentId;
          if (
            relatedPaymentId &&
            existing.relatedPaymentId !== relatedPaymentId &&
            typeof this.prisma.paymentRequest?.findFirst === "function"
          ) {
            const matchedPayment = await this.prisma.paymentRequest.findFirst({
              where: {
                projectId: balance.projectId,
                contractId: balance.contractId,
                OR: [{ id: relatedPaymentId }, { code: relatedPaymentId }]
              },
              select: { id: true }
            });
            if (matchedPayment?.id) comparableRelatedPaymentId = matchedPayment.id;
          }
          if (existing.balanceId !== balance.id || existing.entryType !== input.entryType ||
            existing.amountCents !== amountCents || existing.occurredAt.getTime() !== occurredAt.getTime() ||
            existing.relatedPaymentId !== comparableRelatedPaymentId || existing.evidenceFileId !== evidenceFileId ||
            existing.reason !== reason || existing.recordedByUserId !== actorUserId) {
            throw new ConflictException("该操作编号已被其他回收记录使用，请刷新页面后重新提交");
          }
          skipPasswordForReplay = true;
        } else {
          if (amountCents > balance.outstandingAmountCents) {
            throw new BadRequestException(`回收金额超过待处理余额，当前最多可回收 ¥${formatMoneyCentsAsYuan(balance.outstandingAmountCents)}`);
          }
          if (input.entryType === "offset" && !relatedPaymentId) {
            throw new BadRequestException("抵扣登记必须关联付款申请");
          }
        }
      }
    }
    const assertPasswordInTx = skipPasswordForReplay
      ? null
      : typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, input.confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, input.confirmationPassword), async () => undefined);
    return withSerializableRetry(this.prisma, async (tx) => {
      const balance = await this.lockBalance(tx, settlementId);
      await this.requireFinance(tx, actorUserId, balance.projectId);
      const existing = await tx.settlementRecoveryEntry.findUnique({ where: { idempotencyKey } });
      if (existing) {
        const comparableRelatedPaymentId =
          relatedPaymentId && existing.relatedPaymentId !== relatedPaymentId
            ? await this.findRelatedPaymentId(tx, relatedPaymentId, balance) ?? relatedPaymentId
            : relatedPaymentId;
        if (existing.balanceId !== balance.id || existing.entryType !== input.entryType ||
          existing.amountCents !== amountCents || existing.occurredAt.getTime() !== occurredAt.getTime() ||
          existing.relatedPaymentId !== comparableRelatedPaymentId || existing.evidenceFileId !== evidenceFileId ||
          existing.reason !== reason || existing.recordedByUserId !== actorUserId) {
          throw new ConflictException("该操作编号已被其他回收记录使用，请刷新页面后重新提交");
        }
        return { entry: existing, idempotent: true };
      }
      if (amountCents > balance.outstandingAmountCents) {
        throw new BadRequestException(`回收金额超过待处理余额，当前最多可回收 ¥${formatMoneyCentsAsYuan(balance.outstandingAmountCents)}`);
      }
      if (input.entryType === "offset" && !relatedPaymentId) {
        throw new BadRequestException("抵扣登记必须关联付款申请");
      }
      const resolvedRelatedPaymentId = relatedPaymentId
        ? await this.assertRelatedPayment(tx, relatedPaymentId, balance)
        : null;
      await this.files.assertCanAttachUnlinkedFile(tx, evidenceFileId, actorUserId);
      if (assertPasswordInTx) {
        await assertPasswordInTx(tx);
      } else {
        await this.auth.confirmPassword(actorUserId, input.confirmationPassword, tx);
      }
      const entry = await tx.settlementRecoveryEntry.create({
        data: { balanceId: balance.id, entryType: input.entryType, amountCents, occurredAt, relatedPaymentId: resolvedRelatedPaymentId, evidenceFileId, reason, recordedByUserId: actorUserId, idempotencyKey }
      });
      const nextResolved = balance.resolvedAmountCents + amountCents;
      const nextOutstanding = balance.outstandingAmountCents - amountCents;
      const updated = await tx.settlementRecoveryBalance.update({ where: { id: balance.id }, data: { resolvedAmountCents: nextResolved, outstandingAmountCents: nextOutstanding, status: nextOutstanding === 0n ? "resolved" : "partially_resolved", revision: { increment: 1 } } });
      await this.audit.record(tx, { actorUserId, action: `settlement.recovery.${input.entryType}.record`, businessType: "settlement", businessId: settlementId, metadata: { balanceId: balance.id, entryId: entry.id, amountCents: amountCents.toString(), evidenceFileId: entry.evidenceFileId, idempotencyKey } });
      return { balance: updated, entry };
    }, { timeout: 15_000 });
  }

  async reverse(
    settlementId: string,
    entryId: string,
    actorUserId: string,
    input: ReverseSettlementRecoveryDto
  ) {
    const idempotencyKey = required(input.idempotencyKey, "幂等键");
    const evidenceFileId = required(input.evidenceFileId, "反向更正凭证");
    const reason = required(input.reason, "反向更正原因");
    let skipPasswordForReplay = false;
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { settlementRecoveryBalance?: { findUnique?: unknown } })?.settlementRecoveryBalance?.findUnique === "function" &&
      typeof (this.prisma as unknown as { projectMember?: { findFirst?: unknown } })?.projectMember?.findFirst === "function" &&
      typeof (this.prisma as unknown as { settlementRecoveryEntry?: { findUnique?: unknown } })?.settlementRecoveryEntry?.findUnique === "function";
    if (hasPreCheckPrisma) {
      const balance = await this.prisma.settlementRecoveryBalance.findUnique({ where: { settlementId } });
      if (balance === null) throw new NotFoundException("该结算不存在待处理退款或抵扣余额");
      if (balance) {
        await this.requireFinance(this.prisma as unknown as Prisma.TransactionClient, actorUserId, balance.projectId);
        const existing = await this.prisma.settlementRecoveryEntry.findUnique({ where: { idempotencyKey } });
        if (existing) {
          if (existing.balanceId !== balance.id || existing.entryType !== "reversal" ||
            existing.reversalOfEntryId !== entryId || existing.evidenceFileId !== evidenceFileId ||
            existing.reason !== reason || existing.recordedByUserId !== actorUserId) {
            throw new ConflictException("该操作编号已被其他回收记录使用，请刷新页面后重新提交");
          }
          skipPasswordForReplay = true;
        } else if (typeof (this.prisma as unknown as { settlementRecoveryEntry?: { findFirst?: unknown } })?.settlementRecoveryEntry?.findFirst === "function") {
          const original = await this.prisma.settlementRecoveryEntry.findFirst({ where: { id: entryId, balanceId: balance.id } });
          if (original !== undefined) {
            if (!original || original.entryType === "reversal") throw new BadRequestException("只能反向更正原退款或抵扣登记");
            const alreadyReversed = await this.prisma.settlementRecoveryEntry.findFirst({ where: { reversalOfEntryId: original.id } });
            if (alreadyReversed) throw new ConflictException("该回收登记已经完成反向更正");
          }
        }
      }
    }
    const assertPasswordInTx = skipPasswordForReplay
      ? null
      : typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, input.confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, input.confirmationPassword), async () => undefined);
    return withSerializableRetry(this.prisma, async (tx) => {
      const balance = await this.lockBalance(tx, settlementId);
      await this.requireFinance(tx, actorUserId, balance.projectId);
      const existing = await tx.settlementRecoveryEntry.findUnique({ where: { idempotencyKey } });
      if (existing) {
        if (existing.balanceId !== balance.id || existing.entryType !== "reversal" ||
          existing.reversalOfEntryId !== entryId || existing.evidenceFileId !== evidenceFileId ||
          existing.reason !== reason || existing.recordedByUserId !== actorUserId) {
          throw new ConflictException("该操作编号已被其他回收记录使用，请刷新页面后重新提交");
        }
        return { entry: existing, idempotent: true };
      }
      const original = await tx.settlementRecoveryEntry.findFirst({ where: { id: entryId, balanceId: balance.id } });
      if (!original || original.entryType === "reversal") throw new BadRequestException("只能反向更正原退款或抵扣登记");
      const alreadyReversed = await tx.settlementRecoveryEntry.findFirst({ where: { reversalOfEntryId: original.id } });
      if (alreadyReversed) throw new ConflictException("该回收登记已经完成反向更正");
      await this.files.assertCanAttachUnlinkedFile(tx, evidenceFileId, actorUserId);
      if (assertPasswordInTx) {
        await assertPasswordInTx(tx);
      } else {
        await this.auth.confirmPassword(actorUserId, input.confirmationPassword, tx);
      }
      const entry = await tx.settlementRecoveryEntry.create({
        data: { balanceId: balance.id, entryType: "reversal", amountCents: original.amountCents, occurredAt: new Date(), evidenceFileId, reason, recordedByUserId: actorUserId, idempotencyKey, reversalOfEntryId: original.id }
      });
      const nextResolved = balance.resolvedAmountCents - original.amountCents;
      const nextOutstanding = balance.outstandingAmountCents + original.amountCents;
      const updated = await tx.settlementRecoveryBalance.update({ where: { id: balance.id }, data: { resolvedAmountCents: nextResolved, outstandingAmountCents: nextOutstanding, status: nextResolved === 0n ? "open" : "partially_resolved", revision: { increment: 1 } } });
      await this.audit.record(tx, { actorUserId, action: "settlement.recovery.reversal.record", businessType: "settlement", businessId: settlementId, metadata: { balanceId: balance.id, entryId: entry.id, reversalOfEntryId: original.id, amountCents: original.amountCents.toString(), evidenceFileId: entry.evidenceFileId, idempotencyKey } });
      return { balance: updated, entry };
    }, { timeout: 15_000 });
  }

  private async lockBalance(tx: Prisma.TransactionClient, settlementId: string) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "SettlementRecoveryBalance" WHERE "settlementId" = ${settlementId} FOR UPDATE`);
    const balance = await tx.settlementRecoveryBalance.findUnique({ where: { settlementId } });
    if (!balance) throw new NotFoundException("该结算不存在待处理退款或抵扣余额");
    return balance;
  }

  private async requireFinance(tx: Prisma.TransactionClient, actorUserId: string, projectId: string) {
    const member = await tx.projectMember.findFirst({ where: { projectId, userId: actorUserId, positionKey: { in: [...FINANCE_POSITIONS] } } });
    if (!member) throw new BadRequestException("仅所属项目财务人员可以登记退款或抵扣");
  }

  private async findRelatedPaymentId(
    tx: Prisma.TransactionClient,
    paymentRef: string,
    balance: { projectId: string; contractId: string }
  ): Promise<string | null> {
    const payment =
      typeof tx.paymentRequest?.findFirst === "function"
        ? await tx.paymentRequest.findFirst({
            where: {
              projectId: balance.projectId,
              contractId: balance.contractId,
              OR: [{ id: paymentRef }, { code: paymentRef }]
            },
            select: { id: true, projectId: true, contractId: true }
          })
        : typeof tx.paymentRequest?.findUnique === "function"
          ? await tx.paymentRequest.findUnique({
              where: { id: paymentRef },
              select: { id: true, projectId: true, contractId: true }
            })
          : null;
    if (!payment || payment.projectId !== balance.projectId || payment.contractId !== balance.contractId) {
      return null;
    }
    return payment.id ?? paymentRef;
  }

  private async assertRelatedPayment(
    tx: Prisma.TransactionClient,
    paymentRef: string,
    balance: { projectId: string; contractId: string }
  ): Promise<string> {
    const paymentId = await this.findRelatedPaymentId(tx, paymentRef, balance);
    if (!paymentId) throw new BadRequestException("关联付款申请不属于该结算合同");
    return paymentId;
  }

}

function required(value: string | undefined, label: string) { const result = value?.trim(); if (!result) throw new BadRequestException(`${label}不能为空`); return result; }
function parsePositive(value: string, label: string) { const amount = parseMoneyCentsInput(value, label); if (amount <= 0n) throw new BadRequestException(`${label}必须大于 0`); return amount; }
function parseDate(value: string) {
  const day = required(value, "发生日期");
  const date = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== day) {
    throw new BadRequestException("发生日期格式不正确");
  }
  return date;
}
