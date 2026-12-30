import { contractReminderIntent, externalContractReminderIntent, independentFinancialReminderIntent } from "./approval-reminder-business-intent";
import { settlementArchiveDutySmsIntent } from "../settlement/settlement-archive-notification.service";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  FUND_ACCOUNT_READ_ROLE_KEYS,
  GLOBAL_BUSINESS_ROLE_KEYS,
  LOAN_LEDGER_READ_ROLE_KEYS,
  resolveEffectiveRoleKeys,
  type RoleKey
} from '@jiangkong/shared-domain';
import { createHash } from 'node:crypto';
import { SENSITIVE_LEDGER_READ_ROLE_KEYS } from '../auth/sensitive-business-read';
import { PrismaService } from '../database/prisma.service';
import { SpotProcurementPilotService } from '../spot-procurement/spot-procurement-pilot.service';
import { ApprovalSmsService, approvalDutyRichTemplateEnabled } from './approval-sms.service';
import { resolveSmsDomainFromBusinessType, type ApprovalSmsRoute } from './approval-sms-template-routing';
import { SOURCES, INDEPENDENT_REVIEW_LOCK_TABLES, type IndependentReviewNode, type IndependentReviewSubject } from './independent-approval-progress.sources';
import {
  formatApprovalProgressAmount,
  resolveApprovalProgressResultLabel,
  resolveRetainedApprovalTargetPath
} from './retained-approval-summary';
import type { PendingHandlerMode } from './pending-handler-display';
import {
  hasApprovalProgressSearchFilters,
  matchesApprovalProgressSearchFilters,
  type NormalizedApprovalProgressSearchFilters
} from './approval-progress-list-filters';

type Db = Prisma.TransactionClient;
const ID_PREFIX = 'independent:';
const CURSOR_PREFIX = 'independent-cursor:';
const REMINDER_BUSINESS = 'approval_progress_reminder';
const ACTION = {
  request: 'approval_progress.sms_request',
  recipient: 'approval_progress.sms_recipient_result',
  result: 'approval_progress.sms_result',
  inAppRequest: 'approval_progress.in_app_request',
  inAppResult: 'approval_progress.in_app_result'
} as const;
const COOLDOWN_MS = 300_000;
const IN_APP_COOLDOWN_MS = 600_000;
const REMIND_GLOBAL_LEADER_ROLES = new Set<RoleKey>(['chairman', 'general_manager', 'comprehensive_director']);
const REMIND_FORBIDDEN_MESSAGE = '仅申请人、业务经办人、本流程后续节点审批人或公司管理层（董事长/总经理/综合部主管）可发起催办';
const SCAN_LIMIT = 200;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const unique = (items: string[]) => [...new Set(items.filter(Boolean))];
const EMPLOYEE_REGISTRATION_VIEW_ROLES = new Set<RoleKey>([
  'chairman',
  'general_manager',
  'deputy_general_manager',
  'comprehensive_director'
]);
const OUTBOUND_LOAN_VIEW_ROLES = new Set<RoleKey>(LOAN_LEDGER_READ_ROLE_KEYS);
const FUND_ACCOUNT_VIEW_ROLES = new Set<RoleKey>(FUND_ACCOUNT_READ_ROLE_KEYS);
const PROJECT_FINANCE_VIEW_ROLES = new Set<RoleKey>([
  'finance_staff',
  'finance_accountant',
  'finance_director'
]);
const SENSITIVE_FINANCIAL_VIEW_ROLES = new Set<RoleKey>(SENSITIVE_LEDGER_READ_ROLE_KEYS);
const OUTBOUND_LOAN_INDEPENDENT_KINDS = new Set<string>([
  'outbound_loan_backfill',
  'outbound_loan_repayment',
  'loan_bilateral_offset'
]);
const FUND_ACCOUNT_CONFIDENTIAL_INDEPENDENT_KINDS = new Set<string>([
  'project_cash_return',
  'fund_advance_receipt',
  'non_operating_income',
  'offline_paid_backfill',
  'principal_repayment_backfill',
  'bank_fee_registration',
  'company_pool_receipt',
  'registered_fund_transfer',
  'public_cash_handover',
  'company_history_expense_batch'
]);
const SENSITIVE_FINANCIAL_INDEPENDENT_KINDS = new Set<string>([
  'settlement_archive',
  'signed_contract_settlement',
  'payment_execution_correction',
  'contract_bank_verification',
  'contract_proxy_execution',
  'upward_receipt_match',
  'contract_legacy_debt_offset',
  'operating_cost_attribution',
  'fund_movement',
  'loan_repayment',
  'upstream_fund',
  'affiliate_settlement',
  'affiliate_payment',
  'upstream_settlement',
  'no_invoice',
  'invoice_exception',
  'tax_fact_review',
  'takeover_finance_confirmation'
]);
const GLOBAL_VIEW_ROLES = new Set<RoleKey>(GLOBAL_BUSINESS_ROLE_KEYS);
const PRIOR_ROUND_RESET_ACTION = /驳回|退回|撤回|撤销/u;
function resolveIndependentOverdueEnteredAt(subject: IndependentReviewSubject): Date {
  const lastHistory = subject.history.at(-1);
  if (lastHistory) {
    if (PRIOR_ROUND_RESET_ACTION.test(lastHistory.action)) {
      const resetTimestampMs = Math.max(
        subject.submittedAt instanceof Date ? subject.submittedAt.getTime() : 0,
        subject.updatedAt instanceof Date ? subject.updatedAt.getTime() : 0
      );
      if (resetTimestampMs > lastHistory.createdAt.getTime()) {
        return new Date(resetTimestampMs);
      }
      return subject.updatedAt ?? subject.submittedAt ?? subject.createdAt;
    }
    if (
      subject.submittedAt instanceof Date &&
      subject.submittedAt.getTime() > lastHistory.createdAt.getTime()
    ) {
      return subject.submittedAt;
    }
    return lastHistory.createdAt;
  }
  return subject.updatedAt ?? subject.submittedAt ?? subject.createdAt;
}
const compareIdsDesc = (a: string, b: string) => (a === b ? 0 : b > a ? 1 : -1);
const compareProgressDesc = (a: { updatedAt: string; id: string }, b: { updatedAt: string; id: string }) => {
  const diff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  return diff !== 0 ? diff : compareIdsDesc(a.id, b.id);
};
const isStrictlyAfter = (item: { updatedAt: string; id: string }, after: { updatedAt: string; id: string }) =>
  compareProgressDesc(item, after) > 0;

@Injectable()
export class IndependentApprovalProgressService {
  constructor(private readonly prisma: PrismaService, private readonly sms: ApprovalSmsService, @Optional() private readonly pilot?: SpotProcurementPilotService) {}

  supports(kind: string) { return SOURCES.some(source => source.kind === kind); }
  isIndependentId(id: string) { return id.startsWith(ID_PREFIX); }

  async list(actorId: string, cursor?: string, kind?: string, businessId?: string, limit = 30, viewableOnly = false) {
    const items: Awaited<ReturnType<IndependentApprovalProgressService['detail']>>[] = [];
    const directory = await this.directory(this.prisma);
    this.requireActive(directory, actorId);
    if (kind && !this.supports(kind)) throw new BadRequestException('审核类型不存在');
    if (kind && businessId) {
      try {
        const projected = this.project(await this.context(this.prisma, `${ID_PREFIX}${kind}:${businessId}`, actorId, directory, undefined, false, viewableOnly));
        if (!viewableOnly || projected.viewerOnly) items.push(projected);
      }
      catch (error) { if (!(error instanceof NotFoundException)) throw error; }
      return { items, nextCursor: null };
    }
    const sources = kind ? SOURCES.filter(source => source.kind === kind) : SOURCES.filter(source => !source.excludeFromMergedList);
    const start = this.readCursor(cursor);
    let index = start ? sources.findIndex(source => source.kind === start.kind) : 0;
    if (index < 0) throw new BadRequestException('审核列表位置已失效，请重新加载');
    let after = start?.after;
    let scanned = 0;
    const pageSize = Math.max(1, Math.min(30, Number.isFinite(limit) ? Math.floor(limit) : 30));
    const continuation = () => index < sources.length ? this.cursor(sources[index].kind, after) : null;
    while (index < sources.length && scanned < SCAN_LIMIT) {
      const source = sources[index];
      const take = Math.min(100, SCAN_LIMIT - scanned);
      const ids = await source.listIds(this.prisma, after, take);
      for (let row = 0; row < ids.length; row++) {
        after = ids[row]; scanned++;
        try {
          const projected = this.project(await this.context(this.prisma, `${ID_PREFIX}${source.kind}:${after}`, actorId, directory, undefined, false, viewableOnly));
          if (!viewableOnly || projected.viewerOnly) items.push(projected);
        }
        catch (error) { if (!(error instanceof NotFoundException)) throw error; }
        if (items.length >= pageSize) {
          if (row === ids.length - 1 && ids.length < take) { index++; after = undefined; }
          return { items, nextCursor: continuation() };
        }
      }
      if (ids.length < take) { index++; after = undefined; }
    }
    return { items, nextCursor: continuation() };
  }

  /**
   * 面向统一审批进度合并列表的独立审核采集：
   * 按 `updatedAt DESC, id DESC` 排序返回严格晚于 `after` 的记录，支持 `viewableOnly`、`all_active` 与 `ended` 视图，
   * 保证独立审核不会被大量 `ApprovalInstance` 饥饿截断。
   */
  async listForMerge(
    actorId: string,
    options: {
      after?: { updatedAt: string; id: string };
      kind?: string;
      businessId?: string;
      limit?: number;
      viewableOnly?: boolean;
      allowViewer?: boolean;
      statusScope?: 'active' | 'ended';
      outcome?: 'approved' | 'rejected_or_withdrawn' | 'all';
      stage?: 'pending_me' | 'upcoming_me' | 'approved_by_me' | 'initiated_by_me' | 'viewer' | 'viewer_only';
      filters?: NormalizedApprovalProgressSearchFilters;
    } = {}
  ) {
    const directory = await this.directory(this.prisma);
    if (!directory.byId.get(actorId)?.isActive) {
      return {
        items: [] as Awaited<ReturnType<IndependentApprovalProgressService['detail']>>[],
        hasMore: false,
        scanWatermark: null as { updatedAt: string; id: string } | null
      };
    }
    const viewableOnly = options.viewableOnly === true;
    const allowViewer = viewableOnly || options.allowViewer === true;
    const statusScope = options.statusScope;
    const outcome = options.outcome ?? 'all';
    const stage = options.stage;
    const searchFilters = options.filters;
    const hasSearchFilters = hasApprovalProgressSearchFilters(searchFilters);
    const scanLimit = hasSearchFilters ? 1000 : SCAN_LIMIT;
    const pageSize = Math.max(1, Math.min(60, Number.isFinite(options.limit) ? Math.floor(options.limit!) : 30));
    const need = pageSize + 1;
    const after = options.after;
    if (options.kind && !this.supports(options.kind)) throw new BadRequestException('审核类型不存在');
    const sources = options.kind ? SOURCES.filter(source => source.kind === options.kind) : SOURCES.filter(source => !source.excludeFromMergedList);
    const collected = new Map<string, Awaited<ReturnType<IndependentApprovalProgressService['detail']>>>();
    let anySourceTruncated = false;
    const truncatedWatermarks: Array<{ updatedAt: string; id: string }> = [];

    const matchesViewFilter = (projected: Awaited<ReturnType<IndependentApprovalProgressService['detail']>>) => {
      if (viewableOnly && !projected.viewerOnly) return false;
      if (statusScope === 'active') {
        if (projected.status !== 'in_progress') return false;
        if (stage) {
          if (stage === 'viewer_only') {
            if (!projected.viewerOnly && projected.myQueueStage !== 'viewer') return false;
          } else if (projected.myQueueStage !== stage) {
            return false;
          }
        }
      } else if (statusScope === 'ended') {
        if (projected.status === 'in_progress') return false;
        if (outcome === 'approved' && projected.status !== 'approved') return false;
        if (outcome === 'rejected_or_withdrawn' && !['rejected', 'cancelled'].includes(projected.status)) return false;
      }
      if (hasSearchFilters && !matchesApprovalProgressSearchFilters(projected, searchFilters)) {
        return false;
      }
      if (after && !isStrictlyAfter(projected, after)) return false;
      return true;
    };

    if (options.businessId) {
      for (const source of sources) {
        try {
          const projected = this.project(await this.context(this.prisma, `${ID_PREFIX}${source.kind}:${options.businessId}`, actorId, directory, undefined, false, allowViewer));
          if (matchesViewFilter(projected)) {
            collected.set(projected.id, projected);
          }
        } catch (error) {
          if (!(error instanceof NotFoundException)) throw error;
        }
      }
      const sorted = [...collected.values()].sort(compareProgressDesc);
      return { items: sorted.slice(0, need), hasMore: sorted.length > need, scanWatermark: null as { updatedAt: string; id: string } | null };
    }

    const perSourceTake = options.kind ? Math.max(need * 2, 100) : Math.max(need + 5, 40);
    const loadSource = async (source: (typeof SOURCES)[number]) => {
      const matched: Awaited<ReturnType<IndependentApprovalProgressService['detail']>>[] = [];
      let scanned = 0;
      const prefix = `${ID_PREFIX}${source.kind}:`;
      if (statusScope === 'active' && typeof source.listActiveIds === 'function') {
        let activeCursor: string | undefined;
        const seenActiveIds = new Set<string>();
        let activeExhausted = false;
        while (scanned < scanLimit) {
          const take = Math.min(100, scanLimit - scanned);
          const ids = await source.listActiveIds(this.prisma, activeCursor, take);
          if (!ids.length || ids.every(id => seenActiveIds.has(id))) {
            activeExhausted = true;
            break;
          }
          for (const rawId of ids) {
            if (seenActiveIds.has(rawId)) continue;
            seenActiveIds.add(rawId);
            activeCursor = rawId;
            scanned++;
            const subject = await source.load(this.prisma, rawId);
            if (!subject || subject.status !== 'in_progress') continue;
            try {
              const projected = this.project(await this.context(this.prisma, `${prefix}${rawId}`, actorId, directory, subject, false, allowViewer));
              if (matchesViewFilter(projected)) {
                matched.push(projected);
              }
            } catch (error) {
              if (!(error instanceof NotFoundException)) throw error;
            }
          }
          if (ids.length < take) {
            activeExhausted = true;
            break;
          }
        }
        if (!activeExhausted && matched.length < need) anySourceTruncated = true;
        return matched;
      }

      let before: { updatedAt: Date; id?: string } | undefined =
        after && source.supportsUpdatedAtPushdown
          ? { updatedAt: new Date(after.updatedAt), ...(after.id.startsWith(prefix) ? { id: after.id.slice(prefix.length) } : {}) }
          : undefined;
      let legacyCursor: string | undefined;
      let exhausted = false;
      let lastLoadedSubject: IndependentReviewSubject | null = null;
      const seenSourceIds = new Set<string>();
      const strictlyOrderedByUpdatedAt = typeof source.listRecentIds === 'function' && source.supportsUpdatedAtPushdown === true;

      while ((!strictlyOrderedByUpdatedAt || matched.length < need) && scanned < scanLimit) {
        const take = Math.min(perSourceTake, scanLimit - scanned);
        const ids = typeof source.listRecentIds === 'function'
          ? await source.listRecentIds(this.prisma, take, before)
          : await source.listIds(this.prisma, legacyCursor, take);
        if (!ids.length || ids.every(id => seenSourceIds.has(id))) {
          exhausted = true;
          break;
        }
        for (const rawId of ids) {
          if (seenSourceIds.has(rawId)) continue;
          seenSourceIds.add(rawId);
          scanned++;
          legacyCursor = rawId;
          const subject = await source.load(this.prisma, rawId);
          if (!subject) continue;
          lastLoadedSubject = subject;
          if (statusScope === 'active' && subject.status !== 'in_progress') continue;
          if (statusScope === 'ended' && subject.status === 'in_progress') continue;
          try {
            const projected = this.project(await this.context(this.prisma, `${prefix}${rawId}`, actorId, directory, subject, false, allowViewer));
            if (matchesViewFilter(projected)) {
              matched.push(projected);
              if (strictlyOrderedByUpdatedAt && matched.length >= need) break;
            }
          } catch (error) {
            if (!(error instanceof NotFoundException)) throw error;
          }
        }
        if (ids.length < take) {
          exhausted = true;
          break;
        }
        if (typeof source.listRecentIds === 'function') {
          if (strictlyOrderedByUpdatedAt && lastLoadedSubject) {
            before = { updatedAt: lastLoadedSubject.updatedAt, id: lastLoadedSubject.id };
          } else {
            break;
          }
        }
      }
      if (!exhausted && matched.length < need) {
        anySourceTruncated = true;
        if (strictlyOrderedByUpdatedAt && lastLoadedSubject) {
          const watermark = {
            updatedAt: lastLoadedSubject.updatedAt.toISOString(),
            id: `${prefix}${lastLoadedSubject.id}`
          };
          if (!after || isStrictlyAfter(watermark, after)) {
            truncatedWatermarks.push(watermark);
          }
        }
      }
      return matched;
    };

    const CHUNK_SIZE = 8;
    for (let i = 0; i < sources.length; i += CHUNK_SIZE) {
      const chunk = sources.slice(i, i + CHUNK_SIZE);
      const batchResults = await Promise.all(chunk.map(loadSource));
      for (const rows of batchResults) {
        for (const item of rows) collected.set(item.id, item);
      }
    }
    const scanWatermark = truncatedWatermarks.length
      ? [...truncatedWatermarks].sort(compareProgressDesc)[0]!
      : null;
    const visibleValues = scanWatermark
      ? [...collected.values()].filter(item => compareProgressDesc(item, scanWatermark) <= 0)
      : [...collected.values()];
    const sorted = visibleValues.sort(compareProgressDesc);
    return { items: sorted.slice(0, need), hasMore: sorted.length > need || anySourceTruncated, scanWatermark };
  }

  async listActiveOverdueCandidates(db: Db, minElapsedMs: number, now: Date) {
    const candidates: Array<{ dutyKey: string; enteredAt: Date; recipientIds: string[] }> = [];
    let directory: Awaited<ReturnType<IndependentApprovalProgressService['directory']>> | undefined;
    const projectActiveCache = new Map<string, boolean>();
    const preloadProjects = async (projectIds: readonly string[]) => {
      const missing = unique(projectIds.filter(projectId => !projectActiveCache.has(projectId)));
      if (!missing.length) return;
      if (typeof db.project?.findMany === 'function') {
        const projects = await db.project.findMany({
          where: { id: { in: missing } },
          select: { id: true, isActive: true }
        });
        const byId = new Map(projects.map(project => [project.id, project.isActive === true]));
        for (const projectId of missing) {
          projectActiveCache.set(projectId, byId.get(projectId) === true);
        }
        return;
      }
      for (const projectId of missing) {
        const project = await db.project.findUnique({ where: { id: projectId }, select: { isActive: true } });
        projectActiveCache.set(projectId, project?.isActive === true);
      }
    };
    const preloadHistoryExpenseEntryAt = async (subjectsToCheck: readonly IndependentReviewSubject[]) => {
      const batchIds = unique(
        subjectsToCheck
          .filter(subject => subject.kind === 'company_history_expense_batch')
          .map(subject => subject.id)
      );
      if (!batchIds.length || typeof db.auditLog?.findMany !== 'function') {
        return new Map<string, Date>();
      }
      const batchIdSet = new Set(batchIds);
      const logs = await db.auditLog.findMany({
        where: {
          businessType: 'company_history_expense_batch',
          businessId: { in: batchIds },
          action: { in: ['company_history_expense.verify', 'company_history_expense.resubmit'] }
        },
        select: { businessType: true, businessId: true, action: true, createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
      });
      const latestByBatchId = new Map<string, Date>();
      for (const log of logs) {
        if (log.businessType && log.businessType !== 'company_history_expense_batch') continue;
        if (
          log.action !== 'company_history_expense.verify' &&
          log.action !== 'company_history_expense.resubmit'
        ) {
          continue;
        }
        if (!log.businessId || !batchIdSet.has(log.businessId) || !(log.createdAt instanceof Date)) continue;
        const existing = latestByBatchId.get(log.businessId);
        if (!existing || log.createdAt.getTime() > existing.getTime()) {
          latestByBatchId.set(log.businessId, log.createdAt);
        }
      }
      return latestByBatchId;
    };
    for (const source of SOURCES) {
      let after: string | undefined;
      for (;;) {
        const ids = source.listActiveIds
          ? await source.listActiveIds(db, after, 100)
          : await source.listIds(db, after, 100);
        if (!ids.length) break;
        directory ??= await this.directory(db);
        const subjects: IndependentReviewSubject[] = [];
        for (const rawId of ids) {
          after = rawId;
          const subject = await source.load(db, rawId);
          if (!subject || subject.status !== 'in_progress') continue;
          subjects.push(subject);
        }
        const [, historyExpenseEntryAt] = await Promise.all([
          preloadProjects(
            subjects
              .filter(subject => subject.projectId != null && subject.requiresActiveProject !== false)
              .map(subject => subject.projectId!)
          ),
          preloadHistoryExpenseEntryAt(subjects)
        ]);
        for (const subject of subjects) {
          if (source.overdueNodeIndexes && !source.overdueNodeIndexes.includes(subject.currentNodeIndex)) continue;
          let enteredAt = resolveIndependentOverdueEnteredAt(subject);
          if (subject.kind === 'company_history_expense_batch') {
            const priorConfirmAt = subject.history
              .filter(event => event.action === '批次复核确认')
              .at(-1)?.createdAt ?? null;
            const latestEntryAt = historyExpenseEntryAt.get(subject.id) ?? null;
            if (priorConfirmAt) {
              // partially_activated 批次再次进入复核时，绝不能把旧版本 confirmedAt 当作新版本进入待复核时间。
              if (!latestEntryAt || latestEntryAt.getTime() <= priorConfirmAt.getTime()) continue;
              enteredAt = latestEntryAt;
            } else if (latestEntryAt && latestEntryAt.getTime() > enteredAt.getTime()) {
              enteredAt = latestEntryAt;
            }
          }
          if (now.getTime() - enteredAt.getTime() < minElapsedMs) continue;
          const projectBlocked = Boolean(
            subject.projectId != null &&
            subject.requiresActiveProject !== false &&
            !projectActiveCache.get(subject.projectId)
          );
          const pilotBlocked = ['receipt_review', 'no_invoice', 'invoice_exception', 'abnormal_termination'].includes(subject.kind)
            && !this.pilot?.isEnabled(subject.projectId);
          if (projectBlocked || pilotBlocked) continue;
          const node = subject.nodes[subject.currentNodeIndex];
          if (!node || node.status !== '处理中') continue;
          const roleMatches = (userId: string) => {
            const roles = directory!.rolesByUser.get(userId);
            const projectRoles = subject.projectId ? roles?.projects.get(subject.projectId) : undefined;
            const effectiveRoles = resolveEffectiveRoleKeys([...(roles?.global ?? [])] as RoleKey[], [...(projectRoles ?? [])] as RoleKey[]);
            return node.roleKeys.some(role => node.scope === 'global' ? roles?.global.has(role)
              : node.scope === 'project' ? projectRoles?.has(role) : effectiveRoles.includes(role));
          };
          const nodeUserIds = unique(
            node.selectedUserIds !== undefined
              ? node.selectedUserIds
              : directory.users
                  .filter(user => user.isActive && roleMatches(user.id) && !node.excludeUserIds?.includes(user.id))
                  .map(user => user.id)
          );
          const pendingIds = nodeUserIds.filter(
            userId =>
              directory!.byId.get(userId)?.isActive &&
              !node.excludeUserIds?.includes(userId) &&
              (node.roleKeys.length ? roleMatches(userId) : node.selectedUserIds !== undefined)
          );
          if (!pendingIds.length) continue;
          const priorReturnCount = subject.history.filter(event => PRIOR_ROUND_RESET_ACTION.test(event.action)).length;
          const baseDutyKey = `independent:${source.kind}:${subject.id}:node:${subject.currentNodeIndex}`;
          const dutyKey =
            typeof subject.revision === 'number' && Number.isInteger(subject.revision)
              ? priorReturnCount > 0
                ? `${baseDutyKey}:rev:${subject.revision}:r${priorReturnCount}`
                : `${baseDutyKey}:rev:${subject.revision}`
              : priorReturnCount > 0
                ? `${baseDutyKey}:r${priorReturnCount}`
                : baseDutyKey;
          candidates.push({
            dutyKey,
            enteredAt,
            recipientIds: pendingIds
          });
        }
        if (ids.length < 100) break;
      }
    }
    return candidates;
  }

  async detail(id: string, actorId: string, allowGlobalRemindLeader = false, allowViewer = false) {
    return this.project(await this.context(this.prisma, id, actorId, undefined, undefined, allowGlobalRemindLeader, allowViewer));
  }

  async recentPendingReminders(actorId: string, evaluatedAt: Date) {
    const candidates = await this.prisma.auditLog.findMany({
      where: {
        businessType: REMINDER_BUSINESS,
        action: { in: [ACTION.request, ACTION.inAppRequest] },
        createdAt: { gte: new Date(evaluatedAt.getTime() - 24 * 60 * 60 * 1000), lte: evaluatedAt },
        metadata: { path: ['recipientIds'], array_contains: [actorId] }
      },
      select: { id: true, actorUserId: true, action: true, businessId: true, metadata: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 60
    });
    if (!candidates.length) return [];
    const directory = await this.directory(this.prisma);
    if (!directory.byId.get(actorId)?.isActive) return [];
    const matched = new Set<string>();
    const notices: Array<{
      id: string; businessId: string; kind: string; reminderId: string; remindedAt: Date;
      title: string; currentNodeName: string; businessCode: string; projectName: string;
      channel: 'sms' | 'in_app'; actorName: string; note: string | null;
    }> = [];
    for (const row of candidates) {
      const meta = object(row.metadata);
      if (!row.businessId || matched.has(row.businessId) || !strings(meta.recipientIds).includes(actorId)) continue;
      try {
        const context = await this.context(this.prisma, row.businessId, actorId, directory);
        if (!context.pendingIds.includes(actorId) || meta.currentNodeIndex !== context.subject.currentNodeIndex) continue;
        const current = this.project(context);
        if (meta.reminderToken !== current.reminderToken) continue;
        matched.add(row.businessId);
        const channel: 'sms' | 'in_app' = row.action === ACTION.inAppRequest || meta.channel === 'in_app' ? 'in_app' : 'sms';
        const note = typeof meta.note === 'string' && meta.note.trim() ? meta.note.trim() : null;
        const actorName = directory.byId.get(row.actorUserId ?? '')?.name?.trim() || '同事';
        notices.push({
          id: current.id, businessId: current.businessId, kind: current.businessType,
          title: current.title, currentNodeName: current.currentNodeName, businessCode: current.businessCode,
          projectName: current.projectName, reminderId: row.id, remindedAt: row.createdAt,
          channel, actorName, note
        });
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
      if (notices.length === 10) break;
    }
    return notices;
  }

  async remind(id: string, actorId: string, requestId: string, expectedToken: string, selectedRecipientIds?: string[], note?: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) throw new BadRequestException('催办请求无效，请刷新后重试');
    const normalizedNote = note === undefined ? null : note.trim() || null;
    if (normalizedNote && normalizedNote.length > 100) {
      throw new BadRequestException('催办留言不能超过100个字');
    }
    const reservation = await this.prisma.$transaction(async tx => {
      const context = await this.lockedContext(tx, id, actorId, true);
      const existing = await tx.auditLog.findUnique({ where: { id: requestId } });
      if (existing) {
        if (existing.businessType !== REMINDER_BUSINESS || existing.businessId !== id || existing.actorUserId !== actorId || ![ACTION.request, ACTION.inAppRequest].includes(existing.action as typeof ACTION.request | typeof ACTION.inAppRequest)) {
          throw new ConflictException('催办请求已被使用，请刷新后重试');
        }
        const existingMeta = object(existing.metadata);
        if (selectedRecipientIds !== undefined &&
          JSON.stringify([...selectedRecipientIds].sort()) !== JSON.stringify(strings(existingMeta.recipientIds).sort())) {
          throw new ConflictException('催办请求已绑定不同接收人，请核对原记录');
        }
        if (existing.action === ACTION.inAppRequest) {
          return { mode: 'replay_in_app' as const, recipientIds: strings(existingMeta.recipientIds), reminderToken: String(existingMeta.reminderToken ?? '') };
        }
        return null;
      }
      if (!context.canRemindActor) throw new ForbiddenException(REMIND_FORBIDDEN_MESSAGE);
      const progress = this.project(context);
      if (expectedToken !== progress.reminderToken) throw new ConflictException('审核进度或待审核人已变化，请刷新后重新确认催办对象');
      if (!progress.canRemind) throw new ConflictException(progress.reminderUnavailableReason ?? '当前不能催办');
      const remindableIds = progress.remindableRecipients.map(user => user.id);
      const recipientIds = selectedRecipientIds ?? remindableIds;
      if (!recipientIds.length || recipientIds.some(userId => !remindableIds.includes(userId))) {
        throw new ConflictException('待审核人已变化，请刷新后重新选择');
      }
      if (!this.sms.available()) {
        const inAppResults = recipientIds.map(userId => ({ userId, status: 'sent', message: '已发送站内催办提醒' }));
        await tx.auditLog.create({
          data: {
            id: requestId, actorUserId: actorId, businessType: REMINDER_BUSINESS, businessId: id,
            action: ACTION.inAppRequest,
            metadata: {
              kind: 'in_app_request', channel: 'in_app', recipientIds,
              reminderToken: progress.reminderToken, currentNodeIndex: context.subject.currentNodeIndex,
              ...(normalizedNote ? { note: normalizedNote } : {})
            }
          }
        });
        await tx.auditLog.create({
          data: {
            actorUserId: actorId, businessType: REMINDER_BUSINESS, businessId: id,
            action: ACTION.inAppResult,
            metadata: { kind: 'in_app_result', channel: 'in_app', requestId, results: inAppResults }
          }
        });
        return { mode: 'in_app' as const, recipientIds, reminderToken: progress.reminderToken };
      }
      await tx.auditLog.create({
        data: {
          id: requestId, actorUserId: actorId, businessType: REMINDER_BUSINESS, businessId: id,
          action: ACTION.request,
          metadata: {
            recipientIds, reminderToken: progress.reminderToken, currentNodeIndex: context.subject.currentNodeIndex,
            ...(normalizedNote ? { note: normalizedNote } : {})
          }
        }
      });
      return { mode: 'sms' as const, recipientIds, reminderToken: progress.reminderToken };
    }, { maxWait: 15000, timeout: 20000 });
    if (!reservation) return this.detail(id, actorId, true);
    if (reservation.mode === 'in_app' || reservation.mode === 'replay_in_app') {
      const detail = await this.detail(id, actorId, true);
      return {
        ...detail,
        channel: 'in_app' as const,
        remindedCount: reservation.recipientIds.length,
        message: '已发送站内催办提醒'
      };
    }
    const results: Array<{ userId: string; status: string; message: string }> = [];
    for (const userId of reservation.recipientIds) {
      const message = await this.prisma.$transaction(async tx => {
        const context = await this.lockedContext(tx, id, actorId, true);
        const progress = this.project(context);
        if (progress.reminderToken !== reservation.reminderToken || !context.pendingIds.includes(userId)) return null;
        const {subject} = context;
        const legacy = [context.directory.byId.get(userId)?.phone ?? "",subject.title,progress.currentNodeName,subject.businessCode] as const;
        const smsRoute: ApprovalSmsRoute = {
          domain: resolveSmsDomainFromBusinessType(subject.kind),
          kind: "remind"
        };
        const rich = approvalDutyRichTemplateEnabled() ? await this.reminderIntent(tx,context,progress.currentNodeName) : null;
        return {legacy,rich,smsRoute};
      }, { maxWait: 15000, timeout: 20000 });
      let outcome: { status: string; message: string; receipt?: string };
      if (message) {
        try {
          outcome = message.rich
            ? await this.sms.sendDutyIntent(message.legacy[0], { ...message.rich, smsRoute: message.smsRoute })
            : typeof this.sms.sendForRoute === "function"
              ? await this.sms.sendForRoute(message.legacy[0], message.smsRoute)
              : await this.sms.send(...message.legacy);
        }
        catch { outcome = { status: 'unknown', message: '短信发送结果待确认，请勿重复发送' }; }
      } else {
        outcome = { status: 'cancelled', message: '审核节点或待审核人已变化，本次未发送' };
      }
      const result = { userId, status: outcome.status, message: outcome.message };
      await this.prisma.auditLog.create({ data: { actorUserId: actorId, businessType: REMINDER_BUSINESS, businessId: id, action: ACTION.recipient, metadata: { requestId, ...result, ...(outcome.receipt ? { receipt: outcome.receipt } : {}) } } });
      results.push(result);
    }
    await this.prisma.auditLog.create({ data: { actorUserId: actorId, businessType: REMINDER_BUSINESS, businessId: id, action: ACTION.result, metadata: { requestId, results } } });
    return this.detail(id, actorId, true);
  }

  private identity(id: string) {
    const match = /^independent:([a-z_]+):(.+)$/.exec(id);
    const source = match ? SOURCES.find(item => item.kind === match[1]) : undefined;
    if (!source || !match) throw new NotFoundException('审核流程不存在或无权查看');
    return { source, rawId: match[2] };
  }

  private cursor(kind: string, after?: string) { return CURSOR_PREFIX + Buffer.from(JSON.stringify({ kind, ...(after ? { after } : {}) })).toString('base64url'); }
  private readCursor(cursor?: string): { kind: string; after?: string } | null {
    if (!cursor) return null;
    if (!cursor.startsWith(CURSOR_PREFIX) || cursor.length > 2048) throw new BadRequestException('审核列表位置无效，请重新加载');
    try {
      const value = object(JSON.parse(Buffer.from(cursor.slice(CURSOR_PREFIX.length), 'base64url').toString()));
      if (typeof value.kind !== 'string' || !this.supports(value.kind) || (value.after !== undefined && typeof value.after !== 'string')) throw new Error('审核列表位置无效');
      return { kind: value.kind, after: value.after as string | undefined };
    } catch { throw new BadRequestException('审核列表位置无效，请重新加载'); }
  }

  private async reminderIntent(tx:Db,context:Awaited<ReturnType<IndependentApprovalProgressService["context"]>>,dutyName:string) {
    const {subject,project,directory} = context;
    const scope = {projectId:subject.projectId,projectName:project?.name,
      applicantName:subject.applicantName || directory.byId.get(subject.applicantUserId)?.name,businessLabel:subject.title,dutyName};
    if (["contract_seal","contract_archive","contract_post_approval"].includes(subject.kind)) return contractReminderIntent(tx,subject.id,scope);
    if (["external_contract_seal","external_contract_archive","external_contract_post_approval"].includes(subject.kind)) {
      return externalContractReminderIntent(tx, subject.id, scope);
    }
    if (subject.kind === "settlement_archive") {
      const settlement = await tx.settlement.findUnique({where:{id:subject.id}});
      return settlement?.governanceVersion === 1 && settlement.status === "pending_archive_confirm" && project
        ? settlementArchiveDutySmsIntent(tx,settlement,project.name,subject.title,dutyName,subject.applicantUserId) : null;
    }
    return independentFinancialReminderIntent(tx,subject.kind,subject.id,scope,subject.businessCode);
  }

  private async directory(db: Db) {
    const [users, positions, assignments, members] = await Promise.all([
      db.user.findMany({ select: { id: true, name: true, phone: true, isActive: true } }),
      db.position.findMany({ select: { id: true, key: true } }),
      db.userPosition.findMany({ select: { userId: true, projectId: true, positionId: true } }),
      db.projectMember.findMany({ select: { userId: true, projectId: true, positionKey: true } })
    ]);
    const positionKeys = new Map(positions.map(position => [position.id, position.key]));
    const rolesByUser = new Map<string, { global: Set<string>; projects: Map<string, Set<string>> }>();
    const addRole = (userId: string, role: string | undefined, projectId: string | null) => {
      if (!role) return;
      const roles = rolesByUser.get(userId) ?? { global: new Set<string>(), projects: new Map<string, Set<string>>() };
      if (projectId === null) roles.global.add(role);
      else {
        const projectRoles = roles.projects.get(projectId) ?? new Set<string>();
        projectRoles.add(role); roles.projects.set(projectId, projectRoles);
      }
      rolesByUser.set(userId, roles);
    };
    for (const assignment of assignments) addRole(assignment.userId, positionKeys.get(assignment.positionId), assignment.projectId);
    for (const member of members) addRole(member.userId, member.positionKey, member.projectId);
    return { users, byId: new Map(users.map(user => [user.id, user])), rolesByUser };
  }
  private requireActive(directory: Awaited<ReturnType<IndependentApprovalProgressService['directory']>>, actorId: string) {
    if (!directory.byId.get(actorId)?.isActive) throw new NotFoundException('审核流程不存在或无权查看');
  }

  private canViewSubject(
    subject: IndependentReviewSubject,
    directory: Awaited<ReturnType<IndependentApprovalProgressService['directory']>>,
    actorId: string
  ) {
    const actorRoles = directory.rolesByUser.get(actorId);
    if (!actorRoles) return false;
    const globalRoles = [...actorRoles.global] as RoleKey[];
    if (globalRoles.includes('super_admin')) return false;
    if (subject.kind === 'employee_registration') {
      return globalRoles.some(role => EMPLOYEE_REGISTRATION_VIEW_ROLES.has(role));
    }
    if (OUTBOUND_LOAN_INDEPENDENT_KINDS.has(subject.kind)) {
      return globalRoles.some(role => OUTBOUND_LOAN_VIEW_ROLES.has(role));
    }
    if (FUND_ACCOUNT_CONFIDENTIAL_INDEPENDENT_KINDS.has(subject.kind)) {
      return globalRoles.some(role => FUND_ACCOUNT_VIEW_ROLES.has(role));
    }
    if (subject.kind === 'company_transfer_original_debt_correction') {
      if (globalRoles.some(role => FUND_ACCOUNT_VIEW_ROLES.has(role))) return true;
      if (subject.projectId) {
        const projectRoles = actorRoles.projects.get(subject.projectId);
        return Boolean(projectRoles && [...projectRoles].some(role => PROJECT_FINANCE_VIEW_ROLES.has(role as RoleKey)));
      }
      return false;
    }
    if (SENSITIVE_FINANCIAL_INDEPENDENT_KINDS.has(subject.kind)) {
      const projectRoles = subject.projectId
        ? ([...(actorRoles.projects.get(subject.projectId) ?? [])] as RoleKey[])
        : [];
      const effectiveRoles = resolveEffectiveRoleKeys(globalRoles, projectRoles);
      return effectiveRoles.some(role => SENSITIVE_FINANCIAL_VIEW_ROLES.has(role));
    }
    const hasGlobalViewRole = globalRoles.some(role => GLOBAL_VIEW_ROLES.has(role));
    if (hasGlobalViewRole) return true;
    if (subject.projectId) {
      const projectRoles = actorRoles.projects.get(subject.projectId);
      return Boolean(projectRoles && [...projectRoles].some(role => role !== 'super_admin' && role !== 'employee'));
    }
    return false;
  }

  private async context(db: Db, id: string, actorId: string, suppliedDirectory?: Awaited<ReturnType<IndependentApprovalProgressService['directory']>>, suppliedSubject?: IndependentReviewSubject, allowGlobalRemindLeader = false, allowViewer = false) {
    const { source, rawId } = this.identity(id);
    const subject = suppliedSubject ?? await source.load(db, rawId);
    if (!subject || subject.kind !== source.kind || subject.id !== rawId) throw new NotFoundException('审核流程不存在或无权查看');
    const directory = suppliedDirectory ?? await this.directory(db);
    this.requireActive(directory, actorId);
    const project = subject.projectId ? await db.project.findUnique({ where: { id: subject.projectId }, select: { name: true, isActive: true } }) : null;
    const projectBlocked = Boolean(subject.requiresActiveProject && subject.projectId && !project?.isActive);
    const roleMatches = (node: IndependentReviewNode, userId: string) => {
      const roles = directory.rolesByUser.get(userId);
      const projectRoles = subject.projectId ? roles?.projects.get(subject.projectId) : undefined;
      const effectiveRoles = resolveEffectiveRoleKeys([...(roles?.global ?? [])] as RoleKey[], [...(projectRoles ?? [])] as RoleKey[]);
      return node.roleKeys.some(role => node.scope === 'global' ? roles?.global.has(role)
        : node.scope === 'project' ? projectRoles?.has(role) : effectiveRoles.includes(role));
    };
    const nodeIds = subject.nodes.map(node => unique(node.selectedUserIds !== undefined ? node.selectedUserIds : directory.users.filter(user => !projectBlocked && user.isActive && roleMatches(node, user.id) && !node.excludeUserIds?.includes(user.id)).map(user => user.id)));
    const pilotBlocked = ['receipt_review', 'no_invoice', 'invoice_exception', 'abnormal_termination'].includes(subject.kind) && !this.pilot?.isEnabled(subject.projectId);
    const pendingByNode = subject.nodes.map((node, index) => !projectBlocked && !pilotBlocked && subject.status === 'in_progress' && index === subject.currentNodeIndex && node.status === '处理中'
      ? nodeIds[index].filter(userId => directory.byId.get(userId)?.isActive && !node.excludeUserIds?.includes(userId) && (node.roleKeys.length ? roleMatches(node, userId) : node.selectedUserIds !== undefined)) : []);
    const pendingIds = unique(pendingByNode.flat());
    const isActorSuperAdmin = Boolean(directory.rolesByUser.get(actorId)?.global.has('super_admin'));
    const isGlobalRemindLeader = !isActorSuperAdmin && [...(directory.rolesByUser.get(actorId)?.global ?? [])]
      .some(role => REMIND_GLOBAL_LEADER_ROLES.has(role as RoleKey));
    const participants = new Set([subject.applicantUserId, ...subject.participantIds, ...subject.history.map(event => event.actorUserId), ...nodeIds.flat()]);
    const isParticipant = participants.has(actorId);
    const canView = !isParticipant && allowViewer && !isActorSuperAdmin && this.canViewSubject(subject, directory, actorId);
    if (!isParticipant && !(allowGlobalRemindLeader && !projectBlocked && isGlobalRemindLeader) && !canView) {
      throw new NotFoundException('审核流程不存在或无权查看');
    }
    let myUpcomingNodeIndex: number | null = null;
    if (
      !projectBlocked &&
      !pilotBlocked &&
      subject.status === 'in_progress' &&
      !isActorSuperAdmin &&
      !pendingIds.includes(actorId) &&
      subject.kind !== 'employee_registration'
    ) {
      for (let idx = subject.currentNodeIndex + 1; idx < subject.nodes.length; idx += 1) {
        const node = subject.nodes[idx];
        if (!node || node.status !== '未开始') continue;
        const eligible =
          nodeIds[idx].includes(actorId) &&
          !node.excludeUserIds?.includes(actorId) &&
          (node.roleKeys.length ? roleMatches(node, actorId) : node.selectedUserIds !== undefined);
        if (eligible) {
          myUpcomingNodeIndex = idx;
          break;
        }
      }
    }
    let hasDownstreamRemindEligibility = myUpcomingNodeIndex !== null;
    if (
      !hasDownstreamRemindEligibility &&
      !projectBlocked &&
      !pilotBlocked &&
      subject.status === 'in_progress' &&
      !isActorSuperAdmin &&
      subject.kind !== 'employee_registration' &&
      pendingIds.some(uid => uid !== actorId)
    ) {
      for (let idx = subject.currentNodeIndex + 1; idx < subject.nodes.length; idx += 1) {
        const node = subject.nodes[idx];
        if (!node || node.status !== '未开始') continue;
        const eligible =
          nodeIds[idx].includes(actorId) &&
          !node.excludeUserIds?.includes(actorId) &&
          (node.roleKeys.length ? roleMatches(node, actorId) : node.selectedUserIds !== undefined);
        if (eligible) {
          hasDownstreamRemindEligibility = true;
          break;
        }
      }
    }
    const canRemindActor = !isActorSuperAdmin && Boolean(
      (subject.applicantUserId && actorId === subject.applicantUserId) ||
      subject.handlerUserIds?.includes(actorId) ||
      isGlobalRemindLeader ||
      hasDownstreamRemindEligibility
    );
    const logs = await db.auditLog.findMany({ where: { businessType: REMINDER_BUSINESS, businessId: id, action: { in: Object.values(ACTION) } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const targetPath =
      subject.targetPath ??
      (await resolveRetainedApprovalTargetPath(
        db,
        subject.kind,
        subject.id,
        subject.projectId ? ({ projectId: subject.projectId } as never) : null
      ));
    return { id, actorId, isParticipant, subject, targetPath, directory, nodeIds, pendingByNode, pendingIds, logs, project, pilotBlocked, projectBlocked, canRemindActor, myUpcomingNodeIndex };
  }

  private async lockedContext(db: Db, id: string, actorId: string, allowGlobalRemindLeader = false) {
    const { source, rawId } = this.identity(id);
    const subject = await source.load(db, rawId);
    if (!subject) throw new NotFoundException('审核流程不存在或无权查看');
    const targets = subject.lockTargets;
    const whitelist = new Set<string>(INDEPENDENT_REVIEW_LOCK_TABLES);
    if (!targets.length || targets.some(target => !whitelist.has(target.table) || !target.id)) throw new ConflictException('审核对象暂不可锁定，请刷新后重试');
    const locked = new Set<string>();
    for (const target of targets) {
      const key = `${target.table}:${target.id}`;
      if (locked.has(key)) continue;
      await db.$queryRaw(Prisma.sql`SELECT "id" FROM ${Prisma.raw(`"${target.table}"`)} WHERE "id" = ${target.id} FOR UPDATE`);
      locked.add(key);
    }
    const fresh = await source.load(db, rawId);
    if (!fresh) throw new NotFoundException('审核流程不存在或无权查看');
    if (JSON.stringify(fresh.lockTargets) !== JSON.stringify(targets)) throw new ConflictException('审核对象已变化，请刷新后重新确认');
    return this.context(db, id, actorId, undefined, fresh, allowGlobalRemindLeader);
  }

  private project(context: Awaited<ReturnType<IndependentApprovalProgressService['context']>>) {
    const { id, subject, targetPath, directory, nodeIds, pendingIds, pendingByNode, logs, project, pilotBlocked, projectBlocked } = context;
    const person = (userId: string | null) => ({ id: userId ?? '', name: directory.byId.get(userId ?? '')?.name ?? '历史人员（未记录）' });
    const requests = logs.filter(log => log.action === ACTION.request || log.action === ACTION.inAppRequest);
    const relevantRequests = requests.filter(request => {
      const index = object(request.metadata).currentNodeIndex;
      return index === undefined || index === subject.currentNodeIndex;
    });
    const now = Date.now();
    const requestCooldownExpiry = (request: (typeof requests)[number]) =>
      request.createdAt.getTime() + (request.action === ACTION.inAppRequest ? IN_APP_COOLDOWN_MS : COOLDOWN_MS);
    const activeCooldownRequests = relevantRequests.filter(request => requestCooldownExpiry(request) > now);
    const activeCooldownExpiries = activeCooldownRequests.map(requestCooldownExpiry);
    const lastActiveCooldownRequest = activeCooldownRequests.at(-1);
    const lastCooldownActorName = lastActiveCooldownRequest
      ? directory.byId.get(lastActiveCooldownRequest.actorUserId ?? '')?.name?.trim() || null
      : null;
    const cooldownMessage = lastCooldownActorName
      ? `${lastCooldownActorName}刚刚已催办，请稍后再试`
      : '刚刚已催办，请稍后再试';
    const last = relevantRequests.at(-1);
    const nextRemindAt = activeCooldownExpiries.length
      ? new Date(Math.max(...activeCooldownExpiries)).toISOString()
      : last
        ? new Date(requestCooldownExpiry(last)).toISOString()
        : null;
    const active = subject.status === 'in_progress';
    const smsAvailable = this.sms.available();
    const nonSelfPendingIds = pendingIds.filter(uid => uid !== context.actorId);
    const inCooldown = Boolean(nextRemindAt && Date.parse(nextRemindAt) > now);
    const baseUnavailableReason = !active
      ? '流程已结束'
      : projectBlocked
        ? '项目已停用，暂不能催办'
        : pilotBlocked
          ? '该项目尚未启用零采办理，暂不能催办'
          : !context.canRemindActor
            ? REMIND_FORBIDDEN_MESSAGE
            : !pendingIds.length
              ? '当前没有有效待审核人'
              : inCooldown
                ? cooldownMessage
                : !nonSelfPendingIds.length
                  ? '当前待审核人仅为您本人，无需催办'
                  : null;
    const canInAppRemind = baseUnavailableReason === null;
    const canRemind = canInAppRemind;
    const remindChannel: 'sms' | 'in_app' | null = !canInAppRemind ? null : (smsAvailable ? 'sms' : 'in_app');
    const reminderUnavailableReason = baseUnavailableReason;
    const smsReminderUnavailableReason = baseUnavailableReason ?? (!smsAvailable ? '短信服务尚未启用' : null);
    const inAppReminderUnavailableReason = baseUnavailableReason;
    const rejectionEvent = subject.status === 'rejected'
      ? [...subject.history].reverse().find(event => /驳回|退回/.test(event.action)) ?? null
      : null;
    const rejectedNodeIndex = rejectionEvent
      ? subject.nodes.findIndex(node => node.status === '已驳回')
      : -1;
    const rejection = rejectionEvent
      ? {
          nodeName: rejectedNodeIndex >= 0 ? subject.nodes[rejectedNodeIndex].name : '审核节点',
          actor: person(rejectionEvent.actorUserId),
          action: /退回/.test(rejectionEvent.action) ? 'return_to_applicant' as const : 'reject' as const,
          comment: rejectionEvent.comment?.trim() || null,
          actedAt: rejectionEvent.createdAt.toISOString(),
          canResubmit: /退回/.test(rejectionEvent.action)
        }
      : null;
    const applicant = !subject.applicantUserId && subject.applicantName
      ? { id: '', name: subject.applicantName }
      : person(subject.applicantUserId);
    const firstHandlerId = subject.handlerUserIds?.find(Boolean) ?? null;
    const handlerFromDirectory = firstHandlerId ? directory.byId.get(firstHandlerId)?.name?.trim() || null : null;
    const handlerName =
      (typeof subject.handlerName === 'string' && subject.handlerName.trim() ? subject.handlerName.trim() : null) ??
      handlerFromDirectory ??
      applicant.name;
    const summary =
      (typeof subject.summary === 'string' && subject.summary.trim() ? subject.summary.trim() : null) ??
      (subject.businessCode && subject.businessCode !== subject.title ? subject.businessCode : subject.title);
    const amount = formatApprovalProgressAmount(subject.amountCents);
    const payerName = typeof subject.payerName === 'string' && subject.payerName.trim() ? subject.payerName.trim() : null;
    const payeeName = typeof subject.payeeName === 'string' && subject.payeeName.trim() ? subject.payeeName.trim() : null;
    const submittedAt = (subject.submittedAt ?? subject.createdAt).toISOString();
    const resultLabel = resolveApprovalProgressResultLabel(subject.status);
    const currentPendingPeople = pendingIds.map(person);
    const currentHandlerNames = active
      ? [...new Set(currentPendingPeople.map(p => p.name).filter(Boolean))]
      : rejection?.actor?.name
        ? [rejection.actor.name]
        : [];
    const activeNode = active ? subject.nodes[subject.currentNodeIndex] : undefined;
    const currentHandlerMode: PendingHandlerMode | undefined = active
      ? (activeNode?.mode === 'all' && currentHandlerNames.length > 1
        ? 'all'
        : currentHandlerNames.length > 1
          ? 'any'
          : 'single')
      : rejection
        ? 'single'
        : undefined;
    const currentHandlerSubtitle = active
      ? (activeNode?.name ? `待${activeNode.name}` : '审核中')
      : rejection
        ? `${rejection.nodeName || '审核'}已驳回`
        : undefined;
    const approvalEvents = subject.history.filter(event => !/驳回|退回|撤回|冲销/.test(event.action));
    const signaturesForNode = (node: (typeof subject.nodes)[number], index: number) => {
      if (node.status !== '已通过') return [];
      if (!node.roleKeys.length && !node.selectedUserIds?.length) return [];
      const byNodeIndex = approvalEvents.filter(event => event.nodeIndex === index);
      if (byNodeIndex.length) {
        return byNodeIndex.map((event, sigIdx) => ({
          id: `${id}:sig:${index}:${sigIdx}`,
          name: person(event.actorUserId).name,
          role: node.roleKeys[0] ?? '',
          signedAt: event.createdAt.toISOString()
        }));
      }
      if (node.historyActions !== undefined) {
        const byAction = node.historyActions.length
          ? approvalEvents.filter(event => node.historyActions!.includes(event.action))
          : [];
        return byAction.map((event, sigIdx) => ({
          id: `${id}:sig:${index}:${sigIdx}`,
          name: person(event.actorUserId).name,
          role: node.roleKeys[0] ?? '',
          signedAt: event.createdAt.toISOString()
        }));
      }
      const matching = approvalEvents.filter(event => nodeIds[index]?.includes(event.actorUserId));
      const chosen = matching.length ? matching : (approvalEvents[index] ? [approvalEvents[index]] : []);
      return chosen.map((event, sigIdx) => ({
        id: `${id}:sig:${index}:${sigIdx}`,
        name: person(event.actorUserId).name,
        role: node.roleKeys[0] ?? '',
        signedAt: event.createdAt.toISOString()
      }));
    };
    const canHandle = active && !projectBlocked && !pilotBlocked && pendingIds.includes(context.actorId);
    const myUpcomingNodeIndex = context.myUpcomingNodeIndex;
    const myUpcomingNodeName =
      myUpcomingNodeIndex !== null && subject.nodes[myUpcomingNodeIndex]
        ? subject.nodes[myUpcomingNodeIndex].name
        : null;
    const nodesAheadCount =
      myUpcomingNodeIndex !== null
        ? Math.max(1, myUpcomingNodeIndex - subject.currentNodeIndex)
        : null;
    const totalNodeCount = subject.nodes.length;
    const hasApprovedByMe = approvalEvents.some(event => event.actorUserId === context.actorId);
    const isInitiator = Boolean(
      (subject.applicantUserId && subject.applicantUserId === context.actorId) ||
      subject.handlerUserIds?.includes(context.actorId)
    );
    const myQueueStage: 'pending_me' | 'upcoming_me' | 'approved_by_me' | 'initiated_by_me' | 'viewer' =
      !context.isParticipant
        ? 'viewer'
        : canHandle
          ? 'pending_me'
          : myUpcomingNodeIndex !== null
            ? 'upcoming_me'
            : hasApprovedByMe
              ? 'approved_by_me'
              : isInitiator
                ? 'initiated_by_me'
                : 'viewer';
    return {
      id, businessType: subject.kind, businessId: subject.id, title: subject.title,
      businessTypeLabel: subject.title,
      summary,
      targetPath: targetPath ?? null,
      amountCents: amount.amountCents,
      amountText: amount.amountText,
      payerName,
      payeeName,
      applicantName: applicant.name,
      handlerName,
      submittedAt,
      resultLabel,
      businessCode: subject.businessCode,
      projectId: subject.projectId ?? null,
      projectName: project?.name ?? '公司级审核', applicant, status: subject.status,
      executionMode: 'serial' as const,
      canReturnToPrevious: false,
      createdAt: subject.createdAt.toISOString(), updatedAt: subject.updatedAt.toISOString(), currentNodeIndex: subject.currentNodeIndex,
      currentNodeName: active ? subject.nodes[subject.currentNodeIndex]?.name ?? '待核对审核节点' : '流程已结束',
      myQueueStage,
      myUpcomingNodeIndex,
      myUpcomingNodeName,
      nodesAheadCount,
      totalNodeCount,
      ...(active || rejection
        ? {
            currentHandlerNames,
            currentHandlerMode,
            currentHandlerSubtitle
          }
        : {}),
      rejection,
      nodes: subject.nodes.map((node, index) => ({
        name: node.name, mode: node.mode === 'all' ? '会签' : '或签', status: node.status,
        participants: nodeIds[index].map(person), legacyRoster: false,
        pending: pendingByNode[index].map(person), signatures: signaturesForNode(node, index),
        rejection: index === rejectedNodeIndex && rejectionEvent && rejection
          ? { id: `${id}:rejection:${index}`, actor: rejection.actor, role: '', action: rejection.action, comment: rejection.comment, actedAt: rejection.actedAt }
          : null
      })),
      pendingRecipients: pendingIds.map(person), parallelCompletion: undefined, viewerOnly: !context.isParticipant, canHandle, canWithdraw: false, withdrawHint: null, remindableRecipients: reminderUnavailableReason ? [] : nonSelfPendingIds.map(person), canRemind, canInAppRemind, remindChannel, reminderUnavailableReason, smsReminderUnavailableReason, inAppReminderUnavailableReason, nextRemindAt,
      reminderToken: createHash('sha256').update(JSON.stringify([id, subject.status, subject.currentNodeIndex, subject.updatedAt.toISOString(), subject.nodes.map(node => [node.name, node.status]), [...pendingIds].sort()])).digest('hex'),
      history: [
        ...subject.history.map((event, index) => ({ id: `${id}:history:${index}`, actor: person(event.actorUserId), action: event.action, comment: event.comment, createdAt: event.createdAt.toISOString() })),
        ...requests.map(log => {
          const meta = object(log.metadata);
          const isInApp = log.action === ACTION.inAppRequest || meta.channel === 'in_app';
          const note = typeof meta.note === 'string' && meta.note.trim() ? meta.note.trim() : null;
          return { id: log.id, actor: person(log.actorUserId), action: isInApp ? '发送站内催办' : '催办', comment: note, createdAt: log.createdAt.toISOString() };
        })
      ].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      reminders: requests.map(request => {
        const meta = object(request.metadata);
        const isInApp = request.action === ACTION.inAppRequest || meta.channel === 'in_app';
        const note = typeof meta.note === 'string' && meta.note.trim() ? meta.note.trim() : undefined;
        const resultAction = isInApp ? ACTION.inAppResult : ACTION.result;
        const final = logs.find(log => log.action === resultAction && object(log.metadata).requestId === request.id);
        const partial = isInApp ? [] : logs.filter(log => log.action === ACTION.recipient && object(log.metadata).requestId === request.id).map(log => object(log.metadata));
        const rows = Array.isArray(object(final?.metadata).results) ? object(final?.metadata).results as unknown[] : partial;
        return {
          id: request.id, actor: person(request.actorUserId), createdAt: request.createdAt.toISOString(),
          channel: isInApp ? ('in_app' as const) : ('sms' as const),
          ...(note ? { note } : {}),
          recipients: strings(meta.recipientIds).map(person), pending: !final,
          results: rows.map(value => { const result = object(value); return { userId: String(result.userId), status: String(result.status), message: String(result.message) }; })
        };
      })
    };
  }
}
