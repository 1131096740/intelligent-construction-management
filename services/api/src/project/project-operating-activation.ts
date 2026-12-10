import type { Prisma } from "@prisma/client";
import type { AuditService } from "../audit/audit.service";

export type ProjectOperatingAutoActivationTrigger =
  | "affiliate_assignment"
  | "participating_company"
  | "contract_simple_takeover_approve";

function utcDateOnly(value: Date): Date {
  return new Date(`${value.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

function maxDate(left: Date, right: Date): Date {
  return left.getTime() >= right.getTime() ? left : right;
}

/**
 * 自动启用项目经营账（#666）：
 * 当项目已经具备「唯一施工企业」与至少一家覆盖同期的「我方参与公司」且尚未设置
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
  const client = tx as unknown as {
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
    return null;
  }

  const project = await client.project.findUnique({
    where: { id: input.projectId },
    select: {
      id: true,
      isActive: true,
      operatingLedgerEffectiveDate: true
    }
  });
  if (!project?.isActive) return null;
  if (project.operatingLedgerEffectiveDate) {
    return project.operatingLedgerEffectiveDate;
  }

  const [assignment, participants] = await Promise.all([
    client.projectAffiliateAssignment.findFirst({
      where: { projectId: input.projectId, endedAt: null },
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
    return null;
  }

  const affiliateDate = utcDateOnly(assignment.effectiveFrom);
  let candidateDate: Date | null = null;
  for (const participant of participants) {
    const start = maxDate(affiliateDate, utcDateOnly(participant.effectiveFrom));
    if (participant.endedAt && utcDateOnly(participant.endedAt) <= start) {
      continue;
    }
    if (!candidateDate || start.getTime() < candidateDate.getTime()) {
      candidateDate = start;
    }
  }
  if (!candidateDate) {
    return null;
  }

  const updated = await client.project.update({
    where: { id: input.projectId },
    data: { operatingLedgerEffectiveDate: candidateDate },
    select: { operatingLedgerEffectiveDate: true }
  });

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
  return activatedDate;
}
