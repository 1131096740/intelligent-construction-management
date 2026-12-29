import {
  Injectable,
  Logger,
  Optional,
  type OnApplicationShutdown,
  type OnModuleDestroy,
  type OnModuleInit
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  ManagedBackgroundLoop,
  shouldRunBackgroundWorkers
} from "../common/background-worker-runtime";
import { PrismaService } from "../database/prisma.service";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import { ApprovalSmsService } from "./approval-sms.service";
import type { ApprovalSmsDomain, ApprovalSmsRoute } from "./approval-sms-template-routing";
import { auditDutyNoticeId } from "./audit-duty-notification-delivery";
import {
  isDutySmsDigestEnabled,
  nextDutyDigestWindowAt,
  resolveActiveDigestWindow,
  shanghaiDateTime,
  type DutyDigestSlot
} from "./duty-digest-schedule";
import {
  getDutyNotificationOutboxDispatcher,
  type DutyDigestCandidate,
  type DutyManualRemindMatch
} from "./duty-notification-outbox-dispatcher";
import { OverdueDutySmsService } from "./overdue-duty-sms.service";

export const DUTY_DIGEST_SMS_WINDOW_KIND = "duty_digest_sms_window";
export const DUTY_DIGEST_SWEEP_BASE_INTERVAL_MS = 60_000;
export const DUTY_DIGEST_SWEEP_MAX_IDLE_INTERVAL_MS = 15 * 60_000;
export const DUTY_DIGEST_SWEEP_STARTUP_JITTER_MS = 10_000;

const INDEPENDENT_REMINDER_BUSINESS_TYPES = [
  "approval_progress_reminder",
  "independent_approval_reminder"
] as const;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Selects the single pure-text template route for one recipient in a digest window (spec 4.4.1):
 * 1. overdue + new duties (morning only) -> overdue_with_new
 * 2. overdue only (morning only)         -> overdue
 * 3. new duties only:
 *    - exactly 1 distinct non-generic domain -> duty(domain)
 *    - 2+ domains or generic only            -> morning_digest / afternoon_digest
 */
export function selectDigestSmsRoute(
  slot: DutyDigestSlot,
  newDutyDomains: readonly ApprovalSmsDomain[],
  hasOverdue: boolean
): ApprovalSmsRoute | null {
  const hasNew = newDutyDomains.length > 0;
  if (!hasOverdue && !hasNew) return null;
  if (hasOverdue && hasNew) {
    return { domain: "generic", kind: "overdue_with_new" };
  }
  if (hasOverdue) {
    return { domain: "generic", kind: "overdue" };
  }
  const uniqueDomains = [...new Set(newDutyDomains)];
  if (uniqueDomains.length === 1 && uniqueDomains[0] !== "generic") {
    return { domain: uniqueDomains[0], kind: "duty" };
  }
  return {
    domain: "generic",
    kind: slot === "morning" ? "morning_digest" : "afternoon_digest"
  };
}

export interface DutyDigestRecipientOutcome {
  recipientId: string;
  status: "accepted" | "failed" | "unknown";
  route: ApprovalSmsRoute;
  newDutyCount: number;
  overdueCount: number;
}

export interface DutyDigestRunResult {
  skipped: boolean;
  date: string;
  slot: DutyDigestSlot | null;
  sentCount: number;
  supersededCount: number;
  recipientOutcomes: DutyDigestRecipientOutcome[];
}

export interface DutyDigestRunOptions {
  /** Optional custom candidate loader for isolated testing. Defaults to the unified outbox dispatcher registry. */
  collectCandidates?: (now: Date) => Promise<readonly DutyDigestCandidate[]>;
}

/**
 * Consolidated weekday 09:30 / 14:30 per-recipient duty SMS digest & morning overdue merger.
 * Guarantees at most 1 SMS per recipient per window via pg_advisory_xact_lock + deterministic AuditLog IDs.
 */
@Injectable()
export class DutyDigestSmsService implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown {
  private loop?: ManagedBackgroundLoop;
  private running = false;
  private readonly logger = new Logger(DutyDigestSmsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sms: ApprovalSmsService,
    @Optional() private readonly overdue?: OverdueDutySmsService,
    @Optional() private readonly writeFreeze: OperationalWriteFreezeService = new OperationalWriteFreezeService()
  ) {}

  private isAllWriteFrozen(): boolean {
    try {
      return typeof this.writeFreeze.isAllFrozen === "function"
        ? this.writeFreeze.isAllFrozen()
        : this.writeFreeze.isFrozen("approval") && this.writeFreeze.isFrozen("payment");
    } catch {
      return true;
    }
  }

  enabled(): boolean {
    if (this.isAllWriteFrozen()) return false;
    return isDutySmsDigestEnabled() && this.sms.available();
  }

  onModuleInit() {
    if (!shouldRunBackgroundWorkers() || !this.enabled()) return;
    if (this.loop?.isActive()) return;
    this.loop = new ManagedBackgroundLoop({
      name: "DutyDigestSmsService",
      baseIntervalMs: DUTY_DIGEST_SWEEP_BASE_INTERVAL_MS,
      maxIdleIntervalMs: DUTY_DIGEST_SWEEP_MAX_IDLE_INTERVAL_MS,
      activeIntervalMs: DUTY_DIGEST_SWEEP_BASE_INTERVAL_MS,
      backoffFactor: 2,
      initialDelayMs: 0,
      startupJitterMs: DUTY_DIGEST_SWEEP_STARTUP_JITTER_MS,
      tick: async () => {
        const result = await this.runDueWindow();
        return result.sentCount > 0;
      },
      computeNextDelayMs: ({ defaultDelayMs }) => {
        const now = new Date();
        if (resolveActiveDigestWindow(now)) {
          return defaultDelayMs;
        }
        const untilNext = nextDutyDigestWindowAt(now).getTime() - now.getTime();
        return Math.min(DUTY_DIGEST_SWEEP_MAX_IDLE_INTERVAL_MS, Math.max(60_000, untilNext));
      }
    });
    this.loop.start();
  }

  onModuleDestroy() {
    const active = this.loop;
    this.loop = undefined;
    if (active) void active.stop();
  }

  onApplicationShutdown() {
    this.onModuleDestroy();
  }

  async runDueWindow(
    now: Date = new Date(),
    options: DutyDigestRunOptions = {}
  ): Promise<DutyDigestRunResult> {
    const dt = shanghaiDateTime(now);
    const activeWindow = resolveActiveDigestWindow(now);
    if (!this.enabled() || !activeWindow || this.running) {
      return {
        skipped: true,
        date: dt.date,
        slot: activeWindow?.slot ?? null,
        sentCount: 0,
        supersededCount: 0,
        recipientOutcomes: []
      };
    }

    this.running = true;
    try {
      const rawCandidates = options.collectCandidates
        ? await options.collectCandidates(now)
        : await getDutyNotificationOutboxDispatcher(this.prisma).collectDigestCandidates(now);

      // Step 1: Exclude new-duty candidates already covered by a manual SMS remind after enqueue.
      const activeNewByRecipient = new Map<string, DutyDigestCandidate[]>();
      let supersededCount = 0;
      for (const candidate of rawCandidates) {
        if (
          candidate.manualRemindMatch &&
          (await this.wasSupersededByManualRemind(
            candidate.manualRemindMatch,
            candidate.recipientId,
            candidate.createdAt,
            now
          ))
        ) {
          try {
            await candidate.finalize("cancelled", { reason: "superseded_by_manual_remind" });
            supersededCount += 1;
          } catch (error) {
            this.logCandidateFinalizeError(candidate, "cancelled", error);
          }
          continue;
        }
        const list = activeNewByRecipient.get(candidate.recipientId) ?? [];
        list.push(candidate);
        activeNewByRecipient.set(candidate.recipientId, list);
      }

      // Step 2: Merge unconsumed overdue duties during the morning slot (09:30) only.
      const overdueByRecipient =
        activeWindow.slot === "morning" && this.overdue
          ? await this.overdue.collectUnconsumedOverdueByRecipient(now)
          : new Map<string, Array<{ dutyKey: string; tierIndex: number }>>();

      const recipientIds = new Set<string>([
        ...activeNewByRecipient.keys(),
        ...overdueByRecipient.keys()
      ]);

      const recipientOutcomes: DutyDigestRecipientOutcome[] = [];
      let sentCount = 0;

      for (const recipientId of recipientIds) {
        const newDuties = activeNewByRecipient.get(recipientId) ?? [];
        const overdueDuties = overdueByRecipient.get(recipientId) ?? [];
        const route = selectDigestSmsRoute(
          activeWindow.slot,
          newDuties.map(item => item.domain),
          overdueDuties.length > 0
        );
        if (!route) continue;

        const claimId = auditDutyNoticeId(
          DUTY_DIGEST_SMS_WINDOW_KIND,
          activeWindow.date,
          activeWindow.slot,
          recipientId,
          "claim"
        );
        const terminalId = auditDutyNoticeId(
          DUTY_DIGEST_SMS_WINDOW_KIND,
          activeWindow.date,
          activeWindow.slot,
          recipientId,
          "terminal"
        );
        const lockKey = `${DUTY_DIGEST_SMS_WINDOW_KIND}:${activeWindow.date}:${activeWindow.slot}:${recipientId}`;

        const claimed = await this.prisma.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
          const prior = await tx.auditLog.findFirst({
            where: { id: { in: [claimId, terminalId] } },
            select: { id: true }
          });
          if (prior) return { state: "already_claimed" as const };
          const user = await tx.user.findUnique({
            where: { id: recipientId },
            select: { isActive: true, phone: true }
          });
          if (!user?.isActive) {
            return { state: "inactive" as const };
          }
          if (!user.phone?.trim()) {
            return { state: "no_phone" as const };
          }
          const inserted = await tx.auditLog.createMany({
            skipDuplicates: true,
            data: [
              {
                id: claimId,
                action: "dispatch_claimed",
                businessType: DUTY_DIGEST_SMS_WINDOW_KIND,
                businessId: `${activeWindow.date}:${activeWindow.slot}:${recipientId}`,
                actorUserId: recipientId,
                metadata: {
                  date: activeWindow.date,
                  slot: activeWindow.slot,
                  recipientId,
                  routeDomain: route.domain,
                  routeKind: route.kind,
                  newDutyCount: newDuties.length,
                  overdueCount: overdueDuties.length
                }
              }
            ]
          });
          return inserted.count === 1
            ? { state: "claimed" as const, phone: user.phone.trim() }
            : { state: "already_claimed" as const };
        });

        if (claimed.state === "inactive") {
          for (const duty of newDuties) {
            try {
              await duty.finalize("cancelled", { reason: "no_longer_pending" });
            } catch (error) {
              this.logCandidateFinalizeError(duty, "cancelled", error);
            }
          }
          continue;
        }
        if (claimed.state !== "claimed") continue;

        const outcome = await this.sms
          .sendForRoute(claimed.phone, route)
          .catch(() => ({
            status: "unknown" as const,
            message: "短信发送结果待确认，请勿重复发送"
          }));

        await this.prisma.auditLog.createMany({
          skipDuplicates: true,
          data: [
            {
              id: terminalId,
              action: outcome.status,
              businessType: DUTY_DIGEST_SMS_WINDOW_KIND,
              businessId: `${activeWindow.date}:${activeWindow.slot}:${recipientId}`,
              actorUserId: recipientId,
              metadata: {
                date: activeWindow.date,
                slot: activeWindow.slot,
                recipientId,
                claimId,
                routeDomain: route.domain,
                routeKind: route.kind,
                newDutyCount: newDuties.length,
                overdueCount: overdueDuties.length
              }
            }
          ]
        });

        if (outcome.status === "accepted" || outcome.status === "unknown") {
          for (const duty of newDuties) {
            try {
              await duty.finalize(outcome.status, { digestId: terminalId });
            } catch (error) {
              this.logCandidateFinalizeError(duty, outcome.status, error);
            }
          }
          if (overdueDuties.length > 0 && this.overdue) {
            await this.overdue.consumeOverdueTiers(
              activeWindow.date,
              recipientId,
              overdueDuties,
              outcome.status,
              terminalId
            );
          }
          sentCount += 1;
        }

        recipientOutcomes.push({
          recipientId,
          status: outcome.status,
          route,
          newDutyCount: newDuties.length,
          overdueCount: overdueDuties.length
        });
      }

      return {
        skipped: false,
        date: activeWindow.date,
        slot: activeWindow.slot,
        sentCount,
        supersededCount,
        recipientOutcomes
      };
    } catch (error) {
      const code =
        error instanceof Prisma.PrismaClientKnownRequestError
          ? error.code
          : error instanceof Error
            ? error.name
            : "unknown";
      this.logger.warn(`待办短信定时汇总扫描暂未完成（${code}），稍后将在窗口内重新检查`);
      return {
        skipped: false,
        date: activeWindow.date,
        slot: activeWindow.slot,
        sentCount: 0,
        supersededCount: 0,
        recipientOutcomes: []
      };
    } finally {
      this.running = false;
    }
  }

  private logCandidateFinalizeError(
    candidate: DutyDigestCandidate,
    outcome: "accepted" | "unknown" | "cancelled",
    error: unknown
  ) {
    const code =
      error instanceof Prisma.PrismaClientKnownRequestError
        ? error.code
        : error instanceof Error
          ? error.name
          : "unknown";
    this.logger.warn(
      `待办短信定时汇总单条回写未完成（noticeKind=${candidate.noticeKind}, intentId=${candidate.intentId}, outcome=${outcome}, code=${code}），已隔离并继续处理其余待办`
    );
  }

  private async wasSupersededByManualRemind(
    match: DutyManualRemindMatch,
    recipientId: string,
    enqueuedAt: Date,
    now: Date
  ): Promise<boolean> {
    if (match.kind === "approval_instance") {
      if (typeof this.prisma.approvalActionLog?.findMany !== "function") return false;
      const remindLogs = await this.prisma.approvalActionLog.findMany({
        where: {
          approvalInstanceId: match.approvalInstanceId,
          action: "remind",
          createdAt: { gte: enqueuedAt, lte: now }
        },
        select: { id: true, metadata: true, createdAt: true }
      });
      if (!remindLogs.length) return false;
      const requestsById = new Map<string, Record<string, unknown>>();
      for (const row of remindLogs) {
        const meta = object(row.metadata);
        if (meta.kind === "sms_request") {
          requestsById.set(row.id, meta);
        }
      }
      const missingRequestIds: string[] = [];
      const recipientResults: Array<{ requestId: string }> = [];
      for (const row of remindLogs) {
        const meta = object(row.metadata);
        if (
          meta.kind === "sms_recipient_result" &&
          meta.userId === recipientId &&
          (meta.status === "accepted" || meta.status === "unknown") &&
          typeof meta.requestId === "string"
        ) {
          recipientResults.push({ requestId: meta.requestId });
          if (!requestsById.has(meta.requestId)) {
            missingRequestIds.push(meta.requestId);
          }
        }
      }
      if (!recipientResults.length) return false;
      if (missingRequestIds.length > 0) {
        const earlierRequests = await this.prisma.approvalActionLog.findMany({
          where: { id: { in: [...new Set(missingRequestIds)] } },
          select: { id: true, metadata: true }
        });
        for (const req of earlierRequests) {
          requestsById.set(req.id, object(req.metadata));
        }
      }
      for (const { requestId } of recipientResults) {
        const reqMeta = requestsById.get(requestId);
        if (!reqMeta) continue;
        if (match.nodeIndex === undefined) return true;
        const perRecipient = object(reqMeta.reimbursementDutiesByRecipient)[recipientId];
        if (Array.isArray(perRecipient)) {
          if (perRecipient.includes(match.nodeIndex)) return true;
          continue;
        }
        if (Array.isArray(reqMeta.dutyIndexes)) {
          if (reqMeta.dutyIndexes.includes(match.nodeIndex)) return true;
          continue;
        }
        if (reqMeta.currentNodeIndex === match.nodeIndex) return true;
      }
      return false;
    }

    // Independent review manual reminder lookup
    if (typeof this.prisma.auditLog?.findMany !== "function") return false;
    const targetIds = match.alternateIndependentIds?.length
      ? [match.independentId, ...match.alternateIndependentIds]
      : null;
    const logs = await this.prisma.auditLog.findMany({
      where: {
        businessType: { in: [...INDEPENDENT_REMINDER_BUSINESS_TYPES] },
        businessId: targetIds ? { in: targetIds } : match.independentId,
        action: {
          in: [
            "approval_progress.sms_request",
            "approval_progress.sms_recipient_result",
            "request",
            "recipient_result"
          ]
        },
        createdAt: { gte: enqueuedAt, lte: now }
      },
      select: { id: true, action: true, metadata: true }
    });
    if (!logs.length) return false;
    const requestsById = new Map<string, Record<string, unknown>>();
    for (const row of logs) {
      if (row.action === "approval_progress.sms_request" || row.action === "request") {
        requestsById.set(row.id, object(row.metadata));
      }
    }
    const recipientResults: Array<{ requestId?: string }> = [];
    const missingRequestIds: string[] = [];
    for (const row of logs) {
      if (
        row.action !== "approval_progress.sms_recipient_result" &&
        row.action !== "recipient_result"
      ) {
        continue;
      }
      const meta = object(row.metadata);
      if (
        meta.userId === recipientId &&
        (meta.status === "accepted" || meta.status === "unknown")
      ) {
        const requestId = typeof meta.requestId === "string" ? meta.requestId : undefined;
        recipientResults.push({ requestId });
        if (requestId && !requestsById.has(requestId)) {
          missingRequestIds.push(requestId);
        }
      }
    }
    if (!recipientResults.length) return false;
    if (missingRequestIds.length > 0) {
      const earlier = await this.prisma.auditLog.findMany({
        where: { id: { in: [...new Set(missingRequestIds)] } },
        select: { id: true, metadata: true }
      });
      for (const req of earlier) {
        requestsById.set(req.id, object(req.metadata));
      }
    }
    for (const { requestId } of recipientResults) {
      if (match.nodeIndex === undefined) return true;
      if (!requestId) continue;
      const reqMeta = requestsById.get(requestId);
      if (reqMeta && reqMeta.currentNodeIndex === match.nodeIndex) return true;
    }
    return false;
  }
}
