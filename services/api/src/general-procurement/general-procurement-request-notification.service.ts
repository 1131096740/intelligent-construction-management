import { generalProcurementDutySmsIntent } from "./general-procurement-request-facts";
import { ConflictException, Injectable } from "@nestjs/common";
import { Prisma, type GeneralProcurement, type ApprovalInstance, type ApprovalActionLog } from "@prisma/client";
import { createHash } from "node:crypto";
import {
  approvalRoundReturnEpoch,
  decorateAuditDutyNoticeStatus,
  DUTY_SMS_RETRY_LIMIT_EXCEEDED_MESSAGE,
  MAX_DUTY_SMS_RETRIES,
  type AuditDutyNoticeStatus
} from "../approval/audit-duty-notification-delivery";
import { isDutySmsDigestEnabled } from "../approval/duty-digest-schedule";
import type { DutyBatchDispatchResult, DutyDigestCandidate } from "../approval/duty-notification-outbox-dispatcher";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { DutyNotificationPollingBase } from "../approval/duty-notification-polling.base";
import { PrismaService } from "../database/prisma.service";
import type { OperationalWriteModule } from "../operational-write-freeze/operational-write-freeze.registry";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { activeApprovalNodeIndexes } from "../approval/parallel-approval-protocol";
import {
  GENERAL_REQUEST_DUTY_RESOURCE,
  generalRequestActor,
  generalRequestDutyId,
  generalRequestDutyIdentity
} from "./general-procurement-request-access";

export const GENERAL_REQUEST_NOTIFICATION_KIND = "general_request_duty_notification_v2";
const KIND = GENERAL_REQUEST_NOTIFICATION_KIND;
const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const retryId = (attemptId: string) => digest(KIND, attemptId, "retry");
const object = (value: unknown): Prisma.InputJsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as Prisma.InputJsonObject : {};

/** Task 20 outbox only. Reservation commits before SMS; crash or unknown outcome is never auto-resent. */
@Injectable()
export class GeneralProcurementRequestNotificationService extends DutyNotificationPollingBase {
  private busy = false;
  private roundCursor?: string;

  constructor(
    prisma: PrismaService,
    sms: ApprovalSmsService,
    private readonly visibility: ProjectVisibilityService
  ) {
    super(prisma, sms);
  }

  protected override get dutyNoticeKinds(): readonly string[] {
    return [KIND];
  }

  protected override get writeFreezeModules(): readonly OperationalWriteModule[] {
    return ["procurement"];
  }

  protected async runPollingTick(): Promise<void> {
    if (this.isWriteFrozen()) return;
    try {
      await this.reconcilePending();
    } catch {
      this.logger.warn("综合采购通知暂未完成，持久记录保留待核对");
    }
  }

  protected override dispatchOutboxBatch(_kind: string, intentIds: readonly string[]): Promise<DutyBatchDispatchResult> {
    if (this.isWriteFrozen()) return Promise.resolve({ deferredIntentIds: [...intentIds] });
    return this.dispatchQueuedInternal(undefined, intentIds);
  }

  protected override async collectDigestCandidates(): Promise<readonly DutyDigestCandidate[]> {
    if (this.isWriteFrozen()) return [];
    const events = await this.prisma.$queryRaw<ApprovalActionLog[]>(Prisma.sql`
      SELECT queued.* FROM "ApprovalActionLog" queued
      WHERE queued."action" = 'system_notification' AND queued."metadata"->>'kind' = ${KIND}
        AND queued."metadata"->>'event' = 'queued'
        AND NOT EXISTS (SELECT 1 FROM "ApprovalActionLog" receipt
          WHERE receipt."action" = 'system_notification' AND receipt."metadata"->>'kind' = ${KIND}
            AND receipt."metadata"->>'intentId' = queued."id"
            AND receipt."metadata"->>'event' IN ('dispatch_claimed','accepted','failed','unknown','cancelled'))
      ORDER BY queued."createdAt", queued."id" LIMIT 200
    `);
    const candidates: DutyDigestCandidate[] = [];
    for (const intent of events) {
      const data = object(intent.metadata);
      if (data.event !== "queued" || data.stage === "correction") continue;
      const recipientId = typeof data.recipientId === "string" ? data.recipientId : null;
      const evaluated = await this.prisma.$transaction(async tx => {
        const round = await tx.approvalInstance.findUnique({ where: { id: intent.approvalInstanceId } });
        if (!round) return null;
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${round.businessId} FOR UPDATE`);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalActionLog" WHERE "id" = ${intent.id} FOR UPDATE`);
        const [row, fresh, claim, terminal] = await Promise.all([
          tx.generalProcurement.findUnique({ where: { id: round.businessId } }), tx.approvalInstance.findUnique({ where: { id: round.id } }),
          tx.approvalActionLog.findUnique({ where: { id: digest(KIND, intent.id, "claim") } }), tx.approvalActionLog.findUnique({ where: { id: digest(KIND, intent.id, "terminal") } })
        ]);
        if (claim || terminal) return null;
        const user = recipientId ? await tx.user.findUnique({
          where: { id: recipientId }, select: { phone: true, isActive: true }
        }) : null;
        const authorized = user?.isActive && row && fresh && await this.canHandleIntent(tx, row, fresh, data);
        if (authorized && !this.isOriginal(intent)) {
          const notices = await this.currentNotices(tx, row.id, String(data.recipientId));
          if (!notices.some(notice => notice.attempt.id === intent.id && notice.status.status === "queued")) {
            await this.append(tx, intent, "cancelled", { ...data, reason: "no_longer_pending" });
            return null;
          }
        }
        if (!authorized || !user || !row || !recipientId) {
          await this.append(tx, intent, "cancelled", { ...data, reason: "no_longer_pending" });
          return null;
        }
        return { phone: user.phone ?? "", recipientId };
      });
      if (!evaluated) continue;
      candidates.push({
        key: `ApprovalActionLog:${KIND}:${intent.id}`,
        sourceTable: "ApprovalActionLog",
        noticeKind: KIND,
        intentId: intent.id,
        recipientId: evaluated.recipientId,
        phone: evaluated.phone,
        domain: "procurement",
        createdAt: intent.createdAt,
        ...(data.stage === "approval" && typeof data.nodeIndex === "number"
          ? { manualRemindMatch: { kind: "approval_instance" as const, approvalInstanceId: intent.approvalInstanceId, nodeIndex: data.nodeIndex } }
          : {}),
        finalize: async (outcome, extra) => {
          if (outcome === "cancelled") {
            await this.append(this.prisma, intent, "cancelled", { ...data, ...(extra?.reason ? { reason: extra.reason } : {}) });
            return;
          }
          const metaExtra = extra?.digestId ? { digestId: extra.digestId } : {};
          await this.prisma.$transaction(async tx => {
            await this.append(tx, intent, "dispatch_claimed", { ...data, ...metaExtra });
            await this.append(tx, intent, outcome, { ...data, ...metaExtra });
          });
        }
      });
    }
    return candidates;
  }

  protected override async reconcilePendingDuties(): Promise<boolean> {
    return this.reconcilePending({ dispatchAfterReconcile: false });
  }

  async queueInTransaction(tx: Prisma.TransactionClient, row: GeneralProcurement, round: ApprovalInstance): Promise<boolean> {
    if (row.requestProtocolVersion !== 2 || row.approvalInstanceId !== round.id || round.businessType !== "general_procurement" || round.businessId !== row.id) return false;
    const approval = row.status === "approval_pending" && round.status === "in_progress";
    const procurement = row.status === "approved_pending_procurement" && round.status === "approved";
    const correction = row.status === "returned" && round.status === "returned";
    if (!approval && !procurement && !correction) return false;
    const stage = approval ? "approval" : procurement ? "procurement" : "correction";
    const nodes = Array.isArray(round.frozenNodes) ? round.frozenNodes as Array<Record<string, unknown>> : [];
    const indexes = approval ? activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex) : [nodes.length];
    const returnEpoch = approval ? await approvalRoundReturnEpoch(tx, round.id) : 0;
    const candidateUserIds = await this.loadCandidateRecipientIds(tx, row, round, stage, indexes, nodes);
    const intents: Prisma.ApprovalActionLogCreateManyInput[] = [];
    for (const index of indexes) for (const userId of candidateUserIds) {
      const authorized = approval ? Boolean(await generalRequestDutyIdentity(tx, this.visibility, row, round, index, userId))
        : correction ? userId === row.applicantUserId
        : (await generalRequestActor(tx, this.visibility, userId, null)).globalRoleKeys.some(role => ["comprehensive_director", "comprehensive_staff"].includes(role));
      if (!authorized) continue;
      const intentId = approval && returnEpoch > 0
        ? digest(KIND, round.id, stage, index, userId, `r${returnEpoch}`)
        : digest(KIND, round.id, stage, index, userId);
      intents.push({ id: intentId, approvalInstanceId: round.id, actorUserId: row.applicantUserId, action: "system_notification",
        metadata: { kind: KIND, event: "queued", stage, nodeIndex: index, recipientId: userId, businessCode: row.code, dutyName: approval ? String(nodes[index].name) : correction ? "修改退回的申请" : "综合部采购", ...(approval && returnEpoch > 0 ? { returnEpoch } : {}) } });
    }
    if (!intents.length) return false;
    return (await tx.approvalActionLog.createMany({ data: intents, skipDuplicates: true })).count > 0;
  }

  private async loadCandidateRecipientIds(
    tx: Prisma.TransactionClient,
    row: GeneralProcurement,
    round: ApprovalInstance,
    stage: "approval" | "procurement" | "correction",
    indexes: readonly number[],
    nodes: readonly Record<string, unknown>[]
  ): Promise<string[]> {
    if (stage === "correction") {
      const applicant = await tx.user.findUnique({
        where: { id: row.applicantUserId },
        select: { id: true, isActive: true }
      });
      return applicant?.isActive ? [applicant.id] : [];
    }

    if (
      typeof tx.position?.findMany !== "function" ||
      typeof tx.userPosition?.findMany !== "function"
    ) {
      const users = await tx.user.findMany({ where: { isActive: true }, select: { id: true } });
      return users.map((u) => u.id);
    }

    if (stage === "procurement") {
      const positions = await tx.position.findMany({
        where: { key: { in: ["comprehensive_director", "comprehensive_staff"] } },
        select: { id: true }
      });
      const positionIds = positions.map((p) => p.id);
      if (!positionIds.length) return [];
      const assignments = await tx.userPosition.findMany({
        where: { projectId: null, positionId: { in: positionIds } },
        select: { userId: true }
      });
      const candidateIds = [...new Set(assignments.map((a) => a.userId))];
      if (!candidateIds.length) return [];
      const activeUsers = await tx.user.findMany({
        where: { id: { in: candidateIds }, isActive: true },
        select: { id: true }
      });
      return activeUsers.map((u) => u.id);
    }

    const neededRoleKeys = new Set<string>();
    const dutyResourceIds: string[] = [];
    for (const index of indexes) {
      const nodeRoles = nodes[index]?.roleKeys;
      if (Array.isArray(nodeRoles)) {
        for (const key of nodeRoles) {
          if (typeof key === "string") neededRoleKeys.add(key);
        }
      }
      dutyResourceIds.push(generalRequestDutyId(round.id, index));
    }

    const positions = neededRoleKeys.size
      ? await tx.position.findMany({
          where: { key: { in: [...neededRoleKeys] } },
          select: { id: true, key: true }
        })
      : [];
    const globalRolePositionIds = positions
      .filter((p) => p.key === "comprehensive_director")
      .map((p) => p.id);
    const projectRolePositionIds = positions
      .filter((p) => p.key === "comprehensive_director" || p.key === "project_manager")
      .map((p) => p.id);
    const now = new Date();

    const [globalAssignments, projectAssignments, projectMembers, delegations] = await Promise.all([
      globalRolePositionIds.length
        ? tx.userPosition.findMany({
            where: { projectId: null, positionId: { in: globalRolePositionIds } },
            select: { userId: true }
          })
        : Promise.resolve([]),
      row.projectId && projectRolePositionIds.length
        ? tx.userPosition.findMany({
            where: { projectId: row.projectId, positionId: { in: projectRolePositionIds } },
            select: { userId: true }
          })
        : Promise.resolve([]),
      row.projectId && typeof tx.projectMember?.findMany === "function"
        ? tx.projectMember.findMany({
            where: {
              projectId: row.projectId,
              positionKey: { in: [...neededRoleKeys] }
            },
            select: { userId: true }
          })
        : Promise.resolve([]),
      dutyResourceIds.length && typeof tx.approvalDelegation?.findMany === "function"
        ? tx.approvalDelegation.findMany({
            where: {
              enabled: true,
              actionKey: "general_procurement.approve",
              resourceType: GENERAL_REQUEST_DUTY_RESOURCE,
              resourceId: { in: dutyResourceIds },
              startsAt: { lte: now },
              endsAt: { gt: now }
            },
            select: { toUserId: true }
          })
        : Promise.resolve([])
    ]);

    const candidateIds = [
      ...new Set([
        ...globalAssignments.map((a) => a.userId),
        ...projectAssignments.map((a) => a.userId),
        ...projectMembers.map((m) => m.userId),
        ...delegations.map((d) => d.toUserId)
      ])
    ];
    if (!candidateIds.length) return [];
    const activeUsers = await tx.user.findMany({
      where: { id: { in: candidateIds }, isActive: true },
      select: { id: true }
    });
    return activeUsers.map((u) => u.id);
  }

  async reconcilePending(options: { dispatchAfterReconcile?: boolean } = {}): Promise<boolean> {
    if (this.busy || !this.sms.available() || this.isWriteFrozen()) return false;
    this.busy = true;
    let enqueuedAny = false;
    try {
      let targets: Array<{ id: string; businessId: string }>;
      if (typeof this.prisma.generalProcurement?.findMany === "function") {
        // Lightweight active-only ID query: skips all historical completed/cancelled/draft procurements.
        const activeRows = await this.prisma.generalProcurement.findMany({
          where: {
            requestProtocolVersion: 2,
            status: { in: ["approval_pending", "approved_pending_procurement"] },
            approvalInstanceId: { not: null }
          },
          select: { id: true, approvalInstanceId: true },
          orderBy: { id: "asc" },
          take: 100,
          ...(this.roundCursor ? { cursor: { id: this.roundCursor }, skip: 1 } : {})
        });
        this.roundCursor = activeRows.length === 100 ? activeRows.at(-1)!.id : undefined;
        targets = activeRows
          .filter((row): row is { id: string; approvalInstanceId: string } => typeof row.approvalInstanceId === "string")
          .map(row => ({ id: row.approvalInstanceId, businessId: row.id }));
      } else {
        const rounds = await this.prisma.approvalInstance.findMany({
          where: { businessType: "general_procurement", status: { in: ["in_progress", "approved"] } },
          select: { id: true, businessId: true },
          orderBy: { id: "asc" }, take: 100, ...(this.roundCursor ? { cursor: { id: this.roundCursor }, skip: 1 } : {})
        });
        this.roundCursor = rounds.length === 100 ? rounds.at(-1)!.id : undefined;
        targets = rounds;
      }
      for (const round of targets) await this.prisma.$transaction(async tx => {
        const row = await tx.generalProcurement.findUnique({ where: { id: round.businessId } });
        if (!row) return;
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${row.id} FOR UPDATE`);
        const current = await tx.generalProcurement.findUnique({ where: { id: row.id } });
        const fresh = await tx.approvalInstance.findUnique({ where: { id: round.id } });
        if (current && fresh && await this.queueInTransaction(tx, current, fresh)) {
          enqueuedAny = true;
        }
      });
      if (options.dispatchAfterReconcile !== false) {
        await this.dispatchQueued();
      }
      return enqueuedAny;
    } finally { this.busy = false; }
  }

  async status(id: string, actorId: string) {
    return this.prisma.$transaction(async tx => ({
      notices: (await this.currentNotices(tx, id, actorId)).map(notice => notice.status)
    }));
  }

  async retry(id: string, actorId: string, attemptId: string) {
    const next = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${id} FOR UPDATE`);
      const notice = (await this.currentNotices(tx, id, actorId)).find(item => item.chain.includes(attemptId));
      if (!notice) throw new ConflictException("当前没有可重试的采购待办短信");
      if (notice.attempt.id !== attemptId) return { kind: "replay", status: notice.status } as const;
      if (notice.status.status === "failed" && this.sms.available() && notice.chain.length - 1 >= MAX_DUTY_SMS_RETRIES) {
        throw new ConflictException(DUTY_SMS_RETRY_LIMIT_EXCEEDED_MESSAGE);
      }
      if (!notice.status.canRetry) throw new ConflictException("仅可重试明确发送失败的采购待办短信");
      const queuedId = retryId(attemptId);
      await tx.approvalActionLog.createMany({ skipDuplicates: true, data: [{
        id: queuedId, approvalInstanceId: notice.attempt.approvalInstanceId, actorUserId: notice.attempt.actorUserId,
        action: "system_notification",
        metadata: { ...object(notice.attempt.metadata), originalId: notice.chain[0], retryOf: attemptId }
      }] });
      return { kind: "new", queuedId } as const;
    });
    if (next.kind === "replay") return next.status;
    await this.dispatchQueued(next.queuedId);
    const { notices } = await this.status(id, actorId);
    const result = notices.find(notice => notice.attemptId === next.queuedId);
    if (!result) throw new ConflictException("采购待办已变更，请刷新后查看");
    return result;
  }

  private async currentNotices(tx: Prisma.TransactionClient, id: string, actorId: string) {
    const row = await tx.generalProcurement.findUnique({ where: { id } });
    if (row?.requestProtocolVersion !== 2 || !row.approvalInstanceId) return [];
    const round = await tx.approvalInstance.findUnique({ where: { id: row.approvalInstanceId } });
    if (!round || round.businessType !== "general_procurement" || round.businessId !== id) return [];
    const user = await tx.user.findUnique({ where: { id: actorId }, select: { isActive: true } });
    if (!user?.isActive) return [];
    const events = await tx.approvalActionLog.findMany({ where: {
      approvalInstanceId: round.id, action: "system_notification", AND: [
        { metadata: { path: ["kind"], equals: KIND } },
        { metadata: { path: ["recipientId"], equals: actorId } }
      ]
    } });
    const byId = new Map(events.map(event => [event.id, event]));
    const notices = [];
    for (const original of events) {
      const data = object(original.metadata);
      if (!this.isOriginal(original) || !await this.canHandleIntent(tx, row, round, data)) continue;
      const chain = [original.id];
      let attempt = original;
      let status = this.attemptStatus(attempt, byId);
      while (status.status === "failed") {
        const retry = byId.get(retryId(attempt.id));
        if (!retry || !this.matchesRetry(retry, attempt, original)) break;
        chain.push(retry.id);
        attempt = retry;
        status = this.attemptStatus(attempt, byId);
      }
      if (chain.length - 1 >= MAX_DUTY_SMS_RETRIES) {
        status = { ...status, canRetry: false };
      }
      notices.push({ attempt, chain, status });
    }
    const latestByDuty = new Map<string, { epoch: number; entry: (typeof notices)[number] }>();
    for (const entry of notices) {
      const meta = object(entry.attempt.metadata);
      const epoch = meta.stage === "approval" && typeof meta.returnEpoch === "number" && Number.isInteger(meta.returnEpoch) && meta.returnEpoch > 0 ? meta.returnEpoch : 0;
      const key = `${String(meta.stage)}:${String(meta.nodeIndex)}`;
      const prev = latestByDuty.get(key);
      if (!prev || epoch >= prev.epoch) {
        latestByDuty.set(key, { epoch, entry });
      }
    }
    return [...latestByDuty.values()]
      .map(item => item.entry)
      .sort((a, b) => Number(object(a.attempt.metadata).nodeIndex) - Number(object(b.attempt.metadata).nodeIndex));
  }

  private attemptStatus(attempt: ApprovalActionLog, events: Map<string, ApprovalActionLog>): AuditDutyNoticeStatus & { dutyName: string } {
    const terminal = events.get(digest(KIND, attempt.id, "terminal"));
    const receipt = object(terminal?.metadata);
    const origin = object(attempt.metadata);
    const event = receipt.intentId === attempt.id && ["stage", "nodeIndex", "recipientId", "businessCode", "dutyName", "originalId", "retryOf", "returnEpoch"]
      .every(key => receipt[key] === origin[key]) ? receipt.event : undefined;
    const claimed = events.has(digest(KIND, attempt.id, "claim"));
    const status = event === "failed" || event === "accepted" || event === "cancelled" || event === "unknown"
      ? event : claimed || terminal ? "unknown" : "queued";
    const decorated = decorateAuditDutyNoticeStatus(
      { attemptId: attempt.id, status, canRetry: status === "failed" && this.sms.available() },
      { available: this.sms.available(), isImmediate: origin.stage === "correction" }
    );
    return { ...decorated, dutyName: String(origin.dutyName) };
  }

  private isOriginal(intent: ApprovalActionLog) {
    const data = object(intent.metadata);
    const epoch = data.stage === "approval" && typeof data.returnEpoch === "number" && Number.isInteger(data.returnEpoch) && data.returnEpoch > 0 ? data.returnEpoch : 0;
    const expectedId = epoch > 0
      ? digest(KIND, intent.approvalInstanceId, data.stage, data.nodeIndex, data.recipientId, `r${epoch}`)
      : digest(KIND, intent.approvalInstanceId, data.stage, data.nodeIndex, data.recipientId);
    return intent.action === "system_notification" && data.kind === KIND && data.event === "queued" && !data.retryOf && !data.originalId
      && intent.id === expectedId;
  }

  private matchesRetry(retry: ApprovalActionLog, previous: ApprovalActionLog, original: ApprovalActionLog) {
    const data = object(retry.metadata);
    const frozen = object(original.metadata);
    return retry.id === retryId(previous.id) && retry.action === original.action && retry.approvalInstanceId === original.approvalInstanceId
      && retry.actorUserId === original.actorUserId && data.kind === KIND && data.event === "queued" && data.originalId === original.id
      && data.retryOf === previous.id && ["stage", "nodeIndex", "recipientId", "dutyName", "businessCode", "returnEpoch"].every(key => data[key] === frozen[key]);
  }

  private async canHandleIntent(tx: Prisma.TransactionClient, row: GeneralProcurement, round: ApprovalInstance, data: Prisma.InputJsonObject) {
    if (row.requestProtocolVersion !== 2 || row.approvalInstanceId !== round.id || round.businessType !== "general_procurement" || round.businessId !== row.id
      || typeof data.recipientId !== "string" || typeof data.nodeIndex !== "number") return false;
    if (data.stage === "approval") {
      return row.status === "approval_pending" && round.status === "in_progress"
        && Boolean(await generalRequestDutyIdentity(tx, this.visibility, row, round, data.nodeIndex, data.recipientId));
    }
    if (!Array.isArray(round.frozenNodes) || data.nodeIndex !== round.frozenNodes.length) return false;
    if (data.stage === "procurement") {
      return row.status === "approved_pending_procurement" && round.status === "approved"
        && (await generalRequestActor(tx, this.visibility, data.recipientId, null)).globalRoleKeys.some(role => ["comprehensive_director", "comprehensive_staff"].includes(role));
    }
    return data.stage === "correction" && row.status === "returned" && round.status === "returned" && data.recipientId === row.applicantUserId
      && (!row.projectId || (await this.visibility.visibleRequestedProjectIdsInTransaction(tx, row.applicantUserId, [row.projectId])).includes(row.projectId));
  }

  async dispatchQueued(attemptId?: string, intentIds?: readonly string[]): Promise<void> {
    await this.dispatchQueuedInternal(attemptId, intentIds);
  }

  private async dispatchQueuedInternal(attemptId?: string, intentIds?: readonly string[]): Promise<DutyBatchDispatchResult> {
    const deferredIntentIds: string[] = [];
    if (this.isWriteFrozen()) return { deferredIntentIds: [...(intentIds ?? [])] };
    if (!this.sms.available()) return { deferredIntentIds };
    if (intentIds && intentIds.length === 0) return { deferredIntentIds };
    const digestEnabled = isDutySmsDigestEnabled();
    const events = await this.prisma.$queryRaw<ApprovalActionLog[]>(Prisma.sql`
      SELECT queued.* FROM "ApprovalActionLog" queued
      WHERE queued."action" = 'system_notification' AND queued."metadata"->>'kind' = ${KIND}
        AND queued."metadata"->>'event' = 'queued'
        ${attemptId ? Prisma.sql`AND queued."id" = ${attemptId}` : Prisma.empty}
        ${intentIds?.length ? Prisma.sql`AND queued."id" IN (${Prisma.join(intentIds)})` : Prisma.empty}
        AND NOT EXISTS (SELECT 1 FROM "ApprovalActionLog" receipt
          WHERE receipt."action" = 'system_notification' AND receipt."metadata"->>'kind' = ${KIND}
            AND receipt."metadata"->>'intentId' = queued."id"
            AND receipt."metadata"->>'event' IN ('dispatch_claimed','accepted','failed','unknown','cancelled'))
      ORDER BY queued."createdAt", queued."id" LIMIT 100
    `);
    for (const intent of events) {
      const data = object(intent.metadata);
      if (data.event !== "queued") continue;
      if (digestEnabled && !attemptId && data.stage !== "correction") {
        deferredIntentIds.push(intent.id);
        continue;
      }
      const reservation = await this.prisma.$transaction(async tx => {
        const round = await tx.approvalInstance.findUnique({ where: { id: intent.approvalInstanceId } });
        if (!round) return null;
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${round.businessId} FOR UPDATE`);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalActionLog" WHERE "id" = ${intent.id} FOR UPDATE`);
        const [row, fresh, claim, terminal] = await Promise.all([
          tx.generalProcurement.findUnique({ where: { id: round.businessId } }), tx.approvalInstance.findUnique({ where: { id: round.id } }),
          tx.approvalActionLog.findUnique({ where: { id: digest(KIND, intent.id, "claim") } }), tx.approvalActionLog.findUnique({ where: { id: digest(KIND, intent.id, "terminal") } })
        ]);
        if (claim || terminal) return null;
        const user = typeof data.recipientId === "string" ? await tx.user.findUnique({
          where: { id: data.recipientId }, select: { phone: true, isActive: true }
        }) : null;
        const authorized = user?.isActive && row && fresh && await this.canHandleIntent(tx, row, fresh, data);
        if (authorized && !this.isOriginal(intent)) {
          const notices = await this.currentNotices(tx, row.id, String(data.recipientId));
          if (!notices.some(notice => notice.attempt.id === intent.id && notice.status.status === "queued")) {
            await this.append(tx, intent, "cancelled", data);
            return null;
          }
        }
        if (!authorized || !user || !row) { await this.append(tx, intent, "cancelled", data); return null; }
        const project = row.projectId ? await tx.project.findUnique({where:{id:row.projectId},select:{name:true}}) : null;
        const message = generalProcurementDutySmsIntent(row,project?.name,"综合采购申请",String(data.dutyName));
        const reserved = await this.append(tx, intent, "dispatch_claimed", data);
        return reserved.count === 1 ? { phone: user.phone ?? "", message } : null;
      });
      if (!reservation) continue;
      const result = await this.sms.sendDutyIntent(reservation.phone,reservation.message).catch(() => ({ status: "unknown" as const, message: "短信发送结果待确认，请勿重复发送" }));
      await this.append(this.prisma, intent, result.status, { ...data, message: result.message, ...("receipt" in result && result.receipt ? { receipt: result.receipt } : {}) });
    }
    return { deferredIntentIds };
  }
  private append(client: Pick<Prisma.TransactionClient, "approvalActionLog">, intent: { id: string; approvalInstanceId: string; actorUserId: string }, event: string, data: Prisma.InputJsonObject) {
    return client.approvalActionLog.createMany({ skipDuplicates: true, data: [{ id: digest(KIND, intent.id, event === "dispatch_claimed" ? "claim" : "terminal"),
      approvalInstanceId: intent.approvalInstanceId, actorUserId: intent.actorUserId, action: "system_notification", metadata: { ...data, kind: KIND, intentId: intent.id, event } }] });
  }
}
