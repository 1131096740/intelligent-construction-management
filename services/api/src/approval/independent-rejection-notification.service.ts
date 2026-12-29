import { Injectable } from "@nestjs/common";
import { Prisma, type AuditLog } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import type { OperationalWriteModule } from "../operational-write-freeze/operational-write-freeze.registry";
import { ApprovalSmsService } from "./approval-sms.service";
import {
  isApprovalSmsDomain,
  resolveSmsDomainFromBusinessType,
  type ApprovalSmsDomain,
  type ApprovalSmsTemplateKind
} from "./approval-sms-template-routing";
import {
  auditDutyNoticeId,
  type DutyDispatchMessage
} from "./audit-duty-notification-delivery";
import type { DutyManualRemindMatch } from "./duty-notification-outbox-dispatcher";
import { AuditDutyNotificationServiceBase } from "./duty-notification-polling.base";

export const INDEPENDENT_REJECTION_NOTIFICATION_KIND = "independent_rejection_duty_notification";

export interface QueueIndependentRejectionInput {
  domain: ApprovalSmsDomain;
  reviewKind: string;
  businessId: string;
  recipientUserId: string | null | undefined;
  actorUserId: string;
  eventKey: string;
}

export interface QueueIndependentDutyInput {
  domain: ApprovalSmsDomain;
  reviewKind: string;
  businessId: string;
  recipientUserIds: readonly (string | null | undefined)[];
  actorUserId: string | null;
  eventKey: string;
  stage?: string;
}

export async function loadActiveRoleHolderUserIds(
  tx: Prisma.TransactionClient,
  roleKeys: readonly string[],
  options: {
    projectId?: string | null;
    scope: "global" | "global_or_project";
    excludeUserIds?: readonly string[];
  }
): Promise<string[]> {
  if (!roleKeys.length) return [];
  const db = tx as unknown as {
    position?: { findMany?: Prisma.TransactionClient["position"]["findMany"] };
    userPosition?: { findMany?: Prisma.TransactionClient["userPosition"]["findMany"] };
    projectMember?: { findMany?: Prisma.TransactionClient["projectMember"]["findMany"] };
    user?: { findMany?: Prisma.TransactionClient["user"]["findMany"] };
  };
  const candidateIds = new Set<string>();
  if (
    typeof db.position?.findMany === "function" &&
    typeof db.userPosition?.findMany === "function"
  ) {
    const positions = await db.position.findMany({
      where: { key: { in: [...roleKeys] } },
      select: { id: true }
    });
    const positionIds = positions.map(p => p.id);
    if (positionIds.length) {
      const assignments = await db.userPosition.findMany({
        where: {
          positionId: { in: positionIds },
          ...(options.scope === "global" || !options.projectId
            ? { projectId: null }
            : { OR: [{ projectId: null }, { projectId: options.projectId }] })
        },
        select: { userId: true }
      });
      for (const row of assignments) candidateIds.add(row.userId);
    }
  }
  if (
    options.scope === "global_or_project" &&
    options.projectId &&
    typeof db.projectMember?.findMany === "function"
  ) {
    const members = await db.projectMember.findMany({
      where: { projectId: options.projectId, positionKey: { in: [...roleKeys] } },
      select: { userId: true }
    });
    for (const row of members) candidateIds.add(row.userId);
  }
  if (!candidateIds.size) return [];
  const excluded = new Set(options.excludeUserIds ?? []);
  const ids = [...candidateIds].filter(id => id && !excluded.has(id));
  if (!ids.length) return [];
  if (
    typeof db.position?.findMany === "function" &&
    typeof db.userPosition?.findMany === "function"
  ) {
    const adminPositions = await db.position.findMany({
      where: { key: { in: ["super_admin"] } },
      select: { id: true }
    });
    if (adminPositions.length) {
      const admins = await db.userPosition.findMany({
        where: {
          userId: { in: ids },
          positionId: { in: adminPositions.map(p => p.id) },
          projectId: null
        },
        select: { userId: true }
      });
      for (const row of admins) excluded.add(row.userId);
    }
  }
  const nonAdminIds = ids.filter(id => !excluded.has(id));
  if (!nonAdminIds.length) return [];
  if (typeof db.user?.findMany === "function") {
    const users = await db.user.findMany({
      where: { id: { in: nonAdminIds }, isActive: true },
      select: { id: true }
    });
    return users.map(u => u.id);
  }
  return nonAdminIds;
}

@Injectable()
export class IndependentRejectionNotificationService extends AuditDutyNotificationServiceBase {
  protected readonly noticeKind = INDEPENDENT_REJECTION_NOTIFICATION_KIND;
  protected readonly afterCommitWarnMessage = "独立审核退回与待办短信暂未完成，保留记录以供核对";

  protected override get writeFreezeModules(): readonly OperationalWriteModule[] {
    return ["approval"];
  }

  protected override isNoticeIntentFrozen(intent: AuditLog): boolean {
    const data = intent.metadata as Prisma.JsonObject | null;
    const reviewKind = typeof data?.reviewKind === "string" ? data.reviewKind : "";
    const rawDomain = typeof data?.domain === "string" ? data.domain : "";
    const targetModules = new Set<OperationalWriteModule>();
    switch (reviewKind) {
      case "employee_registration":
        targetModules.add("organization");
        break;
      case "signed_settlement":
        targetModules.add("settlement");
        break;
      case "contract_simple_takeover_cashier":
      case "contract_simple_takeover_finance_review":
      case "contract_simple_takeover_finance":
        targetModules.add("contract");
        targetModules.add("finance");
        break;
      case "contract_simple_takeover_review":
      case "contract_economic_review":
      case "contract_tax_facts":
      case "contract_takeover_correction":
      case "contract_v2_archive":
      case "external_contract_post_approval":
      case "affiliate_contract":
      case "affiliate_company_contract":
      case "owner_contract":
      case "owner_contract_supplement":
        targetModules.add("contract");
        break;
      case "contract_bank_verification":
      case "contract_proxy_execution":
      case "company_transfer":
      case "fund_account":
        targetModules.add("finance");
        break;
      case "spot_procurement_payment":
        targetModules.add("procurement");
        break;
      default:
        break;
    }
    switch (rawDomain) {
      case "employee_onboarding":
        targetModules.add("organization");
        break;
      case "settlement":
        targetModules.add("settlement");
        break;
      case "contract":
      case "seal_archive":
        targetModules.add("contract");
        break;
      case "payment":
      case "payment_execution":
        targetModules.add("payment");
        break;
      case "procurement":
        targetModules.add("procurement");
        break;
      case "expense":
        targetModules.add("expense");
        break;
      case "fund_ledger":
        targetModules.add("finance");
        break;
      default:
        break;
    }
    if (targetModules.size === 0) return false;
    try {
      return [...targetModules].some((module) => this.writeFreeze.isFrozen(module));
    } catch {
      return true;
    }
  }

  constructor(prisma: PrismaService, sms: ApprovalSmsService) {
    super(prisma, sms);
  }

  async queueRejection(tx: Prisma.TransactionClient, input: QueueIndependentRejectionInput): Promise<boolean> {
    const recipientId = input.recipientUserId?.trim();
    if (!recipientId || recipientId === input.actorUserId) return false;
    const inserted = await tx.auditLog.createMany({
      skipDuplicates: true,
      data: [
        {
          id: auditDutyNoticeId(
            INDEPENDENT_REJECTION_NOTIFICATION_KIND,
            "rejected",
            input.reviewKind,
            input.businessId,
            input.eventKey,
            recipientId
          ),
          action: "queued",
          businessType: INDEPENDENT_REJECTION_NOTIFICATION_KIND,
          businessId: input.businessId,
          actorUserId: input.actorUserId,
          metadata: {
            domain: input.domain,
            kind: "rejected",
            reviewKind: input.reviewKind,
            recipientId,
            eventKey: input.eventKey
          }
        }
      ]
    });
    return inserted.count > 0;
  }

  async queueDuty(tx: Prisma.TransactionClient, input: QueueIndependentDutyInput): Promise<boolean> {
    const recipients = [...new Set(input.recipientUserIds.map(id => id?.trim()).filter((id): id is string => Boolean(id)))];
    if (!recipients.length) return false;
    const inserted = await tx.auditLog.createMany({
      skipDuplicates: true,
      data: recipients.map(recipientId => ({
        id: auditDutyNoticeId(
          INDEPENDENT_REJECTION_NOTIFICATION_KIND,
          "duty",
          input.reviewKind,
          input.businessId,
          input.eventKey,
          recipientId
        ),
        action: "queued",
        businessType: INDEPENDENT_REJECTION_NOTIFICATION_KIND,
        businessId: input.businessId,
        actorUserId: input.actorUserId,
        metadata: {
          domain: input.domain,
          kind: "duty",
          reviewKind: input.reviewKind,
          recipientId,
          eventKey: input.eventKey,
          ...(input.stage ? { stage: input.stage } : {})
        }
      }))
    });
    return inserted.count > 0;
  }

  status(businessId: string, actorId: string) {
    return this.readAuditNoticeStatus(businessId, actorId);
  }

  retry(businessId: string, actorId: string, attemptId: string) {
    return this.retryAuditNotice(businessId, actorId, attemptId, { awaitAfterCommit: true });
  }

  protected override resolveManualRemindMatch(intent: AuditLog): DutyManualRemindMatch | undefined {
    const data = intent.metadata as Prisma.JsonObject | null;
    if (!intent.businessId || !data || data.kind !== "duty") return undefined;
    const reviewKind = typeof data.reviewKind === "string" ? data.reviewKind : "";
    if (reviewKind === "employee_registration") {
      return {
        kind: "independent_review",
        independentId: `independent:employee_registration:${intent.businessId}`,
        nodeIndex: data.stage === "chairman_review" ? 1 : 0
      };
    }
    if (reviewKind === "contract_simple_takeover_review") {
      return {
        kind: "independent_review",
        independentId: `independent:takeover_review:${intent.businessId}`,
        nodeIndex: 2
      };
    }
    if (reviewKind === "signed_settlement") {
      return {
        kind: "independent_review",
        independentId: `independent:signed_contract_settlement:${intent.businessId}`,
        nodeIndex: 0
      };
    }
    if (reviewKind === "takeover_correction") {
      return {
        kind: "independent_review",
        independentId: `independent:takeover_correction:${intent.businessId}`,
        nodeIndex: 0
      };
    }
    if (
      reviewKind === "contract_simple_takeover_cashier" ||
      (reviewKind === "contract_simple_takeover_finance" && data.stage === "cashier")
    ) {
      return {
        kind: "independent_review",
        independentId: `independent:takeover_review:${intent.businessId}`,
        nodeIndex: 0
      };
    }
    if (reviewKind === "contract_simple_takeover_finance_review" || reviewKind === "contract_simple_takeover_finance") {
      return {
        kind: "independent_review",
        independentId: `independent:takeover_review:${intent.businessId}`,
        nodeIndex: 1
      };
    }
    if (reviewKind === "contract_v2_archive") {
      return {
        kind: "independent_review",
        independentId: `independent:contract_post_approval:${intent.businessId}`,
        nodeIndex: 2
      };
    }
    if (reviewKind === "external_contract_post_approval") {
      return {
        kind: "independent_review",
        independentId: `independent:external_contract_post_approval:${intent.businessId}`,
        nodeIndex: data.stage === "seal" ? 0 : data.stage === "upload" ? 1 : 2
      };
    }
    if (
      reviewKind === "affiliate_contract" ||
      reviewKind === "affiliate_company_contract" ||
      reviewKind === "owner_contract" ||
      reviewKind === "owner_contract_supplement"
    ) {
      return {
        kind: "independent_review",
        independentId: `independent:${reviewKind}:${intent.businessId}`,
        nodeIndex: 0
      };
    }
    return undefined;
  }

  protected async lockNoticeDuty(tx: Prisma.TransactionClient, businessId: string) {
    const key = `${INDEPENDENT_REJECTION_NOTIFICATION_KIND}:${businessId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  protected async buildNoticeMessage(tx: Prisma.TransactionClient, intent: AuditLog): Promise<DutyDispatchMessage | null> {
    const data = intent.metadata as Prisma.JsonObject | null;
    if (!intent.businessId || typeof data?.recipientId !== "string") return null;
    const recipientId = data.recipientId;
    const reviewKind = typeof data.reviewKind === "string" ? data.reviewKind : "";
    const rawKind = data.kind === "duty" || data.kind === "rejected" ? (data.kind as ApprovalSmsTemplateKind) : "rejected";
    const domain: ApprovalSmsDomain = isApprovalSmsDomain(data.domain)
      ? data.domain
      : resolveSmsDomainFromBusinessType(reviewKind);

    if (rawKind === "duty") {
      if (reviewKind === "signed_settlement") {
        const settlement = await tx.signedContractSettlement.findUnique({
          where: { id: intent.businessId },
          select: { state: true }
        });
        if (!settlement || settlement.state !== "pending_review") return null;
      } else if (reviewKind === "takeover_correction") {
        const correction = await tx.contractTakeoverCorrection.findUnique({
          where: { id: intent.businessId },
          select: { status: true }
        });
        if (!correction || correction.status !== "submitted") return null;
      } else if (
        reviewKind === "contract_simple_takeover_cashier" ||
        (reviewKind === "contract_simple_takeover_finance" && data.stage === "cashier")
      ) {
        const takeover = await tx.contractTakeover.findUnique({
          where: { id: intent.businessId },
          select: { takeoverStatus: true }
        });
        if (!takeover || !["pending_cashier", "pending_finance"].includes(takeover.takeoverStatus)) return null;
      } else if (reviewKind === "contract_simple_takeover_finance_review" || reviewKind === "contract_simple_takeover_finance") {
        const takeover = await tx.contractTakeover.findUnique({
          where: { id: intent.businessId },
          select: { takeoverStatus: true }
        });
        if (!takeover || !["pending_finance_review", "pending_finance"].includes(takeover.takeoverStatus)) return null;
      } else if (reviewKind === "contract_simple_takeover_review") {
        const takeover = await tx.contractTakeover.findUnique({
          where: { id: intent.businessId },
          select: { takeoverStatus: true }
        });
        if (!takeover || takeover.takeoverStatus !== "pending_review") return null;
      } else if (reviewKind === "contract_v2_archive") {
        if (typeof tx.contractV2ArchiveReview?.findFirst === "function") {
          const pending = await tx.contractV2ArchiveReview.findFirst({
            where: { contractVersionId: intent.businessId, status: "pending_confirm" },
            select: { id: true }
          });
          if (!pending) return null;
        }
      } else if (reviewKind === "external_contract_post_approval") {
        if (typeof tx.externalContractApplication?.findUnique === "function") {
          const app = await tx.externalContractApplication.findUnique({
            where: { id: intent.businessId },
            select: { status: true }
          });
          const expectedStatus =
            data.stage === "seal"
              ? "approved_pending_seal"
              : data.stage === "upload"
                ? "seal_approved_pending_archive"
                : "pending_archive_confirm";
          if (!app || app.status !== expectedStatus) return null;
        }
      } else if (reviewKind === "affiliate_contract") {
        if (typeof tx.projectAffiliateContractFact?.findUnique === "function") {
          const fact = await tx.projectAffiliateContractFact.findUnique({
            where: { id: intent.businessId },
            select: { status: true }
          });
          if (!fact || fact.status !== "pending_confirm") return null;
        }
      } else if (reviewKind === "affiliate_company_contract") {
        if (typeof tx.projectAffiliateCompanyContract?.findUnique === "function") {
          const row = await tx.projectAffiliateCompanyContract.findUnique({
            where: { id: intent.businessId },
            select: { status: true }
          });
          if (!row || row.status !== "pending_confirm") return null;
        }
      } else if (reviewKind === "owner_contract") {
        if (typeof tx.projectOwnerContract?.findUnique === "function") {
          const row = await tx.projectOwnerContract.findUnique({
            where: { id: intent.businessId },
            select: { status: true, voidedAt: true }
          });
          if (!row || row.status !== "pending_confirm" || row.voidedAt) return null;
        }
      } else if (reviewKind === "owner_contract_supplement") {
        if (typeof tx.projectOwnerContractSupplement?.findUnique === "function") {
          const row = await tx.projectOwnerContractSupplement.findUnique({
            where: { id: intent.businessId },
            select: { status: true, voidedAt: true }
          });
          if (!row || row.status !== "pending_confirm" || row.voidedAt) return null;
        }
      } else if (reviewKind === "employee_registration") {
        const expectedStatus = data.stage === "chairman_review" ? "chairman_review" : "pending";
        const reg = await tx.employeeRegistration.findUnique({
          where: { id: intent.businessId },
          select: { status: true }
        });
        if (!reg || reg.status !== expectedStatus) return null;
        const requiredRole = expectedStatus === "chairman_review" ? "chairman" : "comprehensive_director";
        if (typeof tx.position?.findUnique === "function" && typeof tx.userPosition?.findFirst === "function") {
          const position = await tx.position.findUnique({
            where: { key: requiredRole },
            select: { id: true }
          });
          if (!position) return null;
          const assigned = await tx.userPosition.findFirst({
            where: { userId: recipientId, positionId: position.id, projectId: null },
            select: { id: true }
          });
          if (!assigned) return null;
        }
      }
    }

    const user = await tx.user.findUnique({
      where: { id: recipientId },
      select: { isActive: true, phone: true }
    });
    if (!user?.isActive) return null;
    return {
      phone: user.phone ?? "",
      smsRoute: { domain, kind: rawKind }
    };
  }
}
