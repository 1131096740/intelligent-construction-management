import { Injectable } from "@nestjs/common";
import { Prisma, type ApprovalActionLog } from "@prisma/client";
import { createHash } from "node:crypto";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { appendCorrectionIntentInTransaction } from "../approval/correction-notification-intent";
import { isDutySmsDigestEnabled } from "../approval/duty-digest-schedule";
import type { DutyBatchDispatchResult, DutyDigestCandidate } from "../approval/duty-notification-outbox-dispatcher";
import { DutyNotificationPollingBase } from "../approval/duty-notification-polling.base";
import { PrismaService } from "../database/prisma.service";
import type { OperationalWriteModule } from "../operational-write-freeze/operational-write-freeze.registry";

const KIND = "actual_purchase_batch_correction";
const eventId = (intentId: string, stage: string) =>
  createHash("sha256").update(JSON.stringify([KIND, intentId, stage])).digest("hex");
const metadata = (raw: unknown): Prisma.InputJsonObject =>
  raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Prisma.InputJsonObject) : {};

/**
 * #403 实际采购批次更正待办：复用 #419 的事务内 outbox 意图，
 * 提交后只由本领域投递器消费；不新增外部短信机制。
 */
@Injectable()
export class ActualPurchaseBatchNotificationService extends DutyNotificationPollingBase {
  constructor(
    prisma: PrismaService,
    sms: ApprovalSmsService
  ) {
    super(prisma, sms);
  }

  protected override get dutyNoticeKinds(): readonly string[] {
    return [KIND];
  }

  protected override get writeFreezeModules(): readonly OperationalWriteModule[] {
    return ["procurement"];
  }

  protected runPollingTick(): Promise<void> {
    return this.runAfterCommit("实际采购更正待办短信暂未完成，保留记录以供核对", async () => {
      await this.dispatchQueued();
    });
  }

  protected override dispatchOutboxBatch(_kind: string, intentIds: readonly string[]): Promise<DutyBatchDispatchResult> {
    if (this.isWriteFrozen()) return Promise.resolve({ deferredIntentIds: [...intentIds] });
    return this.dispatchQueuedInternal(intentIds);
  }

  protected override async collectDigestCandidates(): Promise<readonly DutyDigestCandidate[]> {
    if (this.isWriteFrozen()) return [];
    const queued =
      typeof this.prisma.$queryRaw === "function"
        ? await this.prisma.$queryRaw<ApprovalActionLog[]>(Prisma.sql`
            SELECT queued.* FROM "ApprovalActionLog" queued
            WHERE queued."action" = 'system_notification'
              AND queued."metadata"->>'kind' = ${KIND}
              AND queued."metadata"->>'event' = 'queued'
              AND NOT EXISTS (
                SELECT 1 FROM "ApprovalActionLog" receipt
                WHERE receipt."approvalInstanceId" = queued."approvalInstanceId"
                  AND receipt."action" = 'system_notification'
                  AND receipt."metadata"->>'kind' = ${KIND}
                  AND receipt."metadata"->>'intentId' = queued."id"
                  AND receipt."metadata"->>'event' IN ('dispatch_claimed', 'accepted', 'failed', 'unknown', 'cancelled')
              )
            ORDER BY queued."createdAt" ASC, queued."id" ASC
            LIMIT 200
          `)
        : [];
    const candidates: DutyDigestCandidate[] = [];
    for (const intent of queued) {
      const data = metadata(intent.metadata);
      if (data.event !== "queued" || typeof data.recipientId !== "string") continue;
      const recipientId = data.recipientId;
      const evaluated = await this.prisma.$transaction(async tx => {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${intent.approvalInstanceId} FOR UPDATE`);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalActionLog" WHERE "id" = ${intent.id} FOR UPDATE`);
        const [claimed, terminal] = await Promise.all([
          tx.approvalActionLog.findUnique({ where: { id: eventId(intent.id, "dispatch_claimed") } }),
          tx.approvalActionLog.findUnique({ where: { id: eventId(intent.id, "terminal") } })
        ]);
        if (claimed || terminal) return null;
        const correctionId = typeof data.correctionId === "string" ? data.correctionId : "";
        const correction = correctionId
          ? await tx.actualPurchaseBatchCorrection.findUnique({ where: { id: correctionId }, select: { status: true, batchId: true } })
          : null;
        const user = await tx.user.findUnique({ where: { id: recipientId }, select: { id: true, isActive: true, phone: true } });
        if (!correction || correction.status !== "pending_confirm" || !user?.isActive) {
          await this.appendEvent(tx, intent, "cancelled", { ...data, reason: "no_longer_pending" }, "更正已处理或收件人已停用");
          return null;
        }
        return { phone: user.phone ?? "", data };
      });
      if (!evaluated) continue;
      candidates.push({
        key: `ApprovalActionLog:${KIND}:${intent.id}`,
        sourceTable: "ApprovalActionLog",
        noticeKind: KIND,
        intentId: intent.id,
        recipientId,
        phone: evaluated.phone,
        domain: "procurement",
        createdAt: intent.createdAt,
        manualRemindMatch: {
          kind: "approval_instance",
          approvalInstanceId: intent.approvalInstanceId,
          nodeIndex: 0
        },
        finalize: async (outcome, extra) => {
          if (outcome === "cancelled") {
            await this.appendEvent(this.prisma, intent, "cancelled", { ...evaluated.data, ...(extra?.reason ? { reason: extra.reason } : {}) });
            return;
          }
          const metaExtra = extra?.digestId ? { digestId: extra.digestId } : {};
          await this.prisma.$transaction(async tx => {
            await this.appendEvent(tx, intent, "dispatch_claimed", { ...evaluated.data, ...metaExtra });
            await this.appendEvent(tx, intent, outcome, { ...evaluated.data, ...metaExtra });
          });
        }
      });
    }
    return candidates;
  }

  async queueCorrectionInTransaction(
    tx: Prisma.TransactionClient,
    input: {
      roundId: string;
      batchId: string;
      correctionId: string;
      supplierName: string;
      originalTotalAmountCents: string;
      correctedTotalAmountCents: string;
      reason: string;
      actorUserId: string;
      recipientIds: readonly string[];
    }
  ): Promise<void> {
    for (const recipientId of input.recipientIds) {
      await appendCorrectionIntentInTransaction(tx, {
        kind: KIND,
        roundId: input.roundId,
        actorUserId: input.actorUserId,
        recipientId,
        dutyName: "财务主管确认实际采购更正",
        extra: {
          batchId: input.batchId,
          correctionId: input.correctionId,
          supplierName: input.supplierName,
          originalTotalAmountCents: input.originalTotalAmountCents,
          correctedTotalAmountCents: input.correctedTotalAmountCents,
          reason: input.reason
        }
      });
    }
  }

  async dispatchQueued(intentIds?: readonly string[]): Promise<void> {
    await this.dispatchQueuedInternal(intentIds);
  }

  private async dispatchQueuedInternal(intentIds?: readonly string[]): Promise<DutyBatchDispatchResult> {
    const deferredIntentIds: string[] = [];
    if (this.isWriteFrozen()) return { deferredIntentIds: [...(intentIds ?? [])] };
    if (!this.sms.available()) return { deferredIntentIds };
    if (intentIds && intentIds.length === 0) return { deferredIntentIds };
    const digestEnabled = isDutySmsDigestEnabled();
    const queued =
      typeof this.prisma.$queryRaw === "function"
        ? await this.prisma.$queryRaw<ApprovalActionLog[]>(Prisma.sql`
            SELECT queued.* FROM "ApprovalActionLog" queued
            WHERE queued."action" = 'system_notification'
              AND queued."metadata"->>'kind' = ${KIND}
              AND queued."metadata"->>'event' = 'queued'
              ${intentIds?.length ? Prisma.sql`AND queued."id" IN (${Prisma.join(intentIds)})` : Prisma.empty}
              AND NOT EXISTS (
                SELECT 1 FROM "ApprovalActionLog" receipt
                WHERE receipt."approvalInstanceId" = queued."approvalInstanceId"
                  AND receipt."action" = 'system_notification'
                  AND receipt."metadata"->>'kind' = ${KIND}
                  AND receipt."metadata"->>'intentId' = queued."id"
                  AND receipt."metadata"->>'event' IN ('dispatch_claimed', 'accepted', 'failed', 'unknown', 'cancelled')
              )
            ORDER BY queued."createdAt" ASC, queued."id" ASC
            LIMIT 100
          `)
        : await this.prisma.approvalActionLog.findMany({
            where: {
              action: "system_notification",
              metadata: { path: ["kind"], equals: KIND },
              ...(intentIds?.length ? { id: { in: [...intentIds] } } : {})
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: 100
          });
    for (const intent of queued) {
      const data = metadata(intent.metadata);
      if (data.event !== "queued" || typeof data.recipientId !== "string") continue;
      if (digestEnabled) {
        deferredIntentIds.push(intent.id);
        continue;
      }
      const recipientId: string = data.recipientId;
      const reservation = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${intent.approvalInstanceId} FOR UPDATE`);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalActionLog" WHERE "id" = ${intent.id} FOR UPDATE`);
        const [claimed, terminal] = await Promise.all([
          tx.approvalActionLog.findUnique({ where: { id: eventId(intent.id, "dispatch_claimed") } }),
          tx.approvalActionLog.findUnique({ where: { id: eventId(intent.id, "terminal") } })
        ]);
        if (claimed || terminal) return null;
        const correctionId = typeof data.correctionId === "string" ? data.correctionId : "";
        const correction = correctionId
          ? await tx.actualPurchaseBatchCorrection.findUnique({ where: { id: correctionId }, select: { status: true, batchId: true } })
          : null;
        const user = await tx.user.findUnique({ where: { id: recipientId }, select: { id: true, isActive: true, phone: true } });
        if (!correction || correction.status !== "pending_confirm" || !user?.isActive) {
          await this.appendEvent(tx, intent, "cancelled", data, "更正已处理或收件人已停用");
          return null;
        }
        await this.appendEvent(tx, intent, "dispatch_claimed", data);
        return { phone: user.phone ?? "", data };
      });
      if (!reservation) continue;
      const outcome = await (typeof this.sms.sendForRoute === "function"
        ? this.sms.sendForRoute(reservation.phone, { domain: "procurement", kind: "duty" })
        : this.sms.send(reservation.phone, "实际采购批次", "复核更正")
      ).catch(() => ({ status: "unknown" as const, message: "短信发送结果待确认，请勿重复发送" }));
      await this.appendEvent(this.prisma, intent, outcome.status, reservation.data as Prisma.InputJsonObject, outcome.message);
    }
    return { deferredIntentIds };
  }

  private async appendEvent(
    client: Pick<Prisma.TransactionClient, "approvalActionLog">,
    intent: { id: string; approvalInstanceId: string; actorUserId: string },
    event: "dispatch_claimed" | "accepted" | "failed" | "unknown" | "cancelled",
    data: Prisma.InputJsonObject,
    message?: string
  ) {
    await client.approvalActionLog.createMany({
      skipDuplicates: true,
      data: [
        {
          id: eventId(intent.id, event === "dispatch_claimed" ? event : "terminal"),
          approvalInstanceId: intent.approvalInstanceId,
          actorUserId: intent.actorUserId,
          action: "system_notification",
          metadata: { ...data, kind: KIND, intentId: intent.id, event, ...(message ? { message } : {}) }
        }
      ]
    });
  }
}
