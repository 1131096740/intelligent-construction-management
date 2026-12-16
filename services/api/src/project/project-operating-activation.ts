import type { Prisma } from "@prisma/client";
import type { AuditService } from "../audit/audit.service";

export type ProjectOperatingAutoActivationTrigger =
  | "affiliate_assignment"
  | "self_operated_general_contractor"
  | "participating_company"
  | "contract_simple_takeover_approve";

export type ProjectOperatingAutoActivationResult =
  | {
      activated: true;
      effectiveDate: Date;
      alreadyActive: boolean;
    }
  | {
      activated: false;
      reason:
        | "unsupported_client"
        | "inactive_project"
        | "missing_prerequisites"
        | "no_unbounded_coverage"
        | "trigger_constraint_deferred";
    };

const AUTO_ACTIVATE_SAVEPOINT = "sp_project_operating_auto_activate";

function utcDateOnly(value: Date): Date {
  return new Date(`${value.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

function maxDate(left: Date, right: Date): Date {
  return left.getTime() >= right.getTime() ? left : right;
}

function isBestEffortTrigger(
  triggerSource: ProjectOperatingAutoActivationTrigger
): boolean {
  return (
    triggerSource === "affiliate_assignment" ||
    triggerSource === "self_operated_general_contractor" ||
    triggerSource === "participating_company"
  );
}

function isPostgresCheckViolation23514(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as {
    code?: unknown;
    sqlstate?: unknown;
    sqlState?: unknown;
    message?: unknown;
    meta?: { code?: unknown; database_error?: unknown; message?: unknown };
    cause?: unknown;
  };
  if (
    record.code === "23514" ||
    record.sqlstate === "23514" ||
    record.sqlState === "23514"
  ) {
    return true;
  }
  if (record.meta && typeof record.meta === "object") {
    if (record.meta.code === "23514") return true;
    if (
      typeof record.meta.database_error === "string" &&
      /\b23514\b/u.test(record.meta.database_error)
    ) {
      return true;
    }
  }
  const message = typeof record.message === "string" ? record.message : "";
  if (
    (record.code === "P2010" || record.code === "P2004") &&
    /\b23514\b/u.test(message)
  ) {
    return true;
  }
  if (
    /(?:PostgresError\s*\{\s*code:\s*"23514"|SQLSTATE\s*[:=]?\s*23514|SqlState\(\s*E?["']?23514["']?\s*\)|code:\s*["']?23514["']?)/iu.test(
      message
    )
  ) {
    return true;
  }
  if (record.cause && record.cause !== error) {
    return isPostgresCheckViolation23514(record.cause);
  }
  return false;
}

/**
 * 与 PostgreSQL 触发器 `hasProjectParticipatingCompanyCoverage` 保持一致：
 * 将参与公司半开区间 `[effectiveFrom, endedAt)` 跳过空区间后合并，
 * 仅当存在延伸至 `+infinity` (`endedAt === null`) 的合并区间时，
 * 返回 `max(affiliateDate, unboundedMergedStart)`；否则返回 `null`。
 */
export function computeEarliestOperatingLedgerActivationDate(
  affiliateEffectiveFrom: Date,
  participants: ReadonlyArray<{ effectiveFrom: Date; endedAt: Date | null }>
): Date | null {
  const intervals: Array<{ start: Date; end: Date | null }> = [];
  for (const participant of participants) {
    const start = utcDateOnly(participant.effectiveFrom);
    const end = participant.endedAt ? utcDateOnly(participant.endedAt) : null;
    if (end !== null && end.getTime() <= start.getTime()) {
      continue;
    }
    intervals.push({ start, end });
  }
  if (intervals.length === 0) {
    return null;
  }

  intervals.sort((left, right) => left.start.getTime() - right.start.getTime());

  let currentStart = intervals[0].start;
  let currentEnd = intervals[0].end;
  for (let index = 1; index < intervals.length; index += 1) {
    const next = intervals[index];
    if (currentEnd === null) {
      break;
    }
    if (next.start.getTime() <= currentEnd.getTime()) {
      if (next.end === null || next.end.getTime() > currentEnd.getTime()) {
        currentEnd = next.end;
      }
    } else {
      currentStart = next.start;
      currentEnd = next.end;
    }
  }

  if (currentEnd !== null) {
    return null;
  }
  return maxDate(utcDateOnly(affiliateEffectiveFrom), currentStart);
}

/**
 * 自动启用项目经营账（#666），返回详细结果：
 * - 对于 `affiliate_assignment` / `participating_company` 尽力触发，使用 PostgreSQL `SAVEPOINT`
 *   保护 `project.update`，若遇到历史正式经营事实尚未完全覆盖等 `23514` 触发器约束，回滚至保存点并返回
 *   `{ activated: false, reason: "trigger_constraint_deferred" }`，避免阻断逐家补充配置。
 * - 对于 `contract_simple_takeover_approve` 保持严格模式，不吞掉 `23514`。
 */
export async function autoActivateProjectOperatingLedgerWithResultInTransaction(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    actorUserId: string;
    audit?: Pick<AuditService, "record">;
    triggerSource: ProjectOperatingAutoActivationTrigger;
  }
): Promise<ProjectOperatingAutoActivationResult> {
  const client = tx as unknown as {
    $executeRawUnsafe?: (query: string, ...values: unknown[]) => Promise<unknown>;
    project?: {
      findUnique?: typeof tx.project.findUnique;
      update?: typeof tx.project.update;
    };
    projectAffiliateAssignment?: {
      findFirst?: typeof tx.projectAffiliateAssignment.findFirst;
    };
    projectParticipatingCompany?: {
      findMany?: typeof tx.projectParticipatingCompany.findMany;
    };
  };

  if (
    typeof client.project?.findUnique !== "function" ||
    typeof client.project?.update !== "function" ||
    typeof client.projectAffiliateAssignment?.findFirst !== "function" ||
    typeof client.projectParticipatingCompany?.findMany !== "function"
  ) {
    return { activated: false, reason: "unsupported_client" };
  }

  const project = await client.project.findUnique({
    where: { id: input.projectId },
    select: {
      id: true,
      isActive: true,
      contractingMode: true,
      generalContractorCompanyEntityId: true,
      operatingLedgerEffectiveDate: true
    }
  }) as {
    id: string;
    isActive: boolean;
    contractingMode?: string | null;
    generalContractorCompanyEntityId?: string | null;
    operatingLedgerEffectiveDate: Date | null;
  } | null;
  if (!project?.isActive) {
    return { activated: false, reason: "inactive_project" };
  }
  if (project.operatingLedgerEffectiveDate) {
    return {
      activated: true,
      effectiveDate: project.operatingLedgerEffectiveDate,
      alreadyActive: true
    };
  }
  if (project.contractingMode === "unconfigured") {
    return { activated: false, reason: "missing_prerequisites" };
  }
  if (
    project.contractingMode === "self_operated" &&
    !project.generalContractorCompanyEntityId
  ) {
    return { activated: false, reason: "missing_prerequisites" };
  }

  const assignmentWhere =
    project.contractingMode === "self_operated"
      ? { projectId: input.projectId, endedAt: null, assignmentKind: "self_operated_anchor" as const }
      : project.contractingMode === "external_construction_enterprise"
        ? { projectId: input.projectId, endedAt: null, assignmentKind: "external_affiliate" as const }
        : { projectId: input.projectId, endedAt: null };

  const [assignment, participants] = await Promise.all([
    client.projectAffiliateAssignment.findFirst({
      where: assignmentWhere,
      orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
      select: { effectiveFrom: true }
    }),
    client.projectParticipatingCompany.findMany({
      where: { projectId: input.projectId },
      orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
      select: { effectiveFrom: true, endedAt: true }
    })
  ]);

  if (!assignment || participants.length === 0) {
    return { activated: false, reason: "missing_prerequisites" };
  }

  const candidateDate = computeEarliestOperatingLedgerActivationDate(
    assignment.effectiveFrom,
    participants
  );
  if (!candidateDate) {
    return { activated: false, reason: "no_unbounded_coverage" };
  }

  const bestEffort = isBestEffortTrigger(input.triggerSource);
  const useSavepoint =
    bestEffort && typeof client.$executeRawUnsafe === "function";

  let updated: { operatingLedgerEffectiveDate: Date | null };
  if (useSavepoint) {
    await client.$executeRawUnsafe!(`SAVEPOINT ${AUTO_ACTIVATE_SAVEPOINT}`);
  }
  try {
    updated = await client.project.update({
      where: { id: input.projectId },
      data: { operatingLedgerEffectiveDate: candidateDate },
      select: { operatingLedgerEffectiveDate: true }
    });
  } catch (error) {
    if (bestEffort && isPostgresCheckViolation23514(error)) {
      if (useSavepoint) {
        await client.$executeRawUnsafe!(
          `ROLLBACK TO SAVEPOINT ${AUTO_ACTIVATE_SAVEPOINT}`
        );
        await client.$executeRawUnsafe!(
          `RELEASE SAVEPOINT ${AUTO_ACTIVATE_SAVEPOINT}`
        );
      }
      return { activated: false, reason: "trigger_constraint_deferred" };
    }
    throw error;
  }
  if (useSavepoint) {
    await client.$executeRawUnsafe!(
      `RELEASE SAVEPOINT ${AUTO_ACTIVATE_SAVEPOINT}`
    );
  }

  const activatedDate = updated.operatingLedgerEffectiveDate ?? candidateDate;
  if (input.audit && typeof input.audit.record === "function") {
    await input.audit.record(tx, {
      actorUserId: input.actorUserId,
      action: "project.operating_profile.auto_activate",
      businessType: "project",
      businessId: input.projectId,
      metadata: {
        operatingLedgerEffectiveDate: activatedDate.toISOString().slice(0, 10),
        triggerSource: input.triggerSource
      }
    });
  }
  return {
    activated: true,
    effectiveDate: activatedDate,
    alreadyActive: false
  };
}

/**
 * 自动启用项目经营账（#666）：
 * 当项目已经具备「唯一施工企业」与至少一家连续覆盖至未来的「我方参与公司」且尚未设置
 * `operatingLedgerEffectiveDate` 时，自动写入满足数据库约束的最早合法生效日，
 * 避免业务归档（历史合同接管、费用报销等）因未手动开账而静默跳过入账。
 */
export async function autoActivateProjectOperatingLedgerIfReadyInTransaction(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    actorUserId: string;
    audit?: Pick<AuditService, "record">;
    triggerSource: ProjectOperatingAutoActivationTrigger;
  }
): Promise<Date | null> {
  const result = await autoActivateProjectOperatingLedgerWithResultInTransaction(
    tx,
    input
  );
  return result.activated ? result.effectiveDate : null;
}
