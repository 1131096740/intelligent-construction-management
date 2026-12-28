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
import { ApprovalProgressService } from "./approval-progress.service";
import { ApprovalSmsService } from "./approval-sms.service";
import { auditDutyNoticeId } from "./audit-duty-notification-delivery";
import { isDutySmsDigestEnabled } from "./duty-digest-schedule";
import { IndependentApprovalProgressService } from "./independent-approval-progress.service";
import { loadEffectiveProjectApprovalAssignments } from "./project-approval-assignments";

export const OVERDUE_DAILY_DIGEST_KIND = "overdue_duty_sms_daily_digest";
export const OVERDUE_TIER_CONSUMED_KIND = "overdue_duty_sms_tier_consumed";

const DEFAULT_THRESHOLDS_HOURS = [24, 72, 144] as const;
const DEFAULT_SEND_HOUR = 9;
const DEFAULT_SEND_MINUTE = 30;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
export const OVERDUE_SWEEP_BASE_INTERVAL_MS = 15 * 60_000;
export const OVERDUE_SWEEP_MAX_IDLE_INTERVAL_MS = 30 * 60_000;
export const OVERDUE_SWEEP_STARTUP_JITTER_MS = 15_000;

export function parseOverdueSweepIntervalMs(raw: string | undefined): number {
  const parsed = Number(raw?.trim());
  if (!Number.isFinite(parsed) || parsed < 60_000) return OVERDUE_SWEEP_BASE_INTERVAL_MS;
  return Math.min(OVERDUE_SWEEP_MAX_IDLE_INTERVAL_MS, Math.floor(parsed));
}

export function msUntilNextOverdueSendWindow(
  now: Date,
  window: { hour: number; minute: number }
): number {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const targetShifted = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
    window.hour,
    window.minute,
    0,
    0
  );
  const diff = targetShifted - shifted.getTime();
  if (diff > 0) return diff;
  return 24 * 60 * 60_000 + diff;
}

export interface OverdueDutyCandidate {
  dutyKey: string;
  enteredAt: Date;
  recipientIds: string[];
}

export function parseOverdueThresholdsHours(raw: string | undefined): number[] {
  if (!raw?.trim()) return [...DEFAULT_THRESHOLDS_HOURS];
  const parsed = raw
    .split(",")
    .map(part => Number(part.trim()))
    .filter(hours => Number.isFinite(hours) && hours > 0);
  if (!parsed.length) return [...DEFAULT_THRESHOLDS_HOURS];
  return [...new Set(parsed)].sort((a, b) => a - b);
}

export function parseOverdueSendWindow(raw: string | undefined): { hour: number; minute: number } {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(raw?.trim() ?? "");
  if (!match) return { hour: DEFAULT_SEND_HOUR, minute: DEFAULT_SEND_MINUTE };
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function shanghaiClock(now: Date): { date: string; hour: number; minute: number } {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return {
    date: `${year}-${month}-${day}`,
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes()
  };
}

export function isAtOrAfterSendWindow(
  clock: { hour: number; minute: number },
  window: { hour: number; minute: number }
): boolean {
  return clock.hour > window.hour || (clock.hour === window.hour && clock.minute >= window.minute);
}

export function highestReachedOverdueTier(elapsedMs: number, thresholdsHours: readonly number[]): number {
  const elapsedHours = elapsedMs / 3_600_000;
  let tier = 0;
  for (let index = 0; index < thresholdsHours.length; index++) {
    if (elapsedHours >= thresholdsHours[index]) tier = index + 1;
  }
  return tier;
}

@Injectable()
export class OverdueDutySmsService implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown {
  private loop?: ManagedBackgroundLoop;
  private running = false;
  private readonly logger = new Logger(OverdueDutySmsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sms: ApprovalSmsService,
    private readonly progress: ApprovalProgressService,
    @Optional() private readonly independent?: IndependentApprovalProgressService,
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
    if (process.env.APPROVAL_SMS_OVERDUE_ENABLED === "false") return false;
    if (this.isAllWriteFrozen()) return false;
    return this.sms.available();
  }

  onModuleInit() {
    // When twice-daily digest mode is enabled (default), overdue reminders are
    // consolidated into DutyDigestSmsService at weekday 09:30 so each user receives
    // at most 1 SMS per window. Only run the standalone overdue loop if digest mode
    // is explicitly disabled via APPROVAL_SMS_DIGEST_ENABLED=false.
    if (isDutySmsDigestEnabled()) return;
    if (!shouldRunBackgroundWorkers() || !this.enabled()) return;
    if (this.loop?.isActive()) return;
    const baseIntervalMs = parseOverdueSweepIntervalMs(process.env.APPROVAL_SMS_OVERDUE_SWEEP_INTERVAL_MS);
    const maxIdleIntervalMs = Math.max(baseIntervalMs, OVERDUE_SWEEP_MAX_IDLE_INTERVAL_MS);
    this.loop = new ManagedBackgroundLoop({
      name: "OverdueDutySmsService",
      baseIntervalMs,
      maxIdleIntervalMs,
      activeIntervalMs: baseIntervalMs,
      backoffFactor: 2,
      initialDelayMs: 0,
      startupJitterMs: OVERDUE_SWEEP_STARTUP_JITTER_MS,
      tick: async () => {
        const result = await this.runDueSweep();
        return result.sentCount > 0;
      },
      computeNextDelayMs: ({ defaultDelayMs }) => {
        const now = new Date();
        const window = parseOverdueSendWindow(process.env.APPROVAL_SMS_OVERDUE_SEND_HOUR_MINUTE);
        if (!isAtOrAfterSendWindow(shanghaiClock(now), window)) {
          return Math.min(maxIdleIntervalMs, Math.max(60_000, msUntilNextOverdueSendWindow(now, window)));
        }
        return defaultDelayMs;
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

  async collectUnconsumedOverdueByRecipient(
    now: Date = new Date()
  ): Promise<Map<string, Array<{ dutyKey: string; tierIndex: number }>>> {
    if (!this.enabled()) return new Map();
    const thresholds = parseOverdueThresholdsHours(process.env.APPROVAL_SMS_OVERDUE_THRESHOLDS_HOURS);
    const minElapsedMs = thresholds[0] * 3_600_000;
    const candidates = await this.collectCandidates(minElapsedMs, now);
    if (!candidates.length) return new Map();

    const candidateEntries: Array<{ dutyKey: string; recipientId: string; tierIndex: number; consumedId: string }> = [];
    for (const candidate of candidates) {
      const tierIndex = highestReachedOverdueTier(now.getTime() - candidate.enteredAt.getTime(), thresholds);
      if (tierIndex <= 0) continue;
      for (const recipientId of new Set(candidate.recipientIds)) {
        if (!recipientId) continue;
        candidateEntries.push({
          dutyKey: candidate.dutyKey,
          recipientId,
          tierIndex,
          consumedId: auditDutyNoticeId(OVERDUE_TIER_CONSUMED_KIND, candidate.dutyKey, recipientId, String(tierIndex))
        });
      }
    }
    if (!candidateEntries.length) return new Map();

    const existingConsumed = await this.prisma.auditLog.findMany({
      where: { id: { in: candidateEntries.map(entry => entry.consumedId) } },
      select: { id: true }
    });
    const consumedSet = new Set(existingConsumed.map(row => row.id));

    const byRecipient = new Map<string, Array<{ dutyKey: string; tierIndex: number }>>();
    for (const entry of candidateEntries) {
      if (consumedSet.has(entry.consumedId)) continue;
      const list = byRecipient.get(entry.recipientId) ?? [];
      list.push({ dutyKey: entry.dutyKey, tierIndex: entry.tierIndex });
      byRecipient.set(entry.recipientId, list);
    }
    return byRecipient;
  }

  async consumeOverdueTiers(
    date: string,
    recipientId: string,
    duties: readonly { dutyKey: string; tierIndex: number }[],
    outcomeStatus: "accepted" | "unknown",
    digestId: string
  ): Promise<void> {
    const tierRows: Prisma.AuditLogCreateManyInput[] = [];
    for (const duty of duties) {
      for (let tier = 1; tier <= duty.tierIndex; tier++) {
        tierRows.push({
          id: auditDutyNoticeId(OVERDUE_TIER_CONSUMED_KIND, duty.dutyKey, recipientId, String(tier)),
          action: outcomeStatus,
          businessType: OVERDUE_TIER_CONSUMED_KIND,
          businessId: duty.dutyKey,
          actorUserId: recipientId,
          metadata: {
            date,
            recipientId,
            dutyKey: duty.dutyKey,
            tierIndex: tier,
            digestId
          }
        });
      }
    }
    if (tierRows.length) {
      await this.prisma.auditLog.createMany({ skipDuplicates: true, data: tierRows });
    }
  }

  async runDueSweep(now: Date = new Date()): Promise<{
    skipped: boolean;
    date: string;
    sentCount: number;
    recipientOutcomes: Array<{ recipientId: string; status: string; dutyCount: number }>;
  }> {
    const clock = shanghaiClock(now);
    const window = parseOverdueSendWindow(process.env.APPROVAL_SMS_OVERDUE_SEND_HOUR_MINUTE);
    if (!this.enabled() || !isAtOrAfterSendWindow(clock, window) || this.running) {
      return { skipped: true, date: clock.date, sentCount: 0, recipientOutcomes: [] };
    }
    this.running = true;
    try {
      const byRecipient = await this.collectUnconsumedOverdueByRecipient(now);
      if (!byRecipient.size) {
        return { skipped: false, date: clock.date, sentCount: 0, recipientOutcomes: [] };
      }

      const recipientOutcomes: Array<{ recipientId: string; status: string; dutyCount: number }> = [];
      let sentCount = 0;

      for (const [recipientId, duties] of byRecipient.entries()) {
        const claimId = auditDutyNoticeId(OVERDUE_DAILY_DIGEST_KIND, clock.date, recipientId, "claim");
        const terminalId = auditDutyNoticeId(OVERDUE_DAILY_DIGEST_KIND, clock.date, recipientId, "terminal");
        const lockKey = `${OVERDUE_DAILY_DIGEST_KIND}:${clock.date}:${recipientId}`;

        const claimedPhone = await this.prisma.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
          const prior = await tx.auditLog.findFirst({ where: { id: { in: [claimId, terminalId] } }, select: { id: true } });
          if (prior) return null;
          const user = await tx.user.findUnique({ where: { id: recipientId }, select: { isActive: true, phone: true } });
          if (!user?.isActive || !user.phone?.trim()) return null;
          const inserted = await tx.auditLog.createMany({
            skipDuplicates: true,
            data: [
              {
                id: claimId,
                action: "dispatch_claimed",
                businessType: OVERDUE_DAILY_DIGEST_KIND,
                businessId: `${clock.date}:${recipientId}`,
                actorUserId: recipientId,
                metadata: {
                  date: clock.date,
                  recipientId,
                  dutyCount: duties.length,
                  duties: duties.slice(0, 50)
                }
              }
            ]
          });
          return inserted.count === 1 ? user.phone : null;
        });

        if (!claimedPhone) continue;

        const outcome = await (typeof this.sms.sendOverdue === "function"
          ? this.sms.sendOverdue(claimedPhone)
          : this.sms.send(claimedPhone, "超期待办提醒")
        ).catch(() => ({ status: "unknown" as const, message: "短信发送结果待确认，请勿重复发送" }));

        await this.prisma.auditLog.createMany({
          skipDuplicates: true,
          data: [
            {
              id: terminalId,
              action: outcome.status,
              businessType: OVERDUE_DAILY_DIGEST_KIND,
              businessId: `${clock.date}:${recipientId}`,
              actorUserId: recipientId,
              metadata: {
                date: clock.date,
                recipientId,
                claimId,
                dutyCount: duties.length
              }
            }
          ]
        });

        // Consume reached tiers (and all lower tiers) on accepted or unknown (never auto-resend unknown).
        if (outcome.status === "accepted" || outcome.status === "unknown") {
          await this.consumeOverdueTiers(clock.date, recipientId, duties, outcome.status, terminalId);
          sentCount++;
        }

        recipientOutcomes.push({ recipientId, status: outcome.status, dutyCount: duties.length });
      }

      return { skipped: false, date: clock.date, sentCount, recipientOutcomes };
    } catch (error) {
      const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code : error instanceof Error ? error.name : "unknown";
      this.logger.warn(`超期待办自动催办短信扫描暂未完成（${code}），稍后将在窗口内重新检查`);
      return { skipped: false, date: clock.date, sentCount: 0, recipientOutcomes: [] };
    } finally {
      this.running = false;
    }
  }

  private async collectCandidates(minElapsedMs: number, now: Date): Promise<OverdueDutyCandidate[]> {
    const results: OverdueDutyCandidate[] = [];
    const approvalCandidates = await this.progress.listActiveOverdueCandidates(this.prisma, minElapsedMs, now);
    results.push(...approvalCandidates);

    if (this.independent) {
      const independentCandidates = await this.independent.listActiveOverdueCandidates(this.prisma, minElapsedMs, now);
      // SignedContractSettlement is scanned below with exact submittedAt, revision-scoped dutyKey,
      // and strict project.isActive filtering; exclude independent:signed_contract_settlement:* to avoid double-counting.
      results.push(
        ...independentCandidates.filter(
          candidate => !candidate.dutyKey.startsWith("independent:signed_contract_settlement:")
        )
      );
    }

    const cutoff = new Date(now.getTime() - minElapsedMs);
    const pendingSignedSettlements = await this.prisma.signedContractSettlement.findMany({
      where: { state: "pending_review", submittedAt: { lte: cutoff } },
      select: { id: true, projectId: true, revision: true, submittedAt: true },
      orderBy: { id: "asc" },
      take: 200
    });
    const projectActiveCache = new Map<string, boolean>();
    for (const settlement of pendingSignedSettlements) {
      if (!settlement.submittedAt) continue;
      let isActive = projectActiveCache.get(settlement.projectId);
      if (isActive === undefined) {
        const project = await this.prisma.project.findUnique({
          where: { id: settlement.projectId },
          select: { isActive: true }
        });
        isActive = project?.isActive === true;
        projectActiveCache.set(settlement.projectId, isActive);
      }
      if (!isActive) continue;
      const directors = await loadEffectiveProjectApprovalAssignments(
        this.prisma,
        settlement.projectId,
        ["contract_director"],
        undefined,
        false
      );
      const recipientIds = [...new Set(directors.filter(row => row.userIsActive).map(row => row.userId))];
      if (recipientIds.length) {
        results.push({
          dutyKey: `signed_settlement:${settlement.id}:rev:${settlement.revision}`,
          enteredAt: settlement.submittedAt,
          recipientIds
        });
      }
    }

    return results;
  }
}
