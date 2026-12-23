import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { canPerform, type BusinessAction } from "@jiangkong/shared-domain";

import { activeScopedApprovalDelegatorIds } from "../approval/active-approval-delegations";
import { AuditService } from "../audit/audit.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { assertCanBindPrivateFileInTransaction } from "../file/file-business-binding";
import {
  computePol219AssignedWageExclusionSet,
  strictJcs
} from "./assigned-wage-exclusion-fingerprint";
import {
  assertDateRange,
  assertMoneyWithinPostgresBigInt,
  buildAuthorityFingerprint,
  buildGuaranteeGovernedSubjectKey,
  buildWageGovernedSubjectKey,
  normalizeWageMonth,
  resolveAffiliateDeductionSource,
  type AffiliateDeductionSourceRow,
  type ResolvedAffiliateDeductionSource
} from "./affiliate-clearing-authority.domain";
import {
  AffiliateClearingSelectionRefService,
  type AffiliateClearingSelectionBinding
} from "./affiliate-clearing-selection-ref.service";
import { lockWageConflictBuckets } from "./wage-conflict-lock";
import type {
  AffiliateClearingAuthorityCommandDto,
  AuthorityClearingCaseSelectionDto,
  AuthorityLifecycleDto,
  CreateAffiliateClearingAuthorityDto,
  CreateAssignedWageAuthorityLineDto,
  CreateGuaranteeObligationVersionDto,
  WithdrawAffiliateClearingAuthorityDto
} from "./affiliate-clearing-authority.dto";

type AuthorityTx = Prisma.TransactionClient;
type AuthorityActor = { actualUserId: string; delegatorUserId: string | null; actorIds: string[] };
type AuthorityContract = {
  id: string;
  projectId: string;
  contractReference: string;
  contractName: string;
  affiliateAssignmentId: string;
  affiliateNameSnapshot: string;
  companyEntityNameSnapshot: string;
  companyEntityCreditCodeSnapshot: string;
};
type PublicAuthorityValue = {
  authoritySnapshotRef: string;
  authorityFingerprint: string;
  coverageKind: string;
  status: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
};

export type ResolvedAffiliateClearingAuthority = {
  projectId: string;
  constructionEnterpriseAssignmentId: string;
  category: "assigned_management_salary" | "deposit";
  governedSubjectKey: string;
  authoritativeGrossCapCents: bigint;
  currencyCode: string;
  authorityVersionId: string;
  authoritySnapshotRef: string;
  sourceDiscriminator: "construction_enterprise_assigned_wage" | "construction_enterprise_guarantee";
  coverageKind: "PERSON" | "ROLE_SUMMARY";
  coverageKey: string;
  periodStart: Date | null;
  authorityFingerprint: string;
  authorityLineId?: string;
  authorityLineFingerprint?: string;
  authorityLineEvidenceSha256?: string;
  obligationId?: string;
  obligationFingerprint?: string;
  authorityEvidenceSha256?: string;
  authorityEvidenceManifestSha256?: string;
  personAuthorityKey?: string | null;
  requestedTrancheAmountCents?: bigint;
  legacySource?: ResolvedAffiliateDeductionSource;
};

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AUTHORITY_ACTION_PREFIX = "clearing.authority";
const ROLE_LABELS: Readonly<Record<string, string>> = {
  chairman: "董事长",
  general_manager: "总经理",
  deputy_general_manager: "副总经理",
  project_manager: "项目经理",
  contract_director: "合同部主管",
  contract_staff: "合同员",
  budget_director: "预算部主管",
  budget_staff: "预算员",
  finance_director: "财务主管",
  finance_staff: "出纳",
  finance_accountant: "会计",
  material_director: "物资主管",
  material_staff: "物资员",
  engineering_department_member: "工程部成员",
  engineering_department_director: "工程部主管",
  engineering_director: "工程部主管",
  engineering_foreman: "施工队长",
  engineering_tech: "技术员",
  comprehensive_director: "综合部主管",
  comprehensive_staff: "综合部综合员",
  employee: "员工",
  super_admin: "系统管理员"
};

const SELF_OPERATED_CLEARING_FORBIDDEN_MESSAGE =
  "自营总包项目无外部施工企业，不支持施工企业扣款对账与清分";

async function assertProjectAllowsClearingAuthority(
  client: { project?: { findUnique?: unknown } },
  projectId: string | null | undefined
): Promise<void> {
  if (!projectId || typeof client.project?.findUnique !== "function") {
    return;
  }
  const project = await (
    client.project.findUnique as (args: {
      where: { id: string };
      select: { contractingMode: true };
    }) => Promise<{ contractingMode?: string | null } | null>
  )({
    where: { id: projectId },
    select: { contractingMode: true }
  });
  if (project?.contractingMode === "self_operated") {
    throw new BadRequestException(SELF_OPERATED_CLEARING_FORBIDDEN_MESSAGE);
  }
}

@Injectable()
export class AffiliateClearingAuthorityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: CompanyRoleResolverService,
    private readonly selectionRefs: AffiliateClearingSelectionRefService,
    private readonly audit: AuditService
  ) {}

  async options(actorUserId: string, projectId?: string) {
    await this.assertDirectAction(actorUserId, "clearing.read");
    const contracts = await this.prisma.projectAffiliateCompanyContract.findMany({
      where: { status: "confirmed", ...(projectId ? { projectId } : {}) },
      orderBy: [{ signedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        projectId: true,
        contractReference: true,
        contractName: true,
        affiliateAssignmentId: true,
        affiliateNameSnapshot: true,
        companyEntityNameSnapshot: true,
        companyEntityCreditCodeSnapshot: true
      }
    });
    const options: Array<Record<string, unknown>> = [];
    for (const contract of contracts) {
      const contractFingerprint = this.contractFingerprint(contract);
      const contractSelectionRef = this.selectionRefs.issue(
        this.selectionBinding(actorUserId, contract.id, contractFingerprint, "contract", undefined, 0)
      );
      options.push({
        selectionRef: contractSelectionRef,
        optionKind: "contract",
        label: `${contract.contractName}（${contract.contractReference}）`,
        affiliateName: contract.affiliateNameSnapshot,
        constructionEnterpriseName: contract.companyEntityNameSnapshot
      });

      const roster = await this.prisma.projectRosterMember.findMany({
        where: { projectId: contract.projectId },
        select: { userId: true }
      });
      const users = roster.length
        ? await this.prisma.user.findMany({
            where: { id: { in: roster.map((row) => row.userId) }, isActive: true },
            select: { id: true, name: true },
            orderBy: { name: "asc" }
          })
        : [];
      options.push(
        ...users.map((user) => ({
          selectionRef: this.selectionRefs.issue(
            this.selectionBinding(actorUserId, contract.id, contractFingerprint, "person", user.id, 0)
          ),
          optionKind: "person",
          label: user.name,
          coverageKind: "PERSON"
        }))
      );

      const roles = await this.prisma.projectMember.findMany({
        where: { projectId: contract.projectId },
        select: { positionKey: true },
        distinct: ["positionKey"],
        orderBy: { positionKey: "asc" }
      });
      options.push(
        ...roles.flatMap((role) => {
          const label = ROLE_LABELS[role.positionKey];
          if (!label) return [];
          return [{
          selectionRef: this.selectionRefs.issue(
            this.selectionBinding(actorUserId, contract.id, contractFingerprint, "role", role.positionKey, 0)
          ),
          optionKind: "role",
          label,
          coverageKind: "ROLE_SUMMARY"
          }];
        })
      );
    }

    const authorityVersions = await this.prisma.affiliateClearingAuthorityVersion.findMany({
      where: { status: "confirmed", ...(projectId ? { projectId } : {}) },
      orderBy: [{ effectiveFrom: "desc" }, { id: "desc" }],
      select: {
        id: true,
        projectId: true,
        constructionEnterpriseAssignmentId: true,
        authoritySnapshotRef: true,
        authorityFingerprint: true,
        coverageKind: true,
        versionNo: true,
        effectiveFrom: true,
        effectiveTo: true
      }
    });
    const now = new Date();
    const legacyDeductions = await this.prisma.projectUpstreamFundFact.findMany({
      where: {
        ...(projectId ? { projectId } : {}),
        factType: "affiliate_deduction",
        entryKind: "original",
        status: "confirmed",
        confirmedByUserId: { not: null },
        confirmedAt: { not: null }
      },
      select: {
        id: true,
        projectId: true,
        factType: true,
        entryKind: true,
        adjustsFactId: true,
        effectDirection: true,
        occurredAt: true,
        amountCents: true,
        counterpartyName: true,
        basisType: true,
        deductionCategory: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true,
        description: true,
        evidenceFileId: true,
        documentVersion: true,
        fileContentSha256Snapshot: true,
        confirmedByUserId: true,
        confirmedAt: true
      }
    }) as AffiliateDeductionSourceRow[];
    for (const authority of authorityVersions) {
      if (!isEffective(authority.effectiveFrom, authority.effectiveTo, now)) continue;
      const wageLines = await this.prisma.assignedWageAuthorityLine.findMany({
        where: { authorityVersionId: authority.id },
        orderBy: [{ wageMonth: "desc" }, { coverageKey: "asc" }],
        select: { coverageKey: true, coverageKind: true, wageMonth: true, grossCapCents: true, evidenceLevel: true, personNameSnapshot: true, roleNameSnapshot: true }
      });
      options.push(
        ...wageLines.map((line) => ({
          selectionRef: this.selectionRefs.issue(
            this.selectionBinding(actorUserId, authority.id, authority.authorityFingerprint, "wage", line.coverageKey, authority.versionNo ?? 1, line.grossCapCents)
          ),
          optionKind: "assigned_wage",
          label: line.coverageKind === "PERSON"
            ? line.personNameSnapshot ?? "派驻人员工资"
            : line.roleNameSnapshot ?? "岗位汇总工资",
          coverageKind: line.coverageKind,
          period: line.wageMonth.toISOString().slice(0, 7),
          grossCapCents: line.grossCapCents.toString(),
          evidenceLevel: line.evidenceLevel
        }))
      );
      for (const line of wageLines) {
        if (line.coverageKind !== "ROLE_SUMMARY") continue;
        const candidates = legacyDeductions.filter((fact) =>
          fact.projectId === authority.projectId &&
          fact.affiliateAssignmentId === authority.constructionEnterpriseAssignmentId &&
          fact.deductionCategory === "management_fee" &&
          fact.amountCents === line.grossCapCents &&
          fact.occurredAt.getUTCFullYear() === line.wageMonth.getUTCFullYear() &&
          fact.occurredAt.getUTCMonth() === line.wageMonth.getUTCMonth()
        );
        if (candidates.length !== 1) continue;
        options.push({
          selectionRef: this.selectionRefs.issue(
            this.selectionBinding(actorUserId, authority.id, authority.authorityFingerprint, "takeover", `${line.coverageKey}:${candidates[0]!.id}`, authority.versionNo, candidates[0]!.amountCents)
          ),
          optionKind: "historical_takeover",
          label: `历史岗位汇总扣款（${line.wageMonth.toISOString().slice(0, 7)}）`,
          coverageKind: line.coverageKind,
          period: line.wageMonth.toISOString().slice(0, 7),
          grossCapCents: line.grossCapCents.toString(),
          evidenceLevel: line.evidenceLevel,
          sourceEvidenceLevel: "A",
          source: "已确认历史扣款"
        });
      }
      const obligations = await this.prisma.guaranteeObligationVersion.findMany({
        where: { authorityVersionId: authority.id, enabled: true },
        orderBy: { obligationId: "asc" },
        select: { obligationId: true, capCents: true, effectiveFrom: true, effectiveTo: true, obligationFingerprint: true, evidenceLevel: true }
      });
      options.push(
        ...obligations.filter((obligation) => isEffective(obligation.effectiveFrom, obligation.effectiveTo, now)).map((obligation) => ({
          selectionRef: this.selectionRefs.issue(
            this.selectionBinding(actorUserId, authority.id, authority.authorityFingerprint, "guarantee", obligation.obligationId, 1)
          ),
          optionKind: "guarantee",
          label: "保证金义务",
          grossCapCents: obligation.capCents.toString(),
          evidenceLevel: obligation.evidenceLevel
        }))
      );
      for (const obligation of obligations.filter((item) => isEffective(item.effectiveFrom, item.effectiveTo, now))) {
        const candidates = legacyDeductions.filter((fact) =>
          fact.projectId === authority.projectId &&
          fact.affiliateAssignmentId === authority.constructionEnterpriseAssignmentId &&
          fact.deductionCategory === "deposit" &&
          fact.amountCents === obligation.capCents
        );
        if (candidates.length !== 1) continue;
        options.push({
          selectionRef: this.selectionRefs.issue(
            this.selectionBinding(actorUserId, authority.id, authority.authorityFingerprint, "takeover", `obligation:${obligation.obligationId}:${candidates[0]!.id}`, authority.versionNo, candidates[0]!.amountCents)
          ),
          optionKind: "historical_takeover",
          label: "历史保证金扣款",
          coverageKind: authority.coverageKind,
          grossCapCents: obligation.capCents.toString(),
          evidenceLevel: obligation.evidenceLevel,
          sourceEvidenceLevel: "A",
          source: "已确认历史扣款"
        });
      }
    }
    return { options };
  }

  async allocationOptions(actorUserId: string, caseId: string) {
    await this.assertDirectAction(actorUserId, "clearing.read");
    const clearingCase = await this.prisma.clearingCase.findUnique({ where: { id: caseId } });
    if (!clearingCase) {
      return {
        options: [],
        coverageOptions: [],
        priorEconomicAllocationOptions: [],
        authorityCapOptions: []
      };
    }
    const authorityVersionId = clearingCase.authorityVersionId ?? clearingCase.id;
    const authorityFingerprint =
      clearingCase.authoritySnapshotRef ?? clearingCase.id;
    const sourceBinding = (
      purpose: AffiliateClearingSelectionBinding["purpose"],
      selectedKey: string
    ): AffiliateClearingSelectionBinding => ({
      actorUserId,
      authorityVersionId,
      authorityFingerprint,
      clearingCaseId: clearingCase.id,
      purpose,
      selectedKey,
      revision: clearingCase.revision
    });
    const versions = await this.prisma.clearingEventVersion.findMany({
      where: {
        clearingCaseId: caseId,
        confirmation: { isNot: null },
        clearingEvent: { workflowStatus: "confirmed" }
      },
      include: { clearingEvent: true, confirmation: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    const versionIds = versions.map((version) => version.id);
    const versionCapacityRows = versionIds.length
      ? await this.prisma.$queryRaw<Array<{
          id: string;
          remaining: bigint;
          usable: bigint;
        }>>(Prisma.sql`
          SELECT source.id,
            (source."amountCents" - COALESCE(SUM(
              CASE WHEN allocation."reversesAllocationId" IS NULL
                THEN allocation."amountCents" ELSE -allocation."amountCents" END
            ), 0))::bigint AS remaining,
            (source."amountCents" - COALESCE(SUM(
              CASE WHEN allocation."reversesAllocationId" IS NULL
                THEN allocation."amountCents" ELSE -allocation."amountCents" END
            ), 0) - CASE WHEN source_event.kind = 'withheld'
              THEN public."pol275_active_coverage_occupancy"(source.id) ELSE 0 END
            )::bigint AS usable
          FROM "ClearingEventVersion" source
          JOIN "ClearingEvent" source_event
            ON source_event.id = source."clearingEventId"
          JOIN "ClearingConfirmation" source_confirmation
            ON source_confirmation."eventVersionId" = source.id
          LEFT JOIN "ClearingAllocation" allocation
            ON allocation."sourceEventVersionId" = source.id
          WHERE source.id IN (${Prisma.join(versionIds)})
            AND source_event."workflowStatus" = 'confirmed'
            AND NOT EXISTS (
              SELECT 1
              FROM "ClearingAllocation" returned_allocation
              JOIN "ClearingEventVersion" returned_version
                ON returned_version.id = returned_allocation."eventVersionId"
              JOIN "ClearingEvent" returned_event
                ON returned_event.id = returned_version."clearingEventId"
              JOIN "ClearingConfirmation" returned_confirmation
                ON returned_confirmation."eventVersionId" = returned_version.id
              WHERE returned_allocation."sourceEventVersionId" = source.id
                AND returned_allocation."reversesAllocationId" IS NULL
                AND returned_event.kind = 'returned'
                AND returned_event."workflowStatus" = 'confirmed'
                AND returned_version."payloadSnapshot"
                  -> 'reconciliationIntent' ->> 'schema'
                  = 'clearing_reconciliation_intent/V1'
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(
                    returned_version."payloadSnapshot"
                      -> 'reconciliationIntent' -> 'eventAllocations'
                  ) frozen_plan
                  WHERE frozen_plan ->> 'clearingAllocationId' = returned_allocation.id
                    AND frozen_plan -> 'frozenSource' ->> 'kind' = 'prior_economic_event'
                )
            )
          GROUP BY source.id, source."amountCents", source_event.kind
        `)
      : [];
    const versionCapacityById = new Map(
      versionCapacityRows.map((row) => [row.id, row])
    );
    const options: Array<Record<string, unknown>> = [];
    for (const version of versions) {
      if (!version.confirmation || !["withheld", "final_confirmed", "supplemental"].includes(version.clearingEvent.kind)) continue;
      const capacity = versionCapacityById.get(version.id);
      if (!capacity) continue;
      const remaining = version.clearingEvent.kind === "withheld"
        ? capacity.usable
        : capacity.remaining;
      if (remaining <= 0n) continue;
      options.push({
        selectionRef: this.selectionRefs.issue(sourceBinding("allocation", version.id)),
        sourceKind: version.clearingEvent.kind,
        amountCents: version.amountCents.toString(),
        remainingCents: remaining.toString(),
        evidenceLevel: version.evidenceLevel
      });
    }

    const coverages = await this.prisma.clearingReconciliationCoverage.findMany({
      where: {
        clearingCaseId: caseId,
        withheldEventVersion: {
          confirmation: { isNot: null },
          clearingEvent: { workflowStatus: "confirmed", kind: "withheld" }
        }
      },
      include: {
        withheldEventVersion: {
          include: { clearingEvent: true, confirmation: true }
        }
      },
      orderBy: [{ confirmedAt: "asc" }, { id: "asc" }]
    });
    const coverageIds = coverages.map((coverage) => coverage.id);
    const coverageCapacityRows = coverageIds.length
      ? await this.prisma.$queryRaw<Array<{ id: string; remaining: bigint }>>(Prisma.sql`
          SELECT coverage.id,
            (coverage."amountCents" - COALESCE(SUM(
              CASE WHEN resolution."entryKind" = 'resolution'
                THEN line."amountCents" ELSE -line."amountCents" END
            ), 0))::bigint AS remaining
          FROM "ClearingReconciliationCoverage" coverage
          JOIN "ClearingEventVersion" source
            ON source.id = coverage."withheldEventVersionId"
          JOIN "ClearingEvent" source_event
            ON source_event.id = source."clearingEventId"
          JOIN "ClearingConfirmation" source_confirmation
            ON source_confirmation."eventVersionId" = source.id
          LEFT JOIN "ClearingReconciliationResolutionLine" line
            ON line."coverageId" = coverage.id
          LEFT JOIN "ClearingReconciliationResolution" resolution
            ON resolution.id = line."resolutionId"
          WHERE coverage.id IN (${Prisma.join(coverageIds)})
            AND source_event.kind = 'withheld'
            AND source_event."workflowStatus" = 'confirmed'
          GROUP BY coverage.id, coverage."amountCents"
        `)
      : [];
    const coverageCapacityById = new Map(
      coverageCapacityRows.map((row) => [row.id, row.remaining])
    );
    const coverageOptions = coverages.flatMap((coverage) => {
      const remaining = coverageCapacityById.get(coverage.id);
      if (
        remaining === undefined ||
        remaining <= 0n ||
        !coverage.withheldEventVersion.confirmation ||
        coverage.withheldEventVersion.clearingEvent.workflowStatus !== "confirmed" ||
        coverage.withheldEventVersion.clearingEvent.kind !== "withheld"
      ) {
        return [];
      }
      return [{
        selectionRef: this.selectionRefs.issue(sourceBinding("coverage", coverage.id)),
        reconciliationRevisionId: coverage.reconciliationRevisionId,
        amountCents: coverage.amountCents.toString(),
        remainingCents: remaining.toString(),
        evidenceLevel: coverage.withheldEventVersion.evidenceLevel
      }];
    });

    const economicAllocations = await this.prisma.clearingAllocation.findMany({
      where: {
        reversesAllocationId: null,
        eventVersion: {
          clearingCaseId: caseId,
          confirmation: { isNot: null },
          clearingEvent: {
            workflowStatus: "confirmed",
            kind: { in: ["final_confirmed", "supplemental"] }
          }
        }
      },
      include: {
        eventVersion: {
          include: {
            clearingEvent: true,
            confirmation: true,
            impactLinks: true
          }
        }
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    const eligibleEconomicAllocations = economicAllocations.filter((allocation) => {
      const impacts = allocation.eventVersion.impactLinks.filter((impact) =>
        impact.sourceImpactKey === "original:confirmed-cost" ||
        impact.sourceImpactKey ===
          "original:construction-enterprise-funds-decrease"
      );
      return allocation.eventVersion.confirmation &&
        allocation.eventVersion.clearingEvent.workflowStatus === "confirmed" &&
        impacts.length === 2 &&
        new Set(impacts.map((impact) => impact.sourceImpactKey)).size === 2 &&
        new Set(impacts.map((impact) => impact.operatingFactId)).size === 1;
    });
    const economicAllocationIds = eligibleEconomicAllocations.map(
      (allocation) => allocation.id
    );
    const economicCapacityRows = economicAllocationIds.length
      ? await this.prisma.$queryRaw<Array<{ id: string; remaining: bigint }>>(Prisma.sql`
          SELECT original.id,
            (original."amountCents"
              - COALESCE((
                  SELECT SUM(direct_reversal."amountCents")
                  FROM "ClearingAllocation" direct_reversal
                  WHERE direct_reversal."reversesAllocationId" = original.id
                ), 0)
              - COALESCE((
                  SELECT SUM(
                    returned_allocation."amountCents" - COALESCE((
                      SELECT SUM(return_reversal."amountCents")
                      FROM "ClearingAllocation" return_reversal
                      WHERE return_reversal."reversesAllocationId" = returned_allocation.id
                    ), 0)
                  )
                  FROM "ClearingAllocation" returned_allocation
                  JOIN "ClearingEventVersion" returned_version
                    ON returned_version.id = returned_allocation."eventVersionId"
                  JOIN "ClearingEvent" returned_event
                    ON returned_event.id = returned_version."clearingEventId"
                  JOIN "ClearingConfirmation" returned_confirmation
                    ON returned_confirmation."eventVersionId" = returned_version.id
                  WHERE returned_event.kind = 'returned'
                    AND returned_event."workflowStatus" = 'confirmed'
                    AND returned_allocation."reversesAllocationId" IS NULL
                    AND EXISTS (
                      SELECT 1
                      FROM jsonb_array_elements(
                        returned_version."payloadSnapshot"
                          -> 'reconciliationIntent' -> 'eventAllocations'
                      ) frozen_plan
                      WHERE frozen_plan ->> 'clearingAllocationId' = returned_allocation.id
                        AND frozen_plan -> 'frozenSource' ->> 'kind' = 'prior_economic_event'
                        AND frozen_plan -> 'frozenSource' ->> 'sourceClearingAllocationId' = original.id
                    )
                ), 0)
            )::bigint AS remaining
          FROM "ClearingAllocation" original
          JOIN "ClearingEventVersion" source
            ON source.id = original."eventVersionId"
          JOIN "ClearingEvent" source_event
            ON source_event.id = source."clearingEventId"
          JOIN "ClearingConfirmation" source_confirmation
            ON source_confirmation."eventVersionId" = source.id
          WHERE original.id IN (${Prisma.join(economicAllocationIds)})
            AND original."reversesAllocationId" IS NULL
            AND source_event."workflowStatus" = 'confirmed'
            AND NOT EXISTS (
              SELECT 1
              FROM "ClearingAllocation" legacy_return
              JOIN "ClearingEventVersion" legacy_version
                ON legacy_version.id = legacy_return."eventVersionId"
              JOIN "ClearingEvent" legacy_event
                ON legacy_event.id = legacy_version."clearingEventId"
              JOIN "ClearingConfirmation" legacy_confirmation
                ON legacy_confirmation."eventVersionId" = legacy_version.id
              WHERE legacy_return."sourceEventVersionId" = source.id
                AND legacy_return."reversesAllocationId" IS NULL
                AND legacy_event.kind = 'returned'
                AND legacy_event."workflowStatus" = 'confirmed'
                AND legacy_version."payloadSnapshot"
                  -> 'reconciliationIntent' ->> 'schema'
                  IS DISTINCT FROM 'clearing_reconciliation_intent/V1'
            )
        `)
      : [];
    const economicCapacityById = new Map(
      economicCapacityRows.map((row) => [row.id, row.remaining])
    );
    const priorEconomicAllocationOptions = eligibleEconomicAllocations.flatMap(
      (allocation) => {
        const remaining = economicCapacityById.get(allocation.id);
        if (remaining === undefined || remaining <= 0n) return [];
        return [{
          selectionRef: this.selectionRefs.issue(
            sourceBinding("prior_economic_allocation", allocation.id)
          ),
          sourceKind: allocation.eventVersion.clearingEvent.kind,
          amountCents: allocation.amountCents.toString(),
          remainingCents: remaining.toString(),
          evidenceLevel: allocation.eventVersion.evidenceLevel
        }];
      }
    );
    const authorityCapOptions = [];
    if (
      clearingCase.authorityVersionId &&
      clearingCase.authoritySnapshotRef &&
      clearingCase.sourceDiscriminator &&
      clearingCase.authoritativeGrossCapCents > 0n
    ) {
      const [capacity] = await this.prisma.$queryRaw<Array<{ remaining: bigint }>>(
        Prisma.sql`
          SELECT (${clearingCase.authoritativeGrossCapCents}::bigint - COALESCE(SUM(
            CASE WHEN allocation."reversesAllocationId" IS NULL
              THEN allocation."amountCents" ELSE -allocation."amountCents" END
          ), 0))::bigint AS remaining
          FROM "ClearingAllocation" allocation
          JOIN "ClearingEventVersion" version
            ON version.id = allocation."eventVersionId"
          WHERE version."clearingCaseId" = ${clearingCase.id}
            AND allocation."sourceKind" = 'authority_cap'
        `
      );
      const remaining = capacity?.remaining ?? clearingCase.authoritativeGrossCapCents;
      if (remaining > 0n) {
        authorityCapOptions.push({
          selectionRef: this.selectionRefs.issue(
            sourceBinding("allocation", clearingCase.id)
          ),
          sourceKind: "authority_cap",
          amountCents: clearingCase.authoritativeGrossCapCents.toString(),
          remainingCents: remaining.toString()
        });
      }
    }
    return {
      options,
      coverageOptions,
      priorEconomicAllocationOptions,
      authorityCapOptions
    };
  }

  async createAuthority(actorUserId: string, input: CreateAffiliateClearingAuthorityDto) {
    validateAuthorityCommand(input);
    if (input.expectedRevision !== 0) throw new ConflictException("新建名册版本的起始版本号须为 0，请刷新页面后重试");
    if (!Array.isArray(input.wageLines) || !Array.isArray(input.guaranteeObligations)) {
      throw new BadRequestException("权威版本必须同时提供工资行和保证金义务数组");
    }
    if (!input.wageLines.length && !input.guaranteeObligations.length) {
      throw new BadRequestException("权威版本至少需要一条工资行或一项保证金义务");
    }
    const effectiveFrom = parseDate(input.effectiveFrom, "权威版本生效日");
    const effectiveTo = input.effectiveTo ? parseDate(input.effectiveTo, "权威版本失效日") : null;
    assertDateRange(effectiveFrom, effectiveTo);
    const identity = await this.resolveIdentity(actorUserId, input.delegatorUserId, "clearing.prepare", "clearing_authority", "new");

    return this.serializable(async (tx) => {
      const existing = await tx.affiliateClearingAuthorityVersion.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      const requestFingerprint = buildAuthorityFingerprint({ action: "create", input });
      if (existing) {
        if (existing.requestFingerprint !== requestFingerprint) throw new ConflictException("该操作编号已用于其他请求，请刷新页面后重新提交");
        return this.publicAuthority(existing);
      }

      const contract = await this.findContractBySelection(actorUserId, input.contractSelectionRef, tx);
      if (!contract) throw new ConflictException("所选权威来源已失效，请刷新列表后重新选择");
      await assertProjectAllowsClearingAuthority(tx, contract.projectId);
      const assignment = await tx.projectAffiliateAssignment.findFirst({
        where: {
          id: contract.affiliateAssignmentId,
          projectId: contract.projectId,
          assignmentKind: "external_affiliate"
        }
      });
      if (!assignment) throw new ConflictException("挂靠施工企业 assignment 不存在，权威来源必须失败关闭");
      const previous = await tx.affiliateClearingAuthorityVersion.findFirst({
        where: { affiliateCompanyContractId: contract.id },
        orderBy: { versionNo: "desc" },
        select: { id: true, versionNo: true, status: true }
      });
      if (previous && ["draft", "submitted"].includes(previous.status)) {
        throw new ConflictException("同一协议已有未完成权威版本，必须先完成或退回后再建立新版本");
      }
      if (typeof input.evidenceRef !== "string" || !input.evidenceRef.trim()) {
        throw new BadRequestException("证据文件编号必须是有效字符串");
      }
      const evidence = await assertCanBindPrivateFileInTransaction(tx, {
        fileId: input.evidenceRef,
        actorUserId: identity.actualUserId,
        requireValidSha256: true,
        notFoundError: () =>
          new ConflictException("证据文件缺少服务端 SHA-256，权威来源必须失败关闭"),
        inactiveError: () =>
          new ConflictException("证据文件当前不可用，权威来源必须失败关闭"),
        sha256Error: () =>
          new ConflictException("证据文件缺少服务端 SHA-256，权威来源必须失败关闭"),
        forbiddenError: () =>
          new ForbiddenException("权威来源证据文件必须由当前办理人本人上传"),
        alreadyBoundError: () =>
          new ConflictException("该证据文件已绑定其他业务记录，不能作为权威来源依据")
      });
      const evidenceSha256 = evidence.contentSha256!;

      const people = await this.resolvePeople(tx, contract.projectId);
      const roles = await this.resolveRoleCategories(tx, contract.projectId);
      const resolvedWageLines = await Promise.all(input.wageLines.map((line) =>
        this.resolveWageLine(actorUserId, contract, people, roles, line, tx)
      ));
      const coverageKinds = new Set(resolvedWageLines.map((line) => line.coverageKind));
      if (coverageKinds.size > 1) throw new ConflictException("同一份名册版本中不能同时混用“按人”与“按岗位汇总”两种口径");
      const coverageKind = resolvedWageLines[0]?.coverageKind ?? "ROLE_SUMMARY";
      const versionNo = (previous?.versionNo ?? 0) + 1;
      const authorityId = randomUUID();
      const resolvedGuarantees = input.guaranteeObligations.map((obligation) =>
        this.resolveGuarantee(actorUserId, contract, obligation, effectiveFrom, effectiveTo)
      );
      const authorityFingerprint = buildAuthorityFingerprint({
        authorityId,
        projectId: contract.projectId,
        assignmentId: assignment.id,
        contractId: contract.id,
        effectiveFrom,
        effectiveTo,
        coverageKind,
        evidenceSha256,
        lines: resolvedWageLines,
        guarantees: resolvedGuarantees
      });
      const parent = await tx.affiliateClearingAuthorityVersion.create({
        data: {
          id: authorityId,
          projectId: contract.projectId,
          constructionEnterpriseAssignmentId: assignment.id,
          affiliateCompanyContractId: contract.id,
          protocolNameSnapshot: contract.contractName,
          protocolReferenceSnapshot: contract.contractReference,
          assignmentNameSnapshot: assignment.affiliateNameSnapshot,
          assignmentCreditCodeSnapshot: assignment.affiliateCreditCodeSnapshot,
          versionNo,
          supersedesVersionId: previous?.id ?? null,
          effectiveFrom,
          effectiveTo,
          coverageKind,
          evidenceFileId: evidence.id,
          evidenceSha256,
          evidenceManifestSha256: buildAuthorityFingerprint({ evidenceSha256, lines: resolvedWageLines, guarantees: resolvedGuarantees }),
          status: "draft",
          authoritySnapshotRef: `acv_${authorityFingerprint.slice(0, 24)}`,
          authorityFingerprint,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          createdByUserId: identity.actualUserId
        }
      });
      for (const line of resolvedWageLines) {
        await tx.assignedWageAuthorityLine.create({
          data: {
            ...line,
            authorityVersionId: parent.id,
            projectId: parent.projectId,
            constructionEnterpriseAssignmentId: parent.constructionEnterpriseAssignmentId,
            affiliateCompanyContractId: parent.affiliateCompanyContractId,
            evidenceSha256,
            lineFingerprint: buildAuthorityFingerprint({ parent: parent.id, line })
          }
        });
      }
      for (const obligation of resolvedGuarantees) {
        await tx.guaranteeObligationVersion.create({
          data: {
            ...obligation,
            authorityVersionId: parent.id,
            projectId: parent.projectId,
            constructionEnterpriseAssignmentId: parent.constructionEnterpriseAssignmentId,
            affiliateCompanyContractId: parent.affiliateCompanyContractId,
            evidenceSha256,
            createdByUserId: identity.actualUserId,
            obligationFingerprint: buildAuthorityFingerprint({ parent: parent.id, obligation })
          }
        });
      }
      await this.audit.record(tx, {
        action: `${AUTHORITY_ACTION_PREFIX}.create`,
        actorUserId: identity.actualUserId,
        businessType: "affiliate_clearing_authority",
        businessId: parent.id,
        metadata: { authoritySnapshotRef: parent.authoritySnapshotRef, authorityFingerprint: parent.authorityFingerprint }
      });
      return this.publicAuthority(
        parent,
        resolvedWageLines.length ? "construction_enterprise_assigned_wage" : "construction_enterprise_guarantee"
      );
    });
  }

  async submitAuthority(actorUserId: string, authorityId: string, input: AuthorityLifecycleDto) {
    return this.transition(actorUserId, authorityId, input, "submitted");
  }

  async confirmAuthority(actorUserId: string, authorityId: string, input: AuthorityLifecycleDto) {
    const identity = await this.resolveIdentity(actorUserId, input.delegatorUserId, "clearing.confirm", "clearing_authority", authorityId);
    return this.serializable(async (tx) => {
      const authority = await tx.affiliateClearingAuthorityVersion.findUnique({ where: { id: authorityId } });
      if (!authority) throw new NotFoundException("权威版本不存在，请刷新后重试");
      await assertProjectAllowsClearingAuthority(tx, authority.projectId);
      if (authority.status !== "submitted") throw new ConflictException("只有 submitted 权威版本可以确认");
      if (new Set([authority.createdByUserId, authority.submittedByUserId]).has(identity.actualUserId) || identity.actorIds.some((id) => [authority.createdByUserId, authority.submittedByUserId].includes(id))) {
        throw new ConflictException("权威版本确认人与经办/提交人重叠，SoD 冲突");
      }
      const [lines, obligations, contract] = await Promise.all([
        tx.assignedWageAuthorityLine.findMany({ where: { authorityVersionId: authority.id } }),
        tx.guaranteeObligationVersion.findMany({ where: { authorityVersionId: authority.id } }),
        tx.projectAffiliateCompanyContract.findUnique({ where: { id: authority.affiliateCompanyContractId } })
      ]);
      if (!lines.length && !obligations.length) throw new ConflictException("权威版本缺少冻结工资或保证金事实，禁止确认");
      if (lines.length) {
        if (
          !contract ||
          contract.status !== "confirmed" ||
          contract.projectId !== authority.projectId ||
          lines.some((line) =>
            line.authorityVersionId !== authority.id ||
            line.projectId !== authority.projectId ||
            line.affiliateCompanyContractId !== contract.id
          )
        ) {
          throw new ConflictException("工资权威行与已确认公司合同范围不一致，必须失败关闭");
        }
        await lockWageConflictBuckets(tx, lines.map((line) => ({
          projectId: line.projectId,
          wageMonth: line.wageMonth
        })));
        await this.assertNoActivatedHistoricalWageSummaryConflict(
          tx,
          contract.companyEntityId,
          lines
        );
        for (const line of lines) await this.assertNoCanonicalWageConflict(tx, line);
      }
      const updated = await tx.affiliateClearingAuthorityVersion.update({
        where: { id: authority.id },
        data: { status: "confirmed", confirmedByUserId: identity.actualUserId, confirmedAt: new Date() }
      });
      await this.audit.record(tx, {
        action: `${AUTHORITY_ACTION_PREFIX}.confirm`,
        actorUserId: identity.actualUserId,
        businessType: "affiliate_clearing_authority",
        businessId: authority.id,
        metadata: { authoritySnapshotRef: authority.authoritySnapshotRef }
      });
      return this.publicAuthority(updated);
    });
  }

  async returnAuthority(actorUserId: string, authorityId: string, input: AuthorityLifecycleDto) {
    const reason = requiredText(input.reason, "退回原因不能为空");
    return this.transition(actorUserId, authorityId, input, "returned", reason);
  }

  async withdrawAuthority(
    actorUserId: string,
    authorityId: string,
    input?: WithdrawAffiliateClearingAuthorityDto
  ) {
    const rawReason = typeof input?.reason === "string" ? input.reason.trim() : "";
    if (rawReason.length > 500) {
      throw new BadRequestException("撤回原因不能超过 500 字");
    }
    const reason = rawReason || null;
    const identity = await this.resolveIdentity(
      actorUserId,
      input?.delegatorUserId,
      "clearing.submit",
      "clearing_authority",
      authorityId
    );
    return this.serializable(async (tx) => {
      if (typeof tx.$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "AffiliateClearingAuthorityVersion" WHERE "id" = ${authorityId} FOR UPDATE
        `);
      }
      const authority = await tx.affiliateClearingAuthorityVersion.findUnique({ where: { id: authorityId } });
      if (!authority) throw new NotFoundException("权威版本不存在，请刷新后重试");
      await assertProjectAllowsClearingAuthority(tx, authority.projectId);
      if (authority.status !== "submitted") {
        throw new ConflictException("只有已提交待复核的清算核定版本可以撤回；已确认或草稿版本不可撤回");
      }
      const submitterId = authority.submittedByUserId ?? authority.createdByUserId;
      if (submitterId !== identity.actualUserId) {
        throw new ForbiddenException("仅原提交发起人本人可撤回该施工企业清算核定版本");
      }
      const updated = await tx.affiliateClearingAuthorityVersion.update({
        where: { id: authority.id },
        data: {
          status: "draft",
          submittedByUserId: null,
          submittedAt: null,
          returnReason: reason
        }
      });
      await this.audit.record(tx, {
        action: `${AUTHORITY_ACTION_PREFIX}.withdraw`,
        actorUserId: identity.actualUserId,
        businessType: "affiliate_clearing_authority",
        businessId: authority.id,
        metadata: {
          authoritySnapshotRef: authority.authoritySnapshotRef,
          reason
        }
      });
      return this.publicAuthority(updated);
    });
  }

  async resolveCaseSelection(
    actorUserId: string,
    input: AuthorityClearingCaseSelectionDto,
    category: "assigned_management_salary" | "deposit",
    tx?: AuthorityTx
  ): Promise<ResolvedAffiliateClearingAuthority> {
    validateAuthorityCommand(input);
    if (input.expectedRevision !== 0) throw new ConflictException("新建清算事项的起始版本号须为 0，请刷新页面后重试");
    if (!input.delegatorUserId) await this.assertDirectAction(actorUserId, "clearing.prepare");
    const now = new Date();
    const selectionActorIds = Array.from(new Set(
      [actorUserId, input.delegatorUserId]
        .map((id) => id?.trim())
        .filter((id): id is string => Boolean(id))
    ));
    const matchesSelection = (authorityVersionId: string, authorityFingerprint: string, purpose: AffiliateClearingSelectionBinding["purpose"], selectedKey: string, revision: number, amountCents?: bigint) =>
      selectionActorIds.some((selectionActorId) => this.selectionRefs.matches(
        input.selectionRef,
        this.selectionBinding(selectionActorId, authorityVersionId, authorityFingerprint, purpose, selectedKey, revision, amountCents),
        now
      ));
    const database = tx ?? this.prisma;
    const authorities = await database.affiliateClearingAuthorityVersion.findMany({ where: { status: "confirmed" } });
    const sourceClient = (database as unknown as {
      projectUpstreamFundFact?: {
        findMany: (args: unknown) => Promise<AffiliateDeductionSourceRow[]>;
      };
    }).projectUpstreamFundFact;
    const legacyDeductions = sourceClient
      ? await sourceClient.findMany({
          where: {
            factType: "affiliate_deduction",
            entryKind: "original",
            status: "confirmed",
            confirmedByUserId: { not: null },
            confirmedAt: { not: null }
          },
          select: {
            id: true,
            projectId: true,
            factType: true,
            entryKind: true,
            adjustsFactId: true,
            effectDirection: true,
            occurredAt: true,
            amountCents: true,
            counterpartyName: true,
            basisType: true,
            deductionCategory: true,
            affiliateAssignmentId: true,
            affiliateBusinessPartyVersionId: true,
            affiliateNameSnapshot: true,
            description: true,
            evidenceFileId: true,
            documentVersion: true,
            fileContentSha256Snapshot: true,
            confirmedByUserId: true,
            confirmedAt: true
          }
        })
      : [];
    for (const authority of authorities) {
      if (!isEffective(authority.effectiveFrom, authority.effectiveTo, now)) continue;
      if (category === "assigned_management_salary") {
        const lines = await database.assignedWageAuthorityLine.findMany({ where: { authorityVersionId: authority.id } });
        for (const line of lines) {
          const legacyCandidates = line.coverageKind === "ROLE_SUMMARY"
            ? legacyDeductions.filter((fact) =>
              fact.projectId === authority.projectId &&
              fact.affiliateAssignmentId === authority.constructionEnterpriseAssignmentId &&
              fact.deductionCategory === "management_fee" &&
              fact.amountCents === line.grossCapCents &&
              fact.occurredAt.getUTCFullYear() === line.wageMonth.getUTCFullYear() &&
              fact.occurredAt.getUTCMonth() === line.wageMonth.getUTCMonth()
            )
            : [];
          if (matchesSelection(authority.id, authority.authorityFingerprint, "wage", line.coverageKey, authority.versionNo, line.grossCapCents)) {
            await this.assertSelectionAction(actorUserId, input.delegatorUserId, authority.projectId, database);
            if (legacyCandidates.length) throw new ConflictException("已存在匹配的历史扣款记录，请直接选择对应历史来源，不要重复登记");
          } else {
            if (line.coverageKind !== "ROLE_SUMMARY") continue;
            const candidates = legacyCandidates;
            const legacy = candidates.length === 1 ? candidates[0] : undefined;
            if (!legacy || !matchesSelection(authority.id, authority.authorityFingerprint, "takeover", `${line.coverageKey}:${legacy.id}`, authority.versionNo, legacy.amountCents)) continue;
            await this.assertSelectionAction(actorUserId, input.delegatorUserId, authority.projectId, database);
            return {
              projectId: authority.projectId,
              constructionEnterpriseAssignmentId: authority.constructionEnterpriseAssignmentId,
              category,
              governedSubjectKey: buildWageGovernedSubjectKey({ projectId: authority.projectId, assignmentId: authority.constructionEnterpriseAssignmentId, authorityVersionId: authority.id, month: line.wageMonth, coverageKey: line.coverageKey }),
              authoritativeGrossCapCents: line.grossCapCents,
              currencyCode: line.currencyCode,
              authorityVersionId: authority.id,
              authoritySnapshotRef: authority.authoritySnapshotRef,
              sourceDiscriminator: "construction_enterprise_assigned_wage",
              coverageKind: line.coverageKind as "PERSON" | "ROLE_SUMMARY",
              coverageKey: line.coverageKey,
              periodStart: line.wageMonth,
              authorityFingerprint: authority.authorityFingerprint,
              authorityLineId: line.id,
              authorityLineFingerprint: line.lineFingerprint,
              authorityLineEvidenceSha256: line.evidenceSha256,
              authorityEvidenceSha256: authority.evidenceSha256,
              authorityEvidenceManifestSha256: authority.evidenceManifestSha256,
              personAuthorityKey: line.personAuthorityKey,
              legacySource: resolveAffiliateDeductionSource(legacy)
            };
          }
          const governedSubjectKey = buildWageGovernedSubjectKey({
            projectId: authority.projectId,
            assignmentId: authority.constructionEnterpriseAssignmentId,
            authorityVersionId: authority.id,
            month: line.wageMonth,
            coverageKey: line.coverageKey
          });
          return {
            projectId: authority.projectId,
            constructionEnterpriseAssignmentId: authority.constructionEnterpriseAssignmentId,
            category,
            governedSubjectKey,
            authoritativeGrossCapCents: line.grossCapCents,
            currencyCode: line.currencyCode,
            authorityVersionId: authority.id,
            authoritySnapshotRef: authority.authoritySnapshotRef,
            sourceDiscriminator: "construction_enterprise_assigned_wage",
            coverageKind: line.coverageKind as "PERSON" | "ROLE_SUMMARY",
            coverageKey: line.coverageKey,
            periodStart: line.wageMonth,
            authorityFingerprint: authority.authorityFingerprint,
            authorityLineId: line.id,
            authorityLineFingerprint: line.lineFingerprint,
            authorityLineEvidenceSha256: line.evidenceSha256,
            authorityEvidenceSha256: authority.evidenceSha256,
            authorityEvidenceManifestSha256: authority.evidenceManifestSha256,
            personAuthorityKey: line.personAuthorityKey
          };
        }
      } else {
        const obligations = await database.guaranteeObligationVersion.findMany({ where: { authorityVersionId: authority.id, enabled: true } });
        for (const obligation of obligations) {
          if (!isEffective(obligation.effectiveFrom, obligation.effectiveTo, now)) continue;
          const legacyCandidates = legacyDeductions.filter((fact) =>
              fact.projectId === authority.projectId &&
              fact.affiliateAssignmentId === authority.constructionEnterpriseAssignmentId &&
              fact.deductionCategory === "deposit" &&
              fact.amountCents === obligation.capCents
            );
          if (matchesSelection(authority.id, authority.authorityFingerprint, "guarantee", obligation.obligationId, authority.versionNo)) {
            await this.assertSelectionAction(actorUserId, input.delegatorUserId, authority.projectId, database);
            if (legacyCandidates.length) throw new ConflictException("已存在匹配的历史保证金记录，请直接选择对应历史来源，不要重复登记");
          } else {
            const candidates = legacyCandidates;
            const legacy = candidates.length === 1 ? candidates[0] : undefined;
            if (!legacy || !matchesSelection(authority.id, authority.authorityFingerprint, "takeover", `obligation:${obligation.obligationId}:${legacy.id}`, authority.versionNo, legacy.amountCents)) continue;
            await this.assertSelectionAction(actorUserId, input.delegatorUserId, authority.projectId, database);
            const tranche = input.guaranteeTrancheAmountCents !== undefined
              ? assertMoneyWithinPostgresBigInt(input.guaranteeTrancheAmountCents)
              : obligation.capCents;
            if (tranche > obligation.capCents) throw new ConflictException("保证金暂扣超过服务端权威上限");
            if (tranche !== legacy.amountCents) throw new ConflictException("历史保证金来源只能按原始已确认金额整笔桥接，部分暂扣必须使用新的权威事实");
            return {
              projectId: authority.projectId,
              constructionEnterpriseAssignmentId: authority.constructionEnterpriseAssignmentId,
              category,
              governedSubjectKey: buildGuaranteeGovernedSubjectKey(authority.projectId, authority.constructionEnterpriseAssignmentId, obligation.obligationId),
              authoritativeGrossCapCents: obligation.capCents,
              currencyCode: obligation.currencyCode,
              authorityVersionId: authority.id,
              authoritySnapshotRef: authority.authoritySnapshotRef,
              sourceDiscriminator: "construction_enterprise_guarantee",
              coverageKind: authority.coverageKind as "PERSON" | "ROLE_SUMMARY",
              coverageKey: `obligation:${obligation.obligationId}`,
              periodStart: null,
              authorityFingerprint: authority.authorityFingerprint,
              obligationId: obligation.obligationId,
              obligationFingerprint: obligation.obligationFingerprint,
              authorityEvidenceSha256: authority.evidenceSha256,
              authorityEvidenceManifestSha256: authority.evidenceManifestSha256,
              requestedTrancheAmountCents: tranche,
              legacySource: resolveAffiliateDeductionSource(legacy)
            };
          }
          const tranche = input.guaranteeTrancheAmountCents !== undefined
            ? assertMoneyWithinPostgresBigInt(input.guaranteeTrancheAmountCents)
            : obligation.capCents;
          if (tranche > obligation.capCents) throw new ConflictException("保证金暂扣超过服务端权威上限");
          return {
            projectId: authority.projectId,
            constructionEnterpriseAssignmentId: authority.constructionEnterpriseAssignmentId,
            category,
            governedSubjectKey: buildGuaranteeGovernedSubjectKey(authority.projectId, authority.constructionEnterpriseAssignmentId, obligation.obligationId),
            authoritativeGrossCapCents: obligation.capCents,
            currencyCode: obligation.currencyCode,
            authorityVersionId: authority.id,
            authoritySnapshotRef: authority.authoritySnapshotRef,
            sourceDiscriminator: "construction_enterprise_guarantee",
            coverageKind: authority.coverageKind as "PERSON" | "ROLE_SUMMARY",
            coverageKey: `obligation:${obligation.obligationId}`,
            periodStart: null,
            authorityFingerprint: authority.authorityFingerprint,
            obligationId: obligation.obligationId,
            obligationFingerprint: obligation.obligationFingerprint,
            authorityEvidenceSha256: authority.evidenceSha256,
            authorityEvidenceManifestSha256: authority.evidenceManifestSha256,
            requestedTrancheAmountCents: tranche
          };
        }
      }
    }
    throw new ConflictException("所选权威来源已失效，请刷新列表后重新选择");
  }

  /**
   * Re-read the immutable authority aggregate inside the caller's transaction.
   * The frozen object is only a locator; it is never treated as an authority source.
   */
  async revalidateResolvedAuthority(
    tx: AuthorityTx,
    frozen: ResolvedAffiliateClearingAuthority
  ): Promise<ResolvedAffiliateClearingAuthority> {
    const authority = await tx.affiliateClearingAuthorityVersion.findUnique({
      where: { authoritySnapshotRef: frozen.authoritySnapshotRef }
    });
    if (
      !authority ||
      authority.status !== "confirmed" ||
      authority.authorityFingerprint !== frozen.authorityFingerprint ||
      authority.projectId !== frozen.projectId ||
      authority.constructionEnterpriseAssignmentId !== frozen.constructionEnterpriseAssignmentId ||
      !isEffective(authority.effectiveFrom, authority.effectiveTo, new Date())
    ) {
      throw new ConflictException("权威快照已变化、失效或未确认，历史接管必须失败关闭");
    }

    if (frozen.sourceDiscriminator === "construction_enterprise_assigned_wage") {
      const line = frozen.authorityLineId
        ? await tx.assignedWageAuthorityLine.findFirst({
            where: {
              id: frozen.authorityLineId,
              authorityVersionId: authority.id,
              coverageKey: frozen.coverageKey,
              ...(frozen.periodStart ? { wageMonth: frozen.periodStart } : {})
            }
          })
        : null;
      if (
        !line ||
        line.coverageKind !== frozen.coverageKind ||
        line.grossCapCents !== frozen.authoritativeGrossCapCents ||
        line.currencyCode !== frozen.currencyCode ||
        (frozen.authorityLineFingerprint !== undefined && line.lineFingerprint !== frozen.authorityLineFingerprint) ||
        (frozen.authorityLineEvidenceSha256 !== undefined && line.evidenceSha256 !== frozen.authorityLineEvidenceSha256) ||
        (frozen.authorityEvidenceSha256 !== undefined && authority.evidenceSha256 !== frozen.authorityEvidenceSha256) ||
        (frozen.authorityEvidenceManifestSha256 !== undefined && authority.evidenceManifestSha256 !== frozen.authorityEvidenceManifestSha256)
      ) {
        throw new ConflictException("工资权威行已变化，历史接管必须失败关闭");
      }
      const governedSubjectKey = buildWageGovernedSubjectKey({
        projectId: authority.projectId,
        assignmentId: authority.constructionEnterpriseAssignmentId,
        authorityVersionId: authority.id,
        month: line.wageMonth,
        coverageKey: line.coverageKey
      });
      if (governedSubjectKey !== frozen.governedSubjectKey) {
        throw new ConflictException("工资清算事项标识已变化，无法继续历史接管");
      }
      return { ...frozen, governedSubjectKey, authorityVersionId: authority.id };
    }

    const obligation = frozen.obligationId
      ? await tx.guaranteeObligationVersion.findFirst({
          where: { authorityVersionId: authority.id, obligationId: frozen.obligationId, enabled: true }
        })
      : null;
    if (
      !obligation ||
      obligation.capCents !== frozen.authoritativeGrossCapCents ||
      obligation.currencyCode !== frozen.currencyCode ||
      (frozen.obligationFingerprint !== undefined && obligation.obligationFingerprint !== frozen.obligationFingerprint) ||
      (frozen.authorityEvidenceSha256 !== undefined && authority.evidenceSha256 !== frozen.authorityEvidenceSha256) ||
      (frozen.authorityEvidenceManifestSha256 !== undefined && authority.evidenceManifestSha256 !== frozen.authorityEvidenceManifestSha256) ||
      !isEffective(obligation.effectiveFrom, obligation.effectiveTo, new Date())
    ) {
      throw new ConflictException("保证金权威义务已变化、失效或停用，历史接管必须失败关闭");
    }
    const governedSubjectKey = buildGuaranteeGovernedSubjectKey(
      authority.projectId,
      authority.constructionEnterpriseAssignmentId,
      obligation.obligationId
    );
    if (governedSubjectKey !== frozen.governedSubjectKey) {
      throw new ConflictException("保证金清算事项标识已变化，无法继续历史接管");
    }
    return { ...frozen, governedSubjectKey, authorityVersionId: authority.id };
  }

  private async transition(actorUserId: string, authorityId: string, input: AuthorityLifecycleDto, status: "submitted" | "returned", reason?: string) {
    const action: BusinessAction = status === "submitted" ? "clearing.submit" : "clearing.return";
    const identity = await this.resolveIdentity(actorUserId, input.delegatorUserId, action, "clearing_authority", authorityId);
    return this.serializable(async (tx) => {
      const authority = await tx.affiliateClearingAuthorityVersion.findUnique({ where: { id: authorityId } });
      if (!authority) throw new NotFoundException("权威版本不存在，请刷新后重试");
      await assertProjectAllowsClearingAuthority(tx, authority.projectId);
      if (authority.status !== (status === "submitted" ? "draft" : "submitted")) throw new ConflictException(`权威版本当前状态不可${status === "submitted" ? "提交" : "退回"}`);
      const updated = await tx.affiliateClearingAuthorityVersion.update({
        where: { id: authority.id },
        data: status === "submitted"
          ? { status, submittedByUserId: identity.actualUserId, submittedAt: new Date() }
          : { status, returnedByUserId: identity.actualUserId, returnedAt: new Date(), returnReason: reason }
      });
      await this.audit.record(tx, { action: `${AUTHORITY_ACTION_PREFIX}.${status}`, actorUserId: identity.actualUserId, businessType: "affiliate_clearing_authority", businessId: authority.id, metadata: {} });
      return this.publicAuthority(updated);
    });
  }

  private async findContractBySelection(actorUserId: string, selectionRef: string, tx: AuthorityTx) {
    const contracts = await tx.projectAffiliateCompanyContract.findMany({ where: { status: "confirmed" } });
    for (const contract of contracts) {
      const fingerprint = this.contractFingerprint(contract);
      if (this.selectionRefs.matches(selectionRef, this.selectionBinding(actorUserId, contract.id, fingerprint, "contract", undefined, 0))) return contract;
    }
    return null;
  }

  private async resolvePeople(tx: AuthorityTx, projectId: string) {
    const roster = await tx.projectRosterMember.findMany({ where: { projectId }, select: { userId: true } });
    if (!roster.length) return new Map<string, { id: string; name: string }>();
    const users = await tx.user.findMany({ where: { id: { in: roster.map((row) => row.userId) }, isActive: true }, select: { id: true, name: true } });
    return new Map(users.map((user) => [user.id, user]));
  }

  private async resolveRoleCategories(tx: AuthorityTx, projectId: string) {
    const rows = await tx.projectMember.findMany({ where: { projectId }, select: { positionKey: true }, distinct: ["positionKey"] });
    return new Map(
      rows.flatMap((row) => {
        const label = ROLE_LABELS[row.positionKey];
        return label ? [[row.positionKey, label] as const] : [];
      })
    );
  }

  private async resolveWageLine(actorUserId: string, contract: AuthorityContract, people: Map<string, { id: string; name: string }>, roles: Map<string, string>, line: CreateAssignedWageAuthorityLineDto, tx: AuthorityTx) {
    const month = normalizeWageMonth(line.wageMonth);
    const amount = assertMoneyWithinPostgresBigInt(line.amountCents);
    if (!Number.isInteger(line.amountRuleVersion) || line.amountRuleVersion < 1) throw new BadRequestException("工资规则版本必须是正整数");
    const coordinate = requiredText(line.evidenceCoordinate, "工资证据坐标不能为空");
    for (const person of people.values()) {
      const binding = this.selectionBinding(actorUserId, contract.id, this.contractFingerprint(contract), "person", person.id, 0);
      if (this.selectionRefs.matches(line.selectionRef, binding)) {
        const legacyLineDelegate = tx.wagePersonLine as unknown as { findMany?: (args: unknown) => Promise<Array<{ statementVersion?: { sourceVersion?: { wageMonth?: string } } }>> } | undefined;
        if (legacyLineDelegate?.findMany) {
          const existing = await legacyLineDelegate.findMany({
            where: { employeeId: person.id, projectAllocations: { some: { projectId: contract.projectId } } },
            select: { statementVersion: { select: { sourceVersion: { select: { wageMonth: true } } } } }
          });
          if (existing.some((entry) => entry.statementVersion?.sourceVersion?.wageMonth === line.wageMonth)) {
            throw new ConflictException("同人同月跨 #104/#105 工资来源冲突，必须整组阻断");
          }
        }
        if (line.amountMode === "EXPLICIT_TYPED_PRORATION" && line.midMonthPolicy !== "EXPLICIT_TYPED_RULE") throw new BadRequestException("月中折算必须绑定明确类型化规则");
        return {
          coverageKind: "PERSON" as const,
          coverageKey: `person:${person.id}`,
          personAuthorityKey: person.id,
          personNameSnapshot: person.name,
          roleCategoryKey: null,
          roleNameSnapshot: null,
          employerNameSnapshot: contract.companyEntityNameSnapshot,
          employerCreditCodeSnapshot: contract.companyEntityCreditCodeSnapshot,
          wageMonth: month,
          amountRuleVersion: line.amountRuleVersion,
          amountMode: line.amountMode,
          approvedAmountCents: amount,
          grossCapCents: amount,
          currencyCode: "CNY",
          midMonthPolicy: line.midMonthPolicy,
          evidenceLevel: "A",
          evidenceCoordinate: coordinate
        };
      }
    }
    for (const [role, roleName] of roles) {
      const binding = this.selectionBinding(actorUserId, contract.id, this.contractFingerprint(contract), "role", role, 0);
      if (this.selectionRefs.matches(line.selectionRef, binding)) {
        if (line.amountMode === "EXPLICIT_TYPED_PRORATION" && line.midMonthPolicy !== "EXPLICIT_TYPED_RULE") throw new BadRequestException("月中折算必须绑定明确类型化规则");
        return {
          coverageKind: "ROLE_SUMMARY" as const,
          coverageKey: `role:${role}`,
          personAuthorityKey: null,
          personNameSnapshot: null,
          roleCategoryKey: role,
          roleNameSnapshot: roleName,
          employerNameSnapshot: contract.companyEntityNameSnapshot,
          employerCreditCodeSnapshot: contract.companyEntityCreditCodeSnapshot,
          wageMonth: month,
          amountRuleVersion: line.amountRuleVersion,
          amountMode: line.amountMode,
          approvedAmountCents: amount,
          grossCapCents: amount,
          currencyCode: "CNY",
          midMonthPolicy: line.midMonthPolicy,
          evidenceLevel: "B",
          evidenceCoordinate: coordinate
        };
      }
    }
    throw new ConflictException("所选权威来源已失效，请刷新列表后重新选择");
  }

  private async assertNoCanonicalWageConflict(
    tx: AuthorityTx,
    line: { projectId: string; wageMonth: Date; coverageKind: string; personAuthorityKey: string | null }
  ) {
    const month = line.wageMonth.toISOString().slice(0, 7);
    if (line.coverageKind === "PERSON") {
      if (!line.personAuthorityKey) throw new ConflictException("PERSON 工资权威行缺少服务端稳定人员身份");
      const existing = await tx.wagePersonLine.findFirst({
        where: {
          employeeId: line.personAuthorityKey,
          projectAllocations: { some: { projectId: line.projectId } },
          statementVersion: {
            status: "confirmed",
            sourceVersion: { wageMonth: month },
            OR: [{
              projectionOrigin: "ordinary"
            }, {
              projectionOrigin: "historical_takeover_legacy_link",
              takeoverProjectionEnvelopes: {
                some: {
                  projectId: line.projectId,
                  eligibilityRevocations: { none: {} }
                }
              }
            }]
          }
        },
        select: { id: true }
      });
      if (existing) throw new ConflictException("同人同月跨 #104/#105 工资来源冲突，必须整组阻断");
      return;
    }
    if (line.coverageKind !== "ROLE_SUMMARY") throw new ConflictException("工资依据的汇总类型已变化，请刷新页面后重新确认");
    const existing = await tx.wagePersonLine.findFirst({
      where: {
        projectAllocations: { some: { projectId: line.projectId } },
        statementVersion: {
          status: "confirmed",
          sourceVersion: { wageMonth: month },
          OR: [{
            projectionOrigin: "ordinary"
          }, {
            projectionOrigin: "historical_takeover_legacy_link",
            takeoverProjectionEnvelopes: {
              some: {
                projectId: line.projectId,
                eligibilityRevocations: { none: {} }
              }
            }
          }]
        }
      },
      select: { id: true }
    });
    if (existing) throw new ConflictException("B级岗位汇总与同项目同月 #105 工资来源重叠，必须整组阻断");
  }

  private async assertNoActivatedHistoricalWageSummaryConflict(
    tx: AuthorityTx,
    employmentCompanyId: string,
    lines: Array<{
      id: string;
      authorityVersionId: string;
      projectId: string;
      wageMonth: Date;
      coverageKind: string;
      personAuthorityKey: string | null;
      lineFingerprint: string;
    }>
  ) {
    const buckets = [...new Map(lines.map((line) => {
      const wageMonth = line.wageMonth.toISOString().slice(0, 7);
      return [`${line.projectId}:${wageMonth}`, { projectId: line.projectId, wageMonth }];
    })).values()].sort((left, right) =>
      `${left.projectId}:${left.wageMonth}`.localeCompare(`${right.projectId}:${right.wageMonth}`)
    );
    const summaries = await tx.historicalWageSummaryAuthorityVersion.findMany({
      where: {
        employmentCompanyId,
        OR: buckets,
        atomicScope: {
          is: {
            scopeKind: "historical_wage",
            receipts: {
              some: {
                action: "historical_wage_takeover.scope.activate",
                status: "activated"
              },
              none: {
                action: "historical_wage_takeover.scope.compensate",
                status: "compensated"
              }
            }
          }
        }
      },
      select: {
        id: true,
        employmentCompanyId: true,
        projectId: true,
        wageMonth: true,
        assignedWageExclusionSchemaVersion: true,
        assignedWageExclusionPayload: true,
        assignedWageExclusionSetFingerprint: true
      },
      orderBy: { id: "asc" }
    });
    if (!summaries.length) return;
    const evidence = new Map<string, { fileObjectId: string; contentSha256: string }>();
    for (const summary of summaries) {
      const matchingLines = lines.filter((line) =>
        line.projectId === summary.projectId &&
        line.wageMonth.toISOString().slice(0, 7) === summary.wageMonth
      );
      if (!matchingLines.length) {
        throw new ConflictException("B级历史工资汇总冲突范围已漂移，必须失败关闭");
      }
      if (matchingLines.some((line) => line.coverageKind === "ROLE_SUMMARY")) {
        throw new ConflictException("该笔历史工资汇总与同公司、同项目、同月的岗位汇总依据存在冲突，请先核对");
      }
      if (matchingLines.some((line) => line.coverageKind !== "PERSON" || !line.personAuthorityKey)) {
        throw new ConflictException("B级历史工资汇总冲突行类型或人员身份已漂移，必须失败关闭");
      }
      let computed: ReturnType<typeof computePol219AssignedWageExclusionSet>;
      try {
        const payload = summary.assignedWageExclusionPayload as {
          schemaVersion?: unknown;
          assignedWageExclusions?: unknown;
        };
        if (
          summary.assignedWageExclusionSchemaVersion !== 1 ||
          payload?.schemaVersion !== 1 ||
          !Array.isArray(payload?.assignedWageExclusions)
        ) {
          throw new TypeError("invalid exclusion payload");
        }
        computed = computePol219AssignedWageExclusionSet(payload.assignedWageExclusions);
        if (
          strictJcs(computed.payload) !== strictJcs(summary.assignedWageExclusionPayload) ||
          computed.fingerprint !== summary.assignedWageExclusionSetFingerprint
        ) {
          throw new TypeError("exclusion fingerprint drift");
        }
      } catch {
        throw new ConflictException("B级历史工资汇总人员排除证明载荷或指纹已漂移，必须失败关闭");
      }
      const proofs = computed.payload.assignedWageExclusions;
      const exact =
        proofs.length === matchingLines.length &&
        matchingLines.every((line) => proofs.some((proof) =>
          proof.authorityVersionId === line.authorityVersionId &&
          proof.lineId === line.id &&
          proof.lineFingerprint === line.lineFingerprint
        ));
      if (!exact) {
        throw new ConflictException("B级历史工资汇总缺少当前 #214 工资行的完整人员排除证明");
      }
      for (const proof of proofs) {
        evidence.set(`${proof.fileObjectId}:${proof.contentSha256}`, {
          fileObjectId: proof.fileObjectId,
          contentSha256: proof.contentSha256
        });
      }
    }
    const expectedEvidence = [...evidence.values()].sort((left, right) =>
      `${left.fileObjectId}:${left.contentSha256}`.localeCompare(`${right.fileObjectId}:${right.contentSha256}`)
    );
    const files = expectedEvidence.length ? await tx.fileObject.findMany({
      where: { id: { in: expectedEvidence.map((item) => item.fileObjectId) } },
      select: { id: true, storageStatus: true, contentSha256: true }
    }) : [];
    if (expectedEvidence.some((item) => !files.some((file) =>
      file.id === item.fileObjectId &&
      file.storageStatus === "active" &&
      file.contentSha256 === item.contentSha256
    ))) {
      throw new ConflictException("B级历史工资汇总人员排除证明文件缺失、失效或内容漂移");
    }
  }

  private resolveGuarantee(actorUserId: string, contract: AuthorityContract, input: CreateGuaranteeObligationVersionDto, effectiveFrom: Date, effectiveTo: Date | null) {
    const fingerprint = this.contractFingerprint(contract);
    const selectionMatches = this.selectionRefs.matches(
      input.selectionRef,
      this.selectionBinding(actorUserId, contract.id, fingerprint, "contract", undefined, 0)
    );
    if (!selectionMatches) throw new ConflictException("所选权威来源已失效，请刷新列表后重新选择");
    const base = assertMoneyWithinPostgresBigInt(input.baseAmountCents);
    const returnCondition = requiredText(input.returnCondition, "保证金返还条件不能为空");
    let cap: bigint;
    let fixedAmountCents: bigint | null = null;
    let rateBps: number | null = null;
    if (input.calculationMode === "FIXED_AMOUNT") {
      fixedAmountCents = assertMoneyWithinPostgresBigInt(input.fixedAmountCents ?? "");
      cap = fixedAmountCents;
    } else if (input.calculationMode === "RATE_BPS") {
      const requestedRateBps = input.rateBps;
      if (typeof requestedRateBps !== "number" || !Number.isInteger(requestedRateBps) || requestedRateBps < 1 || requestedRateBps > 10000) throw new BadRequestException("保证金比例必须是 1 至 10000 的整数基点");
      rateBps = requestedRateBps;
      const product = base * BigInt(rateBps);
      if (product % 10000n !== 0n) throw new BadRequestException("保证金比例计算不能无声舍入，必须提供可精确计算的基数");
      cap = product / 10000n;
      if (cap <= 0n) throw new BadRequestException("保证金权威上限必须大于零");
    } else {
      throw new BadRequestException("保证金计算方式不正确");
    }
    const obligationId = `obl_${randomUUID()}`;
    return {
      obligationId,
      versionNo: 1,
      baseAmountCents: base,
      calculationMode: input.calculationMode,
      rateBps,
      fixedAmountCents,
      capCents: cap,
      currencyCode: "CNY",
      effectiveFrom,
      effectiveTo,
      returnCondition,
      enabled: true,
      disabledAt: null,
      disableReason: null,
      evidenceLevel: "A",
      evidenceCoordinate: input.evidenceCoordinate?.trim() || "协议保证金条款"
    };
  }

  private selectionBinding(actorUserId: string, authorityVersionId: string, authorityFingerprint: string, purpose: AffiliateClearingSelectionBinding["purpose"], selectedKey: string | undefined, revision: number, amountCents?: bigint): AffiliateClearingSelectionBinding {
    return { actorUserId, authorityVersionId, authorityFingerprint, purpose, selectedKey: selectedKey ?? "", revision, ...(amountCents === undefined ? {} : { amountCents }) };
  }

  private contractFingerprint(contract: { id: string; projectId: string; contractReference: string; contractName: string; affiliateAssignmentId: string; affiliateNameSnapshot: string; companyEntityNameSnapshot: string; companyEntityCreditCodeSnapshot: string }) {
    return buildAuthorityFingerprint({ id: contract.id, projectId: contract.projectId, contractReference: contract.contractReference, contractName: contract.contractName, affiliateAssignmentId: contract.affiliateAssignmentId, affiliateNameSnapshot: contract.affiliateNameSnapshot, companyEntityNameSnapshot: contract.companyEntityNameSnapshot, companyEntityCreditCodeSnapshot: contract.companyEntityCreditCodeSnapshot });
  }

  private async resolveIdentity(actorUserId: string, delegatorUserId: string | undefined, action: BusinessAction, resourceType: string, resourceId: string): Promise<AuthorityActor> {
    const actualRoles = await this.roles.resolveActiveRoleScopes(actorUserId);
    const direct = canPerform(action, actualRoles);
    if (!delegatorUserId) {
      if (!direct) throw new ForbiddenException("当前账号没有该权威来源动作权限");
      return { actualUserId: actorUserId, delegatorUserId: null, actorIds: [actorUserId] };
    }
    const delegators = await activeScopedApprovalDelegatorIds(this.prisma, actorUserId, { actionKey: action, resourceType, resourceId });
    if (!delegators.includes(delegatorUserId)) throw new ForbiddenException("委托身份无效或已过期");
    const delegatorRoles = await this.roles.resolveActiveRoleScopes(delegatorUserId);
    if (!canPerform(action, delegatorRoles)) throw new ForbiddenException("委托人没有该权威来源动作权限");
    return { actualUserId: actorUserId, delegatorUserId, actorIds: [actorUserId, delegatorUserId] };
  }

  private async assertDirectAction(actorUserId: string, action: BusinessAction) {
    const roles = await this.roles.resolveActiveRoleScopes(actorUserId);
    if (!canPerform(action, roles)) throw new ForbiddenException("当前账号没有该权威来源动作权限");
  }

  private async assertSelectionAction(
    actorUserId: string,
    delegatorUserId: string | undefined,
    projectId: string,
    database: AuthorityTx
  ) {
    if (!delegatorUserId) {
      await this.assertDirectAction(actorUserId, "clearing.prepare");
      return;
    }
    const delegators = await activeScopedApprovalDelegatorIds(database, actorUserId, {
      actionKey: "clearing.prepare",
      resourceType: "clearing_project",
      resourceId: projectId
    });
    if (!delegators.includes(delegatorUserId)) throw new ForbiddenException("委托身份无效或已过期");
    const roles = await this.roles.resolveActiveRoleScopes(delegatorUserId);
    if (!canPerform("clearing.prepare", roles)) throw new ForbiddenException("委托人没有该权威来源动作权限");
  }

  private serializable<T>(work: (tx: AuthorityTx) => Promise<T>) {
    return withSerializableRetry(this.prisma, work, { timeout: 20_000 });
  }

  private publicAuthority(value: PublicAuthorityValue, sourceDiscriminator = "affiliate_clearing_authority") {
    return {
      authoritySnapshotRef: value.authoritySnapshotRef,
      authorityFingerprint: value.authorityFingerprint,
      coverageKind: value.coverageKind,
      status: value.status,
      effectiveFrom: value.effectiveFrom,
      effectiveTo: value.effectiveTo,
      sourceDiscriminator
    };
  }
}

function validateAuthorityCommand(input: AffiliateClearingAuthorityCommandDto) {
  if (!UUID_V4.test(input.idempotencyKey)) throw new BadRequestException("提交防重编号格式无效，请刷新页面后重试");
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw new BadRequestException("记录版本号格式不正确，请刷新页面后重试");
}

function parseDate(value: string, label: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException(`${label}必须是 YYYY-MM-DD`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (date.toISOString().slice(0, 10) !== value) throw new BadRequestException(`${label}不是有效日期`);
  return date;
}

function requiredText(value: unknown, message: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new BadRequestException(message);
  return text;
}

function isEffective(from: Date, to: Date | null, now: Date): boolean {
  return from.getTime() <= now.getTime() && (!to || now.getTime() < to.getTime());
}
