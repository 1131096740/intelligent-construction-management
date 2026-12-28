import { ConflictException } from "@nestjs/common";
import type { ApprovalDutySmsIntent } from "./approval-duty-sms-intent";
import {
  inferSmsRouteFromDutyIntent,
  resolveSmsDomainFromBusinessType,
  type ApprovalSmsRoute
} from "./approval-sms-template-routing";
import { Prisma, type AuditLog, type PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { DUTY_NOTIFICATION_OUTBOX_CHANNEL, emitLocalWorkerWake } from "../common/background-worker-runtime";
import type { ApprovalSmsService } from "./approval-sms.service";
import { isDutySmsDigestEnabled, nextDutyDigestWindowAt } from "./duty-digest-schedule";
import type {
  DutyBatchDispatchResult,
  DutyDigestCandidate,
  DutyManualRemindMatch
} from "./duty-notification-outbox-dispatcher";

export const MAX_DUTY_SMS_RETRIES = 3;
export const DUTY_SMS_RETRY_LIMIT_EXCEEDED_MESSAGE =
  "该待办短信重试次数已达上限，请通过页面核对或联系管理员";

export function auditDutyNoticeId(kind: string, ...identity: string[]) {
  return createHash("sha256").update(JSON.stringify([kind, ...identity])).digest("hex");
}

/**
 * Counts prior `return_to_previous` / `reject_previous` transitions on a round so
 * returning to an already-visited node generates a fresh, deterministic dedup key
 * while keeping initial-visit IDs (count === 0) bit-for-bit identical.
 */
export async function approvalRoundReturnEpoch(
  tx: Prisma.TransactionClient,
  roundId: string
): Promise<number> {
  if (typeof tx.approvalActionLog?.count !== "function") return 0;
  return tx.approvalActionLog.count({
    where: {
      approvalInstanceId: roundId,
      action: { in: ["return_to_previous", "reject_previous"] }
    }
  });
}

export function dutyNodeDedupKey(nodeIndex: number | string, returnEpoch: number): string {
  return returnEpoch > 0 ? `${String(nodeIndex)}:r${returnEpoch}` : String(nodeIndex);
}

export type AuditDutySmsMessage = { phone: string; intent: ApprovalDutySmsIntent; smsRoute?: ApprovalSmsRoute };
export type DutyDispatchMessage = AuditDutySmsMessage | { phone: string; intent?: never; smsRoute?: ApprovalSmsRoute };
type PrepareNoticeAudit = (tx: Prisma.TransactionClient, intent: AuditLog, id: string, action: string) => Promise<void>;
export type AuditManualRemindResolver = (intent: AuditLog) => DutyManualRemindMatch | undefined;

export function isImmediateAuditDutyMetadata(
  kind: string,
  data: Prisma.JsonObject | null | undefined
): boolean {
  if (typeof data?.retryOf === "string") return true;
  if (data?.kind === "rejected") return true;
  if (data?.duty === "correction" || data?.phase === "correction" || data?.stage === "correction") {
    return true;
  }
  if (kind === "independent_rejection_duty_notification" && data?.kind !== "duty") {
    return true;
  }
  return false;
}

export function decorateAuditDutyNoticeStatus(
  base: { attemptId: string; status: AuditDutyNoticeStatus["status"]; canRetry: boolean },
  options: { available: boolean; isImmediate: boolean; now?: Date }
): AuditDutyNoticeStatus {
  if (
    options.available &&
    !options.isImmediate &&
    isDutySmsDigestEnabled() &&
    base.status === "queued"
  ) {
    return {
      attemptId: base.attemptId,
      status: "queued",
      canRetry: false,
      deliveryMode: "digest",
      nextDigestAt: nextDutyDigestWindowAt(options.now ?? new Date()).toISOString()
    };
  }
  return {
    attemptId: base.attemptId,
    status: base.status,
    canRetry: options.available && base.status === "failed" && base.canRetry
  };
}

async function resolveDefaultAuditDutyRoute(
  tx: Prisma.TransactionClient,
  kind: string,
  intent: AuditLog
): Promise<ApprovalSmsRoute> {
  const data = intent.metadata as Prisma.JsonObject | null;
  const templateKind = isImmediateAuditDutyMetadata(kind, data)
    ? ("rejected" as const)
    : ("duty" as const);
  if (kind === "approval_transition_duty_notification" && intent.businessId) {
    const round = await tx.approvalInstance.findUnique({
      where: { id: intent.businessId },
      select: { businessType: true }
    });
    return { domain: resolveSmsDomainFromBusinessType(round?.businessType), kind: templateKind };
  }
  return { domain: resolveSmsDomainFromBusinessType(kind), kind: templateKind };
}

async function resolveAuditDutyRoute(
  tx: Prisma.TransactionClient,
  kind: string,
  intent: AuditLog,
  current: DutyDispatchMessage
): Promise<ApprovalSmsRoute> {
  if (current.smsRoute) return current.smsRoute;
  if (current.intent) return inferSmsRouteFromDutyIntent(current.intent);
  return resolveDefaultAuditDutyRoute(tx, kind, intent);
}

export async function dispatchAuditDutyNotices(
  prisma: PrismaClient,
  sms: ApprovalSmsService,
  kind: string,
  lockDuty: (tx: Prisma.TransactionClient, businessId: string, intent: AuditLog) => Promise<boolean | void>,
  currentMessage: (tx: Prisma.TransactionClient, intent: AuditLog) => Promise<DutyDispatchMessage | null>,
  prepareAudit?: PrepareNoticeAudit,
  intentIds?: readonly string[],
  isIntentFrozen?: (intent: AuditLog) => boolean
): Promise<DutyBatchDispatchResult> {
  const deferredIntentIds: string[] = [];
  if (!sms.available()) return { deferredIntentIds };
  if (intentIds && intentIds.length === 0) return { deferredIntentIds };
  const digestEnabled = isDutySmsDigestEnabled();
  const intents = await prisma.$queryRaw<AuditLog[]>(Prisma.sql`
    SELECT queued.* FROM "AuditLog" queued
    WHERE queued."businessType" = ${kind} AND queued."action" = 'queued'
      ${intentIds?.length ? Prisma.sql`AND queued."id" IN (${Prisma.join(intentIds)})` : Prisma.empty}
      AND NOT EXISTS (SELECT 1 FROM "AuditLog" outcome
        WHERE outcome."businessType" = ${kind} AND outcome."metadata"->>'intentId' = queued."id")
    ORDER BY queued."createdAt", queued."id" LIMIT 100
  `);
  for (const intent of intents) {
    const businessId = intent.businessId;
    if (!businessId) continue;
    if (isIntentFrozen?.(intent)) {
      deferredIntentIds.push(intent.id);
      continue;
    }
    const meta = intent.metadata as Prisma.JsonObject | null;
    const isMetaImmediate = isImmediateAuditDutyMetadata(kind, meta);
    const needsDynamicKindCheck =
      digestEnabled &&
      !isMetaImmediate &&
      kind === "registered_fund_transfer_duty_notification" &&
      meta?.phase !== "duty";
    if (digestEnabled && !isMetaImmediate && !needsDynamicKindCheck) {
      deferredIntentIds.push(intent.id);
      continue;
    }
    const claimId = auditDutyNoticeId(kind, intent.id, "claim");
    const terminalId = auditDutyNoticeId(kind, intent.id, "terminal");
    const record = async (db: Prisma.TransactionClient, id: string, action: string) => {
      await prepareAudit?.(db, intent, id, action);
      return db.auditLog.createMany({ skipDuplicates: true, data: [{
        id, action, businessType: kind, businessId: intent.businessId,
        actorUserId: intent.actorUserId, metadata: { intentId: intent.id }
      }] });
    };
    const outcome = await prisma.$transaction(async tx => {
      const locked = await lockDuty(tx, businessId, intent);
      const previous = await tx.auditLog.findFirst({ where: { id: { in: [claimId, terminalId] } } });
      if (previous) return { action: "skip" as const };
      const current = locked === false ? null : await currentMessage(tx, intent);
      if (!current) {
        await record(tx, terminalId, "cancelled");
        return { action: "skip" as const };
      }
      const resolvedRoute = await resolveAuditDutyRoute(tx, kind, intent, current);
      if (digestEnabled && resolvedRoute.kind !== "rejected") {
        return { action: "defer" as const };
      }
      const smsRoute = current.smsRoute ?? (current.intent ? undefined : resolvedRoute);
      const claimed = (await record(tx, claimId, "dispatch_claimed")).count === 1;
      return claimed
        ? { action: "send" as const, message: { ...current, ...(smsRoute ? { smsRoute } : {}) } }
        : { action: "skip" as const };
    });
    if (outcome.action === "defer") {
      deferredIntentIds.push(intent.id);
      continue;
    }
    if (outcome.action !== "send") continue;
    const message = outcome.message;
    const result = await (
      message.intent
        ? sms.sendDutyIntent(
            message.phone,
            message.smsRoute && !message.intent.smsRoute ? { ...message.intent, smsRoute: message.smsRoute } : message.intent
          )
        : message.smsRoute && typeof sms.sendForRoute === "function"
          ? sms.sendForRoute(message.phone, message.smsRoute)
          : sms.send(message.phone)
    ).catch(() => ({ status: "unknown" as const }));
    if (prepareAudit) {
      await prisma.$transaction(tx => record(tx, terminalId, result.status));
    } else {
      await record(prisma, terminalId, result.status);
    }
  }
  return { deferredIntentIds };
}

export async function collectAuditDutyDigestCandidates(
  prisma: PrismaClient,
  kind: string,
  lockDuty: (tx: Prisma.TransactionClient, businessId: string, intent: AuditLog) => Promise<boolean | void>,
  currentMessage: (tx: Prisma.TransactionClient, intent: AuditLog) => Promise<DutyDispatchMessage | null>,
  prepareAudit?: PrepareNoticeAudit,
  resolveManualRemindMatch?: AuditManualRemindResolver,
  isIntentFrozen?: (intent: AuditLog) => boolean
): Promise<DutyDigestCandidate[]> {
  const intents = await prisma.$queryRaw<AuditLog[]>(Prisma.sql`
    SELECT queued.* FROM "AuditLog" queued
    WHERE queued."businessType" = ${kind} AND queued."action" = 'queued'
      AND NOT EXISTS (SELECT 1 FROM "AuditLog" outcome
        WHERE outcome."businessType" = ${kind} AND outcome."metadata"->>'intentId' = queued."id")
    ORDER BY queued."createdAt", queued."id" LIMIT 200
  `);
  const candidates: DutyDigestCandidate[] = [];
  for (const intent of intents) {
    const businessId = intent.businessId;
    if (!businessId) continue;
    if (isIntentFrozen?.(intent)) continue;
    const meta = intent.metadata as Prisma.JsonObject | null;
    if (isImmediateAuditDutyMetadata(kind, meta)) continue;
    const recipientId = typeof meta?.recipientId === "string" ? meta.recipientId : null;
    const claimId = auditDutyNoticeId(kind, intent.id, "claim");
    const terminalId = auditDutyNoticeId(kind, intent.id, "terminal");
    const record = async (
      db: Prisma.TransactionClient,
      id: string,
      action: string,
      extra?: Record<string, unknown>
    ) => {
      await prepareAudit?.(db, intent, id, action);
      const metadata = (
        prepareAudit ? { intentId: intent.id } : { intentId: intent.id, ...(extra ?? {}) }
      ) as Prisma.InputJsonObject;
      return db.auditLog.createMany({
        skipDuplicates: true,
        data: [
          {
            id,
            action,
            businessType: kind,
            businessId: intent.businessId,
            actorUserId: intent.actorUserId,
            metadata
          }
        ]
      });
    };
    const evaluated = await prisma.$transaction(async tx => {
      const locked = await lockDuty(tx, businessId, intent);
      const previous = await tx.auditLog.findFirst({ where: { id: { in: [claimId, terminalId] } } });
      if (previous) return null;
      const current = locked === false ? null : await currentMessage(tx, intent);
      if (!current || !recipientId) {
        await record(tx, terminalId, "cancelled", { reason: "no_longer_pending" });
        return null;
      }
      const route = await resolveAuditDutyRoute(tx, kind, intent, current);
      if (route.kind === "rejected") return null;
      return { phone: current.phone, domain: route.domain, recipientId };
    });
    if (!evaluated) continue;
    const manualRemindMatch = resolveManualRemindMatch?.(intent);
    candidates.push({
      key: `AuditLog:${kind}:${intent.id}`,
      sourceTable: "AuditLog",
      noticeKind: kind,
      intentId: intent.id,
      recipientId: evaluated.recipientId,
      phone: evaluated.phone,
      domain: evaluated.domain,
      createdAt: intent.createdAt,
      ...(manualRemindMatch ? { manualRemindMatch } : {}),
      finalize: async (outcome, extra) => {
        if (outcome === "cancelled") {
          if (prepareAudit) {
            await prisma.$transaction(async tx => {
              await lockDuty(tx, businessId, intent);
              const previous = await tx.auditLog.findFirst({ where: { id: { in: [claimId, terminalId] } } });
              if (previous) return;
              await record(tx, terminalId, "cancelled");
            });
          } else {
            await record(prisma, terminalId, "cancelled", extra?.reason ? { reason: extra.reason } : undefined);
          }
          return;
        }
        const metaExtra = extra?.digestId ? { digestId: extra.digestId } : undefined;
        if (prepareAudit) {
          const shouldWriteTerminal = await prisma.$transaction(async tx => {
            await lockDuty(tx, businessId, intent);
            const existingTerminal = await tx.auditLog.findFirst({ where: { id: { in: [terminalId] } } });
            if (existingTerminal) return false;
            const existingClaim = await tx.auditLog.findFirst({ where: { id: { in: [claimId] } } });
            if (!existingClaim) {
              await record(tx, claimId, "dispatch_claimed");
            }
            return true;
          });
          if (!shouldWriteTerminal) return;
          await prisma.$transaction(async tx => {
            await lockDuty(tx, businessId, intent);
            const existingTerminal = await tx.auditLog.findFirst({ where: { id: { in: [terminalId] } } });
            if (existingTerminal) return;
            await record(tx, terminalId, outcome);
          });
          return;
        }
        await prisma.$transaction(async tx => {
          await record(tx, claimId, "dispatch_claimed", metaExtra);
          await record(tx, terminalId, outcome, metaExtra);
        });
      }
    });
  }
  return candidates;
}

type NoticeAccess = {
  prisma: PrismaClient;
  sms: Pick<ApprovalSmsService, "available">;
  kind: string;
  lockDuty: (tx: Prisma.TransactionClient, businessId: string) => Promise<void>;
  currentMessage: (tx: Prisma.TransactionClient, intent: AuditLog) => Promise<DutyDispatchMessage | null>;
  prepareAudit?: PrepareNoticeAudit;
  canAccess?: (tx: Prisma.TransactionClient, intent: AuditLog) => Promise<boolean>;
  scope?: Readonly<Record<string, string | number>>;
};

export type AuditDutyNoticeStatus = {
  attemptId: string;
  status: "queued" | "failed" | "unknown" | "accepted" | "cancelled";
  canRetry: boolean;
  deliveryMode?: "digest" | "immediate";
  nextDigestAt?: string | null;
};

async function currentAuditDutyAttempt(tx: Prisma.TransactionClient, access: NoticeAccess, businessId: string, actorId: string) {
  const {kind, scope} = access;
  const rows = await tx.$queryRaw<AuditLog[]>(Prisma.sql`
    SELECT queued.* FROM "AuditLog" queued
    WHERE queued."businessType" = ${kind} AND queued."businessId" = ${businessId}
      AND queued."action" = 'queued' AND queued."metadata"->>'recipientId' = ${actorId}
      ${scope ? Prisma.sql`AND queued."metadata" @> ${JSON.stringify(scope)}::jsonb` : Prisma.empty}
      AND NOT EXISTS (SELECT 1 FROM "AuditLog" retry
        WHERE retry."businessType" = queued."businessType" AND retry."businessId" = queued."businessId"
          AND retry."action" = 'queued' AND retry."metadata"->>'retryOf' = queued."id")
    ORDER BY queued."createdAt" DESC, queued."id" DESC LIMIT 1
  `);
  return rows[0];
}

async function countAuditDutyRetries(
  tx: Prisma.TransactionClient,
  kind: string,
  businessId: string,
  attempt: AuditLog
): Promise<number> {
  const seen = new Set<string>([attempt.id]);
  let retries = 0;
  let cursor: AuditLog | null = attempt;
  while (cursor && retries <= MAX_DUTY_SMS_RETRIES) {
    const retryOf: unknown = (cursor.metadata as Prisma.JsonObject | null)?.retryOf;
    if (typeof retryOf !== "string" || !retryOf || seen.has(retryOf)) break;
    seen.add(retryOf);
    retries += 1;
    if (retries > MAX_DUTY_SMS_RETRIES || typeof tx.auditLog?.findUnique !== "function") break;
    cursor = await tx.auditLog.findUnique({ where: { id: retryOf } });
    if (
      !cursor ||
      cursor.businessType !== kind ||
      cursor.businessId !== businessId ||
      cursor.action !== "queued"
    ) {
      break;
    }
  }
  return retries;
}

async function readAuditDutyStatus(tx: Prisma.TransactionClient, kind: string, attempt: AuditLog, available: boolean): Promise<AuditDutyNoticeStatus> {
  const terminalId = auditDutyNoticeId(kind, attempt.id, "terminal");
  const claimId = auditDutyNoticeId(kind, attempt.id, "claim");
  const events = await tx.auditLog.findMany({ where: { id: { in: [terminalId, claimId] } }, select: { id: true, action: true } });
  const outcome = events.find(event => event.id === terminalId)?.action;
  const status = outcome === "failed" || outcome === "unknown" || outcome === "accepted" || outcome === "cancelled"
    ? outcome : events.length ? "unknown" : "queued";
  const retryCount = status === "failed" && available
    ? await countAuditDutyRetries(tx, kind, attempt.businessId ?? "", attempt)
    : 0;
  const isImmediate = isImmediateAuditDutyMetadata(kind, attempt.metadata as Prisma.JsonObject | null);
  return decorateAuditDutyNoticeStatus(
    { attemptId: attempt.id, status, canRetry: available && status === "failed" && retryCount < MAX_DUTY_SMS_RETRIES },
    { available, isImmediate }
  );
}

function canAccessNotice(access: NoticeAccess, tx: Prisma.TransactionClient, intent: AuditLog) {
  return access.canAccess ? access.canAccess(tx,intent) : access.currentMessage(tx,intent);
}

export function auditDutyNoticeStatus(access: NoticeAccess, businessId: string, actorId: string) {
  return access.prisma.$transaction(async tx => {
    const attempt = await currentAuditDutyAttempt(tx, access, businessId, actorId);
    return attempt && await canAccessNotice(access, tx, attempt)
      ? readAuditDutyStatus(tx, access.kind, attempt, access.sms.available()) : null;
  });
}

export async function retryFailedAuditDutyNotice(access: NoticeAccess, businessId: string, actorId: string, expectedAttempt: string) {
  const result = await access.prisma.$transaction(async tx => {
    await access.lockDuty(tx, businessId);
    const attempt = await currentAuditDutyAttempt(tx, access, businessId, actorId);
    if (!attempt || !await canAccessNotice(access, tx, attempt)) {
      throw new ConflictException("当前待办或短信记录已变化，请刷新");
    }
    const status = await readAuditDutyStatus(tx, access.kind, attempt, access.sms.available());
    if (status.attemptId !== expectedAttempt) {
      const replay = await tx.auditLog.findUnique({ where: { id: auditDutyNoticeId(access.kind, expectedAttempt, "retry") } });
      const replayMetadata = replay?.metadata as Prisma.JsonObject | null | undefined;
      if (replay?.businessType === access.kind && replay.businessId === businessId && replayMetadata?.recipientId === actorId &&
          (!access.scope || Object.entries(access.scope).every(([key,value]) => replayMetadata[key] === value))) {
        return { status, enqueued: false };
      }
      throw new ConflictException("短信记录已更新，请刷新后重试");
    }
    if (status.status !== "failed" || !access.sms.available()) {
      throw new ConflictException("仅确认发送失败的短信可以重试");
    }
    if (!status.canRetry) throw new ConflictException(DUTY_SMS_RETRY_LIMIT_EXCEEDED_MESSAGE);
    const attemptId = auditDutyNoticeId(access.kind, expectedAttempt, "retry");
    await access.prepareAudit?.(tx, attempt, attemptId, "queued");
    const inserted = await tx.auditLog.createMany({ skipDuplicates: true, data: [{
      id: attemptId, action: "queued", businessType: access.kind, businessId, actorUserId: actorId,
      metadata: { ...attempt.metadata as Prisma.InputJsonObject, retryOf: expectedAttempt }
    }] });
    return { status: { attemptId, status: "queued", canRetry: false } as const, enqueued: inserted.count === 1 };
  });
  if (result.enqueued) {
    emitLocalWorkerWake(DUTY_NOTIFICATION_OUTBOX_CHANNEL, access.kind);
  }
  return result;
}
