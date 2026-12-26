import { createHash, randomUUID } from "node:crypto";
import { filterVisibleDraftRecords } from "../common/draft-visibility";

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import {
  Prisma,
  type ClearingCase,
  type ClearingEvidenceAttestation,
  type ClearingEvent,
  type ClearingEventVersion
} from "@prisma/client";
import {
  CLEARING_EVENT_TRANSITIONS,
  canPerform,
  canRunClearingEventAction,
  canTransitionClearingEventStatus,
  evaluateClearingEventTransition,
  isClearingCategory,
  isClearingEventKind,
  type BusinessAction,
  type ClearingCategory,
  type ClearingEventKind,
  type EvidenceLevel
} from "@jiangkong/shared-domain";

import { activeScopedApprovalDelegatorIds } from "../approval/active-approval-delegations";
import { AuditService } from "../audit/audit.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import {
  OperatingLedgerService,
  type AppendOperatingFactInput,
  type OperatingFactEntryKind,
  type OperatingImpactInput,
  type OperatingLedgerTransaction
} from "../operating-ledger/operating-ledger.service";
import { bumpProjectLedgerWatermarks } from "../operating-projection/projection-snapshot-cache";
import {
  assertClearingActorsDisjoint,
  buildClearingConfirmationPlan,
  fingerprintClearingCommand,
  fingerprintClearingReconciliationEventVersion,
  type ClearingAllocationInput,
  type ClearingConfirmationPlan
} from "./clearing-domain";
import {
  AffiliateClearingAuthorityService,
  type ResolvedAffiliateClearingAuthority
} from "./affiliate-clearing-authority.service";
import { assertGuaranteeWithholdingWithinCap } from "./affiliate-clearing-authority.domain";
import { AffiliateClearingSelectionRefService } from "./affiliate-clearing-selection-ref.service";
import { freezeClearingReconciliationIntent } from "./clearing-reconciliation-intent";
import type {
  AttestClearingEventDto,
  ClearingCommandDto,
  ConfirmClearingEventDto,
  CreateClearingCaseDto,
  CreateClearingEventDto,
  ReopenClearingEventDto,
  ReturnClearingEventDto,
  SubmitClearingEventDto,
  WithdrawClearingEventDto
} from "./clearing.dto";

type Tx = Prisma.TransactionClient;
type ActorIdentity = {
  actualUserId: string;
  delegatorUserId: string | null;
  actorIds: string[];
};
type ResolvedCreateClearingCaseInput = CreateClearingCaseDto & {
  projectId: string;
  constructionEnterpriseAssignmentId: string;
  governedSubjectKey: string;
  authoritativeGrossCapCents: string | bigint;
  authorityVersionId?: string;
  authoritySnapshotRef?: string;
  sourceDiscriminator?: string;
  coverageKind?: string;
  periodStart?: Date | null;
};

export interface HistoricalClearingImportInput {
  manifestId: string;
  mappingId: string;
  actorUserId: string;
  delegatorUserId: string | null;
  actorIds: readonly string[];
  attesterActorIds?: readonly string[];
  category: "assigned_management_salary" | "deposit";
  authority: ResolvedAffiliateClearingAuthority;
  amountCents: bigint;
  evidenceLevel: EvidenceLevel;
  sourceType: string;
  sourceBusinessId: string;
  sourceVersion: number;
  sourceFingerprint: string;
  sourceSnapshot: Prisma.InputJsonObject;
  businessReason: string;
  entryKind?: "original" | "correction" | "reversal";
  adjustsEventVersionId?: string;
  /** Existing confirmed legacy projection to link into the canonical event. */
  existingOperatingFactId?: string;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLEARING_SOURCE_TYPE = "clearing_event_version";
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;
const CLEARING_CONFIRM_AUTHORIZATION_DRIFT = "clearing_confirm_authorization_drift";

class ClearingConfirmationAuthorizationDriftException extends ConflictException {
  readonly reasonCode = CLEARING_CONFIRM_AUTHORIZATION_DRIFT;

  constructor() {
    super("清分确认前权限或委托已变化，请刷新后重试");
  }
}

const SELF_OPERATED_CLEARING_FORBIDDEN_MESSAGE =
  "自营总包项目无外部施工企业，不支持施工企业扣款对账与清分";

async function assertProjectAllowsClearing(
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
export class ClearingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: CompanyRoleResolverService,
    private readonly ledger: OperatingLedgerService,
    private readonly audit: AuditService,
    private readonly authorities?: AffiliateClearingAuthorityService,
    private readonly selectionRefs?: AffiliateClearingSelectionRefService
  ) {}

  async capabilities(actorUserId: string) {
    let roles: Awaited<ReturnType<CompanyRoleResolverService["resolveActiveRoleScopes"]>>;
    try {
      roles = await this.roles.resolveActiveRoleScopes(actorUserId);
    } catch {
      return {
        availableActions: [] as BusinessAction[],
        read: false,
        prepare: false,
        submit: false,
        attest: false,
        confirm: false,
        return: false,
        reopen: false,
        reconciliationReverse: false
      };
    }
    const actionAllowed = (action: BusinessAction) => canPerform(action, roles);
    const availableActions = ([
      "clearing.read",
      "clearing.prepare",
      "clearing.submit",
      "clearing.attest",
      "clearing.confirm",
      "clearing.return",
      "clearing.reopen",
      "clearing.reconciliation.reverse"
    ] satisfies BusinessAction[]).filter(actionAllowed);
    return {
      availableActions,
      read: actionAllowed("clearing.read"),
      prepare: actionAllowed("clearing.prepare"),
      submit: actionAllowed("clearing.submit"),
      attest: actionAllowed("clearing.attest"),
      confirm: actionAllowed("clearing.confirm"),
      return: actionAllowed("clearing.return"),
      reopen: actionAllowed("clearing.reopen"),
      reconciliationReverse: actionAllowed("clearing.reconciliation.reverse")
    };
  }

  async list(actorUserId: string, projectId?: string) {
    await this.assertDirectAction(actorUserId, "clearing.read");
    const rawRows = await this.prisma.clearingCase.findMany({
      where: projectId ? { projectId: requiredText(projectId, "项目不能为空") } : undefined,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      include: {
        events: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          include: {
            versions: {
              orderBy: { versionNo: "desc" },
              take: 1,
              include: { attestation: true }
            }
          }
        }
      }
    });
    const rows = rawRows
      .map((row) => {
        if (!Array.isArray(row.events)) {
          return { row, hadEventsBeforeFilter: false };
        }
        const visibleEvents = filterVisibleDraftRecords(row.events, {
          actorUserId,
          getStatus: (event) => event.workflowStatus,
          getOwnerUserIds: (event) => [event.createdByUserId]
        });
        return {
          row: { ...row, events: visibleEvents },
          hadEventsBeforeFilter: row.events.length > 0
        };
      })
      .filter(
        ({ row, hadEventsBeforeFilter }) =>
          !hadEventsBeforeFilter ||
          (Array.isArray(row.events) && row.events.length > 0) ||
          row.createdByUserId === actorUserId
      )
      .map(({ row }) => row);
    const userIds = [
      ...new Set(
        rows.flatMap((row) => [
          row.createdByUserId,
          ...(Array.isArray(row.events) ? row.events.map((event) => event.createdByUserId) : [])
        ]).filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const userClient = (this.prisma as unknown as {
      user?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; name: true } }) => Promise<Array<{ id: string; name: string }>> };
    }).user;
    const users =
      userIds.length && typeof userClient?.findMany === "function"
        ? await userClient.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        : [];
    const userNameById = new Map(users.map((user) => [user.id, user.name]));
    const extractEventReason = (versions?: Array<{ payloadSnapshot?: unknown }>) => {
      const latest = versions?.[0];
      const payload =
        latest?.payloadSnapshot && typeof latest.payloadSnapshot === "object" && !Array.isArray(latest.payloadSnapshot)
          ? (latest.payloadSnapshot as Record<string, unknown>)
          : {};
      for (const key of ["businessReason", "reason", "summary", "description"]) {
        const val = payload[key];
        if (typeof val === "string" && val.trim()) return val.trim();
      }
      return null;
    };
    return rows.map((row) =>
      jsonSafe(
        Array.isArray(row.events)
          ? {
              ...row,
              handlerName: userNameById.get(row.createdByUserId) ?? null,
              events: row.events.map((event) => ({
                ...event,
                handlerName: userNameById.get(event.createdByUserId) ?? null,
                businessReason: extractEventReason(event.versions),
                canWithdraw:
                  canRunClearingEventAction({
                    action: "withdraw",
                    workflowStatus: event.workflowStatus,
                    actorUserId,
                    ownerUserId: event.versions?.[0]?.createdByUserId,
                    hasRoleCapability: true
                  }) &&
                  canTransitionClearingEventStatus("withdraw", event.versions?.[0]?.workflowStatus ?? ""),
                canDeleteDraft:
                  event.workflowStatus === "draft" &&
                  event.currentVersionNo === 1 &&
                  event.createdByUserId === actorUserId &&
                  (event.versions?.every((version) => version.workflowStatus === "draft" && !version.attestation) ?? true)
              }))
            }
          : {
              ...row,
              handlerName: userNameById.get(row.createdByUserId) ?? null
            }
      )
    );
  }

  async detail(actorUserId: string, caseId: string) {
    await this.assertDirectAction(actorUserId, "clearing.read");
    const row = await this.prisma.clearingCase.findUnique({
      where: { id: requiredText(caseId, "清算事项不能为空") },
      include: {
        events: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          include: {
            versions: {
              orderBy: { versionNo: "asc" },
              include: {
                attestation: true,
                confirmation: true,
                allocations: true,
                impactLinks: true
              }
            }
          }
        }
      }
    });
    if (!row) throw new NotFoundException("清算事项不存在，请刷新后重试");
    const visibleEvents = Array.isArray(row.events)
      ? filterVisibleDraftRecords(row.events, {
          actorUserId,
          getStatus: (event) => event.workflowStatus,
          getOwnerUserIds: (event) => [event.createdByUserId]
        })
      : row.events;
    if (
      Array.isArray(row.events) &&
      row.events.length > 0 &&
      Array.isArray(visibleEvents) &&
      visibleEvents.length === 0 &&
      row.createdByUserId !== actorUserId
    ) {
      throw new ForbiddenException("当前账号无权查看他人清算事项草稿");
    }
    const scopedRow = Array.isArray(row.events) ? { ...row, events: visibleEvents } : row;
    const userIds = [
      ...new Set(
        [
          scopedRow.createdByUserId,
          ...(Array.isArray(scopedRow.events) ? scopedRow.events.map((event) => event.createdByUserId) : [])
        ].filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const userClient = (this.prisma as unknown as {
      user?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; name: true } }) => Promise<Array<{ id: string; name: string }>> };
    }).user;
    const users =
      userIds.length && typeof userClient?.findMany === "function"
        ? await userClient.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        : [];
    const userNameById = new Map(users.map((user) => [user.id, user.name]));
    const extractLatestReason = (versions?: Array<{ payloadSnapshot?: unknown }>) => {
      const latest = versions?.length ? versions[versions.length - 1] : undefined;
      const payload =
        latest?.payloadSnapshot && typeof latest.payloadSnapshot === "object" && !Array.isArray(latest.payloadSnapshot)
          ? (latest.payloadSnapshot as Record<string, unknown>)
          : {};
      for (const key of ["businessReason", "reason", "summary", "description"]) {
        const val = payload[key];
        if (typeof val === "string" && val.trim()) return val.trim();
      }
      return null;
    };
    return jsonSafe(
      Array.isArray(scopedRow.events)
        ? {
            ...scopedRow,
            handlerName: userNameById.get(scopedRow.createdByUserId) ?? null,
            events: scopedRow.events.map((event) => ({
              ...event,
              handlerName: userNameById.get(event.createdByUserId) ?? null,
              businessReason: extractLatestReason(event.versions),
              canWithdraw: (() => {
                const latest = event.versions?.find((v) => v.versionNo === event.currentVersionNo)
                  ?? event.versions?.[event.versions.length - 1];
                return Boolean(
                  canRunClearingEventAction({
                    action: "withdraw",
                    workflowStatus: event.workflowStatus,
                    actorUserId,
                    ownerUserId: latest?.createdByUserId,
                    hasRoleCapability: true
                  }) &&
                  canTransitionClearingEventStatus("withdraw", latest?.workflowStatus ?? "") &&
                  !latest?.confirmation
                );
              })(),
              canDeleteDraft:
                event.workflowStatus === "draft" &&
                event.currentVersionNo === 1 &&
                event.createdByUserId === actorUserId &&
                (event.versions?.every(
                  (version) =>
                    version.workflowStatus === "draft" &&
                    !version.attestation &&
                    !version.confirmation &&
                    (version.allocations?.length ?? 0) === 0 &&
                    (version.impactLinks?.length ?? 0) === 0
                ) ?? true)
            }))
          }
        : {
            ...row,
            handlerName: userNameById.get(row.createdByUserId) ?? null
          }
    );
  }

  async createCase(actorUserId: string, input: CreateClearingCaseDto) {
    validateCaseInput(input);
    const effectiveInput = await this.resolveAuthorityCaseInput(actorUserId, input);
    await assertProjectAllowsClearing(this.prisma, effectiveInput.projectId);
    const identity = await this.resolveIdentity(
      actorUserId,
      effectiveInput.delegatorUserId,
      "clearing.prepare",
      "clearing_project",
      effectiveInput.projectId
    );
    const fingerprint = commandFingerprint("clearing.case.create", "new", effectiveInput, identity);
    return this.serializable(async (tx) => {
      const replay = await this.replay(tx, effectiveInput.idempotencyKey, fingerprint);
      if (replay) return replay;
      const transactionInput = await this.resolveAuthorityCaseInput(actorUserId, input, tx);
      const transactionFingerprint = commandFingerprint(
        "clearing.case.create",
        "new",
        transactionInput,
        identity
      );
      if (transactionFingerprint !== fingerprint) {
        throw new ConflictException("清算权威来源在办理过程中已变化，请刷新后重新选择");
      }
      await assertProjectAllowsClearing(tx, transactionInput.projectId);
      const assignment = await tx.projectAffiliateAssignment.findFirst({
        where: {
          id: transactionInput.constructionEnterpriseAssignmentId,
          projectId: transactionInput.projectId,
          assignmentKind: "external_affiliate",
          endedAt: null
        },
        select: { id: true }
      });
      if (!assignment) throw new BadRequestException("施工企业档案不存在、已失效或不属于当前项目");
      await this.revalidateIdentity(
        identity,
        "clearing.prepare",
        "clearing_project",
        transactionInput.projectId
      );
      const id = randomUUID();
      const row = await tx.clearingCase.create({
        data: {
          id,
          projectId: transactionInput.projectId,
          constructionEnterpriseAssignmentId: transactionInput.constructionEnterpriseAssignmentId,
          category: transactionInput.category,
          governedSubjectKey: requiredText(transactionInput.governedSubjectKey, "清算事项标识不能为空"),
          authoritativeGrossCapCents: positiveCents(transactionInput.authoritativeGrossCapCents),
          authorityVersionId: transactionInput.authorityVersionId,
          authoritySnapshotRef: transactionInput.authoritySnapshotRef,
          sourceDiscriminator: transactionInput.sourceDiscriminator,
          coverageKind: transactionInput.coverageKind,
          periodStart: transactionInput.periodStart,
          createdByUserId: identity.actualUserId
        }
      });
      const result = jsonSafe(row);
      await this.receipt(tx, transactionInput, "clearing.case.create", id, transactionFingerprint, identity, result);
      await this.audit.record(tx, {
        actorUserId,
        action: "clearing.case.create",
        businessType: "clearing_case",
        businessId: id,
        metadata: auditMetadata(identity, transactionInput.expectedRevision)
      });
      return result;
    });
  }

  /**
   * Canonical planner for POL-215. The takeover coordinator supplies only a
   * server-derived authority and a normalized source row. This method owns
   * case natural keys, quota, allocation/lineage, confirmed events and the
   * OperatingLedger projection in the caller's single Serializable transaction.
   */
  async planHistoricalImport(tx: Tx, input: HistoricalClearingImportInput) {
    if (!this.authorities) throw new ConflictException("清算权威来源校验服务未启用，暂无法办理，请联系管理员");
    if (input.authority.category !== input.category) throw new ConflictException("历史行与清分类别不一致");
    if (!Number.isSafeInteger(input.sourceVersion) || input.sourceVersion < 1) throw new ConflictException("历史来源版本必须是正整数");
    const authority = await this.authorities.revalidateResolvedAuthority(tx, input.authority);
    await assertProjectAllowsClearing(tx, authority.projectId);
    const now = new Date();
    const caseId = randomUUID();
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "ClearingCase" (
        "id", "projectId", "constructionEnterpriseAssignmentId", "category",
        "governedSubjectKey", "authoritativeGrossCapCents", "currencyCode",
        "authorityVersionId", "authoritySnapshotRef", "sourceDiscriminator",
        "coverageKind", "periodStart", "createdByUserId", "createdAt", "updatedAt"
      ) VALUES (
        ${caseId}, ${authority.projectId}, ${authority.constructionEnterpriseAssignmentId}, ${authority.category},
        ${authority.governedSubjectKey}, ${authority.authoritativeGrossCapCents}, ${authority.currencyCode},
        ${authority.authorityVersionId}, ${authority.authoritySnapshotRef}, ${authority.sourceDiscriminator},
        ${authority.coverageKind}, ${authority.periodStart}, ${input.actorUserId}, ${now}, ${now}
      ) ON CONFLICT ("projectId", "constructionEnterpriseAssignmentId", "category", "governedSubjectKey") DO NOTHING
    `);
    const clearingCase = await tx.clearingCase.findUnique({
      where: {
        projectId_constructionEnterpriseAssignmentId_category_governedSubjectKey: {
          projectId: authority.projectId,
          constructionEnterpriseAssignmentId: authority.constructionEnterpriseAssignmentId,
          category: authority.category,
          governedSubjectKey: authority.governedSubjectKey
        }
      }
    });
    if (!clearingCase) throw new ConflictException("清算事项未能建立，请刷新后重试");
    const lockedCase = await this.lockCase(tx, clearingCase.id);
    if (
      lockedCase.authoritySnapshotRef !== authority.authoritySnapshotRef ||
      lockedCase.authorityVersionId !== authority.authorityVersionId ||
      lockedCase.sourceDiscriminator !== authority.sourceDiscriminator ||
      lockedCase.authoritativeGrossCapCents !== authority.authoritativeGrossCapCents
    ) {
      throw new ConflictException("既有清算事项的权威来源记录不一致，请核对后重试");
    }

    const entryKind = input.entryKind ?? "original";
    const isReversal = entryKind !== "original";
    const eventKind: ClearingEventKind = isReversal
      ? "returned"
      : authority.sourceDiscriminator === "construction_enterprise_guarantee"
        ? "withheld"
        : "final_confirmed";
    const amountCents = positiveInternalBigIntCents(input.amountCents);
    const evidenceLevel = authority.coverageKind === "ROLE_SUMMARY" ? "B" : "A";
    if (input.evidenceLevel !== evidenceLevel) throw new ConflictException("正式清分证据等级必须由权威覆盖类型派生");
    if (evidenceLevel === "B") {
      if (!input.attesterActorIds?.length) throw new ConflictException("B级岗位汇总缺少另一位同事的独立实名核验，暂无法确认");
      assertClearingActorsDisjoint(input.attesterActorIds, input.actorIds);
    }

    let allocations: ClearingAllocationInput[] = [];
    let adjustment: { suffix: string; adjustsFactId: string; reversesImpactIds: Readonly<Record<string, string>>; entryKind: OperatingFactEntryKind } | undefined;
    if (isReversal) {
      const targetId = requiredText(input.adjustsEventVersionId, "补偿必须引用服务端已确认原清分版本");
      const target = await tx.clearingEventVersion.findUnique({
        where: { id: targetId },
        include: { clearingEvent: true, confirmation: true, impactLinks: true }
      });
      if (!target || !target.confirmation || target.clearingCaseId !== lockedCase.id || !["withheld", "final_confirmed", "supplemental"].includes(target.clearingEvent.kind)) {
        throw new ConflictException("补偿目标不存在、未确认或不属于当前清算事项");
      }
      const [forwardUsed, reversedUsed] = await Promise.all([
        tx.clearingAllocation.aggregate({
          where: { sourceEventVersionId: target.id, reversesAllocationId: null },
          _sum: { amountCents: true }
        }),
        tx.clearingAllocation.aggregate({
          where: { sourceEventVersionId: target.id, reversesAllocationId: { not: null } },
          _sum: { amountCents: true }
        })
      ]);
      const netUsedCents =
        (forwardUsed._sum.amountCents ?? 0n) - (reversedUsed._sum.amountCents ?? 0n);
      const sourceRemainingCents = target.amountCents - (netUsedCents > 0n ? netUsedCents : 0n);
      if (amountCents > sourceRemainingCents) throw new ConflictException("补偿金额超过原清分影响剩余容量");
      const sourceKind = target.clearingEvent.kind as ClearingAllocationInput["sourceKind"];
      allocations = [{ sourceEventVersionId: target.id, sourceKind, amountCents, sourceRemainingCents }];
      const sourceLinks = target.impactLinks;
      if (!sourceLinks.length) throw new ConflictException("补偿目标缺少正式经营账影响链");
      adjustment = {
        suffix: `takeover-${input.mappingId}`,
        adjustsFactId: sourceLinks[0]!.operatingFactId,
        reversesImpactIds: Object.fromEntries(sourceLinks.map((link) => [link.sourceImpactKey.replace(/^original:/, ""), link.id])),
        entryKind
      };
    } else if (eventKind === "final_confirmed") {
      const confirmedAgainstCapCents = await this.confirmedAgainstCap(tx, lockedCase.id);
      allocations = [{
        sourceEventVersionId: null,
        sourceKind: "authority_cap",
        amountCents,
        sourceRemainingCents: authority.authoritativeGrossCapCents - confirmedAgainstCapCents
      }];
    } else {
      // POL-215 historical tranches consume the obligation cap permanently;
      // a returned tranche is an append-only compensation, not restored capacity.
      const currentWithheld = await this.confirmedGuaranteeConsumedForTakeover(tx, lockedCase.id);
      try {
        assertGuaranteeWithholdingWithinCap(authority.authoritativeGrossCapCents, currentWithheld, amountCents);
      } catch (error) {
        throw new ConflictException(error instanceof Error ? error.message : "保证金暂扣累计金额超过权威上限");
      }
    }

    const eventId = randomUUID();
    const versionId = randomUUID();
    const fingerprint = fingerprintClearingCommand({
      action: "clearing.historical-import",
      aggregateId: `${input.manifestId}:${input.mappingId}`,
      expectedRevision: lockedCase.revision,
      actorUserId: input.actorUserId,
      delegatorUserId: input.delegatorUserId,
      payload: { entryKind, eventKind, amountCents: amountCents.toString(), authorityFingerprint: authority.authorityFingerprint, sourceFingerprint: input.sourceFingerprint }
    });
    const payloadSnapshot = jsonObject({
      authoritySnapshotRef: authority.authoritySnapshotRef,
      authorityFingerprint: authority.authorityFingerprint,
      governedSubjectKey: authority.governedSubjectKey,
      sourceDiscriminator: authority.sourceDiscriminator,
      sourceType: input.sourceType,
      sourceBusinessId: input.sourceBusinessId,
      sourceVersion: input.sourceVersion,
      sourceFingerprint: input.sourceFingerprint,
      businessReason: input.businessReason,
      historicalTakeoverManifestId: input.manifestId,
      historicalTakeoverMappingId: input.mappingId
    });
    const event = await tx.clearingEvent.create({
      data: { id: eventId, clearingCaseId: lockedCase.id, kind: eventKind, workflowStatus: "confirmed", revision: 1, currentVersionNo: 1, createdByUserId: input.actorUserId }
    });
    const version = await tx.clearingEventVersion.create({
      data: {
        id: versionId,
        clearingEventId: event.id,
        clearingCaseId: lockedCase.id,
        versionNo: 1,
        workflowStatus: "confirmed",
        amountCents,
        evidenceLevel,
        payloadSnapshot,
        actorSetSnapshot: input.actorIds,
        fingerprint,
        createdByUserId: input.actorUserId
      }
    });
    if (evidenceLevel === "B") {
      await tx.clearingEvidenceAttestation.create({
        data: {
          eventVersionId: version.id,
          attestedByUserId: input.attesterActorIds![0]!,
          attesterActorSetSnapshot: input.attesterActorIds!
        }
      });
    }
    const plan = buildClearingConfirmationPlan({
      kind: eventKind,
      amountCents,
      authoritativeGrossCapCents: authority.authoritativeGrossCapCents,
      confirmedAgainstCapCents: eventKind === "final_confirmed" ? await this.confirmedAgainstCap(tx, lockedCase.id) : 0n,
      category: authority.category,
      allocations
    });
    await this.persistConfirmation(tx, lockedCase, event, version, plan, {
      actualUserId: input.actorUserId,
      delegatorUserId: input.delegatorUserId,
      actorIds: [...input.actorIds]
    }, adjustment, input.existingOperatingFactId);
    await tx.clearingCase.update({ where: { id: lockedCase.id }, data: { revision: { increment: 1 } } });
    await this.audit.record(tx, {
      actorUserId: input.actorUserId,
      action: "clearing.historical-import",
      businessType: "clearing_event",
      businessId: version.id,
      metadata: jsonInput({
        manifestId: input.manifestId,
        mappingId: input.mappingId,
        authoritySnapshotRef: authority.authoritySnapshotRef,
        authorityFingerprint: authority.authorityFingerprint,
        sourceFingerprint: input.sourceFingerprint,
        eventKind,
        entryKind
      })
    });
    return { caseId: lockedCase.id, eventId: event.id, versionId: version.id, eventKind, amountCents, entryKind };
  }

  private async resolveAuthorityCaseInput(
    actorUserId: string,
    input: CreateClearingCaseDto,
    tx?: Tx
  ): Promise<ResolvedCreateClearingCaseInput> {
    if (!isAuthorityClearingCategory(input.category)) {
      return {
        ...input,
        projectId: requiredText(input.projectId, "项目不能为空"),
        constructionEnterpriseAssignmentId: requiredText(input.constructionEnterpriseAssignmentId, "施工企业档案不能为空"),
        governedSubjectKey: requiredText(input.governedSubjectKey, "清算事项标识不能为空"),
        authoritativeGrossCapCents: requiredText(input.authoritativeGrossCapCents, "权威上限不能为空")
      };
    }
    if (!this.authorities) throw new ConflictException("清算权威来源校验服务未启用，暂无法办理，请联系管理员");
    const selectionRef = requiredText(input.authoritySelectionRef, "清算必须选择系统提供的权威来源记录");
    const resolved = await this.authorities.resolveCaseSelection(actorUserId, {
      idempotencyKey: input.idempotencyKey,
      expectedRevision: input.expectedRevision,
      delegatorUserId: input.delegatorUserId,
      selectionRef,
      guaranteeTrancheAmountCents: input.guaranteeTrancheAmountCents
    }, input.category, tx);
    return {
      ...input,
      projectId: resolved.projectId,
      constructionEnterpriseAssignmentId: resolved.constructionEnterpriseAssignmentId,
      governedSubjectKey: resolved.governedSubjectKey,
      authoritativeGrossCapCents: resolved.authoritativeGrossCapCents.toString(),
      authorityVersionId: resolved.authorityVersionId,
      authoritySnapshotRef: resolved.authoritySnapshotRef,
      sourceDiscriminator: resolved.sourceDiscriminator,
      coverageKind: resolved.coverageKind,
      periodStart: resolved.periodStart
    };
  }

  async createEvent(actorUserId: string, caseId: string, input: CreateClearingEventDto) {
    validateEventInput(input);
    const identity = await this.resolveIdentity(
      actorUserId,
      input.delegatorUserId,
      "clearing.prepare",
      "clearing_case",
      caseId
    );
    const fingerprint = commandFingerprint("clearing.event.prepare", caseId, input, identity);
    return this.serializable(async (tx) => {
      const replay = await this.replay(tx, input.idempotencyKey, fingerprint);
      if (replay) return replay;
      const clearingCase = await this.lockCase(tx, caseId);
      assertRevision(clearingCase.revision, input.expectedRevision);
      const effectiveEventInput = authorityEventInput(clearingCase, input);
      await this.revalidateIdentity(
        identity,
        "clearing.prepare",
        "clearing_case",
        caseId
      );
      const eventId = randomUUID();
      const versionId = randomUUID();
      const frozenReconciliationIntent = input.reconciliationIntent
        ? await freezeClearingReconciliationIntent({
            tx,
            clearingCase,
            eventKind: input.kind,
            eventAmountCents: positiveCents(effectiveEventInput.amountCents),
            draft: input.reconciliationIntent,
            actorUserId: identity.actualUserId,
            selectionRefs: this.selectionRefs
          })
        : null;
      const payloadSnapshot = frozenReconciliationIntent
        ? {
            ...effectiveEventInput.payload,
            reconciliationIntent: frozenReconciliationIntent
          }
        : effectiveEventInput.payload;
      const eventVersionActorSet = mergeActorIds(identity.actorIds);
      const eventVersionFingerprint = frozenReconciliationIntent
        ? fingerprintClearingReconciliationEventVersion({
            clearingCaseId: clearingCase.id,
            eventKind: input.kind,
            amountCents: positiveCents(effectiveEventInput.amountCents).toString(),
            currencyCode: "CNY",
            previousVersionId: null,
            actorSetSnapshot: eventVersionActorSet,
            reconciliationIntent: frozenReconciliationIntent
          })
        : fingerprint;
      const event = await tx.clearingEvent.create({
        data: {
          id: eventId,
          clearingCaseId: clearingCase.id,
          kind: input.kind,
          workflowStatus: "draft",
          revision: 1,
          currentVersionNo: 1,
          createdByUserId: identity.actualUserId
        }
      });
      await tx.clearingEventVersion.create({
        data: {
          id: versionId,
          clearingEventId: eventId,
          clearingCaseId: clearingCase.id,
          versionNo: 1,
          workflowStatus: "draft",
          amountCents: positiveCents(effectiveEventInput.amountCents),
          payableRef: effectiveEventInput.payableRef,
          evidenceLevel: effectiveEventInput.evidenceLevel,
          payloadSnapshot: jsonObject(payloadSnapshot),
          actorSetSnapshot: eventVersionActorSet,
          fingerprint: eventVersionFingerprint,
          createdByUserId: identity.actualUserId
        }
      });
      await tx.clearingCase.update({
        where: { id: clearingCase.id },
        data: { revision: { increment: 1 } }
      });
      const result = { id: event.id, versionId, revision: 1, workflowStatus: "draft" };
      await this.receipt(tx, input, "clearing.event.prepare", event.id, fingerprint, identity, result);
      await this.audit.record(tx, {
        actorUserId,
        action: "clearing.event.prepare",
        businessType: "clearing_event",
        businessId: event.id,
        metadata: auditMetadata(identity, input.expectedRevision)
      });
      return result;
    });
  }

  async submitEvent(actorUserId: string, eventId: string, input: SubmitClearingEventDto) {
    validateCommand(input);
    const identity = await this.resolveIdentity(
      actorUserId,
      input.delegatorUserId,
      "clearing.submit",
      "clearing_event",
      eventId
    );
    const fingerprint = commandFingerprint("clearing.event.submit", eventId, input, identity);
    return this.serializable(async (tx) => {
      const replay = await this.replay(tx, input.idempotencyKey, fingerprint);
      if (replay) return replay;
      const event = await this.lockEvent(tx, eventId);
      assertRevision(event.revision, input.expectedRevision);
      const submitTransition = evaluateClearingEventTransition({
        action: "submit",
        workflowStatus: event.workflowStatus,
        hasRoleCapability: true
      });
      if (!submitTransition.ok) {
        throw new ConflictException("只有草稿事件可以提交；已退回事件必须先显式重开");
      }
      await this.revalidateIdentity(
        identity,
        "clearing.submit",
        "clearing_event",
        eventId
      );
      const current = await this.currentVersion(tx, event);
      const submittedReconciliationIntent = reconciliationIntentFrom(
        current.payloadSnapshot
      );
      assertRequiredReconciliationIntent(event.kind, submittedReconciliationIntent);
      if (submittedReconciliationIntent) {
        assertExactVersionCommand(input, current.id, current.fingerprint);
      }
      const nextVersionNo = event.currentVersionNo + 1;
      const versionId = randomUUID();
      const submittedActorSet = mergeActorIds(
        actorIds(current.actorSetSnapshot),
        identity.actorIds
      );
      const submittedFingerprint = submittedReconciliationIntent
        ? fingerprintClearingReconciliationEventVersion({
            clearingCaseId: event.clearingCaseId,
            eventKind: event.kind as ClearingEventKind,
            amountCents: current.amountCents.toString(),
            currencyCode: "CNY",
            previousVersionId: current.id,
            actorSetSnapshot: submittedActorSet,
            reconciliationIntent: submittedReconciliationIntent
          })
        : fingerprint;
      await tx.clearingEventVersion.create({
        data: {
          id: versionId,
          clearingEventId: event.id,
          clearingCaseId: event.clearingCaseId,
          versionNo: nextVersionNo,
          workflowStatus: "submitted",
          amountCents: current.amountCents,
          currencyCode: current.currencyCode,
          payableRef: current.payableRef,
          evidenceLevel: current.evidenceLevel,
          payloadSnapshot: jsonInput(current.payloadSnapshot),
          actorSetSnapshot: submittedActorSet,
          fingerprint: submittedFingerprint,
          previousVersionId: current.id,
          createdByUserId: identity.actualUserId
        }
      });
      const updated = await tx.clearingEvent.update({
        where: { id: event.id },
        data: {
          workflowStatus: "submitted",
          revision: { increment: 1 },
          currentVersionNo: nextVersionNo
        }
      });
      await tx.clearingCase.update({ where: { id: event.clearingCaseId }, data: { revision: { increment: 1 } } });
      const result = { id: event.id, versionId, revision: updated.revision, workflowStatus: "submitted" };
      await this.receipt(tx, input, "clearing.event.submit", event.id, fingerprint, identity, result);
      await this.audit.record(tx, {
        actorUserId,
        action: "clearing.event.submit",
        businessType: "clearing_event",
        businessId: event.id,
        metadata: auditMetadata(identity, input.expectedRevision)
      });
      return result;
    });
  }

  async attestEvent(actorUserId: string, eventId: string, input: AttestClearingEventDto) {
    validateCommand(input);
    const identity = await this.resolveIdentity(
      actorUserId,
      input.delegatorUserId,
      "clearing.attest",
      "clearing_event",
      eventId
    );
    const fingerprint = commandFingerprint("clearing.event.attest", eventId, input, identity);
    return this.serializable(async (tx) => {
      const replay = await this.replay(tx, input.idempotencyKey, fingerprint);
      if (replay) return replay;
      const event = await this.lockEvent(tx, eventId);
      assertRevision(event.revision, input.expectedRevision);
      if (!canTransitionClearingEventStatus("attest", event.workflowStatus)) {
        throw new ConflictException("只有已提交的 B 级证据可以实名核验");
      }
      const version = await this.currentVersion(tx, event);
      const preAttestTransition = evaluateClearingEventTransition({
        action: "attest",
        workflowStatus: version.workflowStatus,
        evidenceLevel: version.evidenceLevel,
        hasAttestation: false,
        hasRoleCapability: true
      });
      if (!preAttestTransition.ok) {
        throw new BadRequestException("只有当前 B 级已提交版本可以实名核验");
      }
      if (reconciliationIntentFrom(version.payloadSnapshot)) {
        assertExactVersionCommand(input, version.id, version.fingerprint);
      }
      const preparedOrSubmittedActorIds = mergeActorIds(
        actorIds(version.actorSetSnapshot),
        [event.createdByUserId, version.createdByUserId].filter(
          (id): id is string => typeof id === "string" && id.length > 0
        )
      );
      const handledBy = new Set(preparedOrSubmittedActorIds);
      if (identity.actorIds.some((id) => handledBy.has(id))) {
        throw new ConflictException(
          "B级证据须由另一位有权限的同事独立核验，创建人或提交人不能自行核验"
        );
      }
      await this.revalidateIdentity(
        identity,
        "clearing.attest",
        "clearing_event",
        eventId
      );
      const existing = await tx.clearingEvidenceAttestation.findUnique({
        where: { eventVersionId: version.id }
      });
      const attestTransition = evaluateClearingEventTransition({
        action: "attest",
        workflowStatus: event.workflowStatus,
        evidenceLevel: version.evidenceLevel,
        hasAttestation: Boolean(existing),
        hasRoleCapability: true
      });
      if (!attestTransition.ok) {
        throw new ConflictException("当前 B 级版本已经完成实名核验");
      }
      await tx.clearingEvidenceAttestation.create({
        data: {
          eventVersionId: version.id,
          attestedByUserId: identity.actualUserId,
          attesterActorSetSnapshot: identity.actorIds
        }
      });
      const updated = await tx.clearingEvent.update({
        where: { id: event.id },
        data: { revision: { increment: 1 } }
      });
      await tx.clearingCase.update({
        where: { id: event.clearingCaseId },
        data: { revision: { increment: 1 } }
      });
      const result = {
        id: event.id,
        versionId: version.id,
        revision: updated.revision,
        workflowStatus: "submitted",
        attested: true
      };
      await this.receipt(tx, input, "clearing.event.attest", event.id, fingerprint, identity, result);
      await this.audit.record(tx, {
        actorUserId,
        action: "clearing.event.attest",
        businessType: "clearing_event",
        businessId: event.id,
        metadata: auditMetadata(identity, input.expectedRevision)
      });
      return result;
    });
  }

  async reviseEvent(actorUserId: string, eventId: string, input: CreateClearingEventDto) {
    validateEventInput(input);
    const identity = await this.resolveIdentity(
      actorUserId,
      input.delegatorUserId,
      "clearing.prepare",
      "clearing_event",
      eventId
    );
    const fingerprint = commandFingerprint("clearing.event.revise", eventId, input, identity);
    return this.serializable(async (tx) => {
      const replay = await this.replay(tx, input.idempotencyKey, fingerprint);
      if (replay) return replay;
      const event = await this.lockEvent(tx, eventId);
      assertRevision(event.revision, input.expectedRevision);
      const reviseTransition = evaluateClearingEventTransition({
        action: "edit",
        workflowStatus: event.workflowStatus,
        hasRoleCapability: true
      });
      if (!reviseTransition.ok) {
        throw new ConflictException("只有草稿事件可以修订；已退回事件必须先显式重开");
      }
      if (event.kind !== input.kind) throw new BadRequestException("清分事件类型冻结后不能修改");
      await this.revalidateIdentity(
        identity,
        "clearing.prepare",
        "clearing_event",
        eventId
      );
      const current = await this.currentVersion(tx, event);
      const clearingCase = await this.lockCase(tx, event.clearingCaseId);
      const effectiveEventInput = authorityEventInput(
        clearingCase,
        input,
        current.evidenceLevel === "B" ? "B" : "A"
      );
      const nextVersionNo = event.currentVersionNo + 1;
      const versionId = randomUUID();
      const frozenReconciliationIntent = input.reconciliationIntent
        ? await freezeClearingReconciliationIntent({
            tx,
            clearingCase,
            eventKind: input.kind,
            eventAmountCents: positiveCents(effectiveEventInput.amountCents),
            draft: input.reconciliationIntent,
            actorUserId: identity.actualUserId,
            selectionRefs: this.selectionRefs
          })
        : null;
      const payloadSnapshot = frozenReconciliationIntent
        ? {
            ...effectiveEventInput.payload,
            reconciliationIntent: frozenReconciliationIntent
          }
        : effectiveEventInput.payload;
      const revisedActorSet = mergeActorIds(
        actorIds(current.actorSetSnapshot),
        identity.actorIds
      );
      const eventVersionFingerprint = frozenReconciliationIntent
        ? fingerprintClearingReconciliationEventVersion({
            clearingCaseId: event.clearingCaseId,
            eventKind: input.kind,
            amountCents: positiveCents(effectiveEventInput.amountCents).toString(),
            currencyCode: "CNY",
            previousVersionId: current.id,
            actorSetSnapshot: revisedActorSet,
            reconciliationIntent: frozenReconciliationIntent
          })
        : fingerprint;
      await tx.clearingEventVersion.create({
        data: {
          id: versionId,
          clearingEventId: event.id,
          clearingCaseId: event.clearingCaseId,
          versionNo: nextVersionNo,
          workflowStatus: "draft",
          amountCents: positiveCents(effectiveEventInput.amountCents),
          payableRef: effectiveEventInput.payableRef,
          evidenceLevel: effectiveEventInput.evidenceLevel,
          payloadSnapshot: jsonObject(payloadSnapshot),
          actorSetSnapshot: revisedActorSet,
          fingerprint: eventVersionFingerprint,
          previousVersionId: current.id,
          createdByUserId: identity.actualUserId
        }
      });
      const updated = await tx.clearingEvent.update({
        where: { id: event.id },
        data: {
          workflowStatus: "draft",
          revision: { increment: 1 },
          currentVersionNo: nextVersionNo
        }
      });
      await tx.clearingCase.update({ where: { id: event.clearingCaseId }, data: { revision: { increment: 1 } } });
      const result = { id: event.id, versionId, revision: updated.revision, workflowStatus: "draft" };
      await this.receipt(tx, input, "clearing.event.revise", event.id, fingerprint, identity, result);
      await this.audit.record(tx, {
        actorUserId,
        action: "clearing.event.revise",
        businessType: "clearing_event",
        businessId: event.id,
        metadata: auditMetadata(identity, input.expectedRevision)
      });
      return result;
    });
  }

  async confirmEvent(actorUserId: string, eventId: string, input: ConfirmClearingEventDto) {
    validateCommand(input);
    if (isVersionBoundConfirmation(input)) {
      validateVersionBoundConfirmation(input);
    } else {
      validateAllocationInputs(input.allocations ?? []);
    }
    const confirmationAction: BusinessAction = isVersionBoundConfirmation(input)
      ? await this.confirmationAction(eventId)
      : "clearing.confirm";
    const identity = await this.resolveIdentity(
      actorUserId,
      input.delegatorUserId,
      confirmationAction,
      "clearing_event",
      eventId
    );
    const fingerprint = commandFingerprint("clearing.event.confirm", eventId, input, identity);
    try {
      return await this.serializable(async (tx) => {
      const replay = await this.replay(tx, input.idempotencyKey, fingerprint);
      if (replay) return replay;
      const event = await this.lockEvent(tx, eventId);
      if (
        (event.kind === "technical_reversal") !==
        (confirmationAction === "clearing.reconciliation.reverse")
      ) {
        throw new ConflictException("清算技术反向动作与冻结事件类型已漂移");
      }
      assertRevision(event.revision, input.expectedRevision);
      if (!canTransitionClearingEventStatus("confirm", event.workflowStatus)) {
        throw new ConflictException("只有已提交事件可以确认");
      }
      const version = await this.currentVersion(tx, event);
      if (!canTransitionClearingEventStatus("confirm", version.workflowStatus)) {
        throw new ConflictException("当前事件版本不是已提交版本");
      }
      const reconciliationIntent = reconciliationIntentFrom(version.payloadSnapshot);
      assertRequiredReconciliationIntent(event.kind, reconciliationIntent);
      if (reconciliationIntent) {
        validateVersionBoundConfirmation(input);
        if (
          input.eventVersionId !== version.id ||
          input.expectedFingerprint !== version.fingerprint
        ) {
          throw new ConflictException("当前确认记录与待核验版本不一致，请刷新页面后重试");
        }
      } else if (isVersionBoundConfirmation(input)) {
        throw new BadRequestException("历史确认记录不支持新版版本绑定方式，请刷新页面后重试");
      }
      let attestation: ClearingEvidenceAttestation | null = null;
      if (version.evidenceLevel === "B") {
        attestation = await tx.clearingEvidenceAttestation.findUnique({
          where: { eventVersionId: version.id }
        });
      }
      const confirmTransition = evaluateClearingEventTransition({
        action: "confirm",
        workflowStatus: event.workflowStatus,
        evidenceLevel: version.evidenceLevel,
        hasAttestation: Boolean(attestation),
        hasRoleCapability: true
      });
      if (!confirmTransition.ok) {
        if (confirmTransition.reason === "attestation_required") {
          throw new BadRequestException(
            "B级证据缺少独立实名复核声明，不允许直接确认"
          );
        }
        throw new ConflictException("只有已提交事件可以确认");
      }
      if (attestation) {
        if (
          reconciliationIntent &&
          input.attestationId &&
          input.attestationId !== attestation.id
        ) {
          throw new ConflictException("当前引用的实名核验记录与已提交版本不一致，请刷新页面后重试");
        }
        assertClearingActorsDisjoint(
          actorIds(attestation.attesterActorSetSnapshot),
          identity.actorIds
        );
      }
      assertClearingActorsDisjoint(actorIds(version.actorSetSnapshot), identity.actorIds);
      const clearingCase = await this.lockCase(tx, event.clearingCaseId);
      if (
        reconciliationIntent &&
        input.expectedCaseRevision !== clearingCase.revision
      ) {
        throw new ConflictException("清算事项版本冲突，请刷新后基于最新版本重试");
      }
      await this.revalidateIdentityInTransaction(
        tx,
        identity,
        confirmationAction,
        "clearing_event",
        eventId
      );
      if (reconciliationIntent?.operation === "add_coverage") {
        await this.assertCoverageTargetStillCurrent(
          tx,
          clearingCase,
          reconciliationIntent
        );
      }

      if (event.kind === "pending_reconciliation") {
        await this.ensurePendingHasWithheld(
          tx,
          clearingCase,
          event,
          version,
          input,
          identity,
          attestation,
          reconciliationIntent
        );
      }

      if (clearingCase.sourceDiscriminator === "construction_enterprise_guarantee" && event.kind === "withheld") {
        const currentWithheld = await this.confirmedGuaranteeWithheld(tx, clearingCase.id);
        try {
          assertGuaranteeWithholdingWithinCap(clearingCase.authoritativeGrossCapCents, currentWithheld, version.amountCents);
        } catch (error) {
          throw new ConflictException(error instanceof Error ? error.message : "保证金暂扣累计金额超过权威上限");
        }
      }
      if (
        !reconciliationIntent &&
        clearingCase.sourceDiscriminator &&
        (input.allocations ?? []).some((allocation) => allocation.sourceEventVersionId)
      ) {
        throw new BadRequestException("当前清分分配不支持直接传入历史版本编号，请从列表重新选择有效来源");
      }

      const confirmedAgainstCapCents = await this.confirmedAgainstCap(tx, clearingCase.id);
      const allocations = reconciliationIntent
        ? await this.frozenAllocationInputs(tx, clearingCase, reconciliationIntent)
        : await this.allocationInputs(tx, clearingCase, event.kind as ClearingEventKind, input, identity.actualUserId);
      const plan = buildClearingConfirmationPlan({
        kind: event.kind as ClearingEventKind,
        amountCents: version.amountCents,
        authoritativeGrossCapCents: clearingCase.authoritativeGrossCapCents,
        confirmedAgainstCapCents,
        category: clearingCase.category as never,
        allocations
      });
      await this.persistConfirmation(
        tx,
        clearingCase,
        event,
        version,
        plan,
        identity,
        undefined,
        undefined,
        reconciliationIntent ?? undefined
      );
      if (reconciliationIntent) {
        await tx.$queryRaw<Array<{ relation_set_hash: string }>>(Prisma.sql`
          SELECT public."pol275_append_reconciliation_set"(
            ${version.id},
            ${version.fingerprint}
          ) AS relation_set_hash
        `);
        await bumpProjectLedgerWatermarks(tx, [clearingCase.projectId]);
      }
      const updated = await tx.clearingEvent.update({
        where: { id: event.id },
        data: { workflowStatus: "confirmed", revision: { increment: 1 } }
      });
      await tx.clearingCase.update({ where: { id: clearingCase.id }, data: { revision: { increment: 1 } } });
      const result = { id: event.id, versionId: version.id, revision: updated.revision, workflowStatus: "confirmed" };
      await this.receipt(tx, input, "clearing.event.confirm", event.id, fingerprint, identity, result);
      await this.audit.record(tx, {
        actorUserId,
        action: "clearing.event.confirm",
        businessType: "clearing_event",
        businessId: event.id,
        metadata: auditMetadata(identity, input.expectedRevision, plan)
      });
      return result;
      });
    } catch (error) {
      if (!(error instanceof ClearingConfirmationAuthorizationDriftException)) {
        throw error;
      }
      await this.serializable((tx) => this.audit.record(tx, {
        actorUserId,
        action: "clearing.event.confirm.denied",
        businessType: "clearing_event",
        businessId: eventId,
        metadata: {
          reasonCode: error.reasonCode,
          requiredAction: confirmationAction,
          expectedRevision: input.expectedRevision,
          resourceFingerprint: opaqueAuditFingerprint(eventId),
          actualActorFingerprint: opaqueAuditFingerprint(identity.actualUserId),
          delegatorActorFingerprint: identity.delegatorUserId
            ? opaqueAuditFingerprint(identity.delegatorUserId)
            : null
        }
      }));
      throw error;
    }
  }

  async returnEvent(actorUserId: string, eventId: string, input: ReturnClearingEventDto) {
    requiredText(input.reason, "退回原因不能为空");
    return this.workflowCommand(actorUserId, eventId, input, "clearing.return", "returned", "clearing.event.return");
  }

  async deleteEventDraft(actorUserId: string, eventId: string, expectedRevision: number) {
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      throw new BadRequestException("草稿版本必须是正整数");
    }
    return this.serializable(async (tx) => {
      const event = await tx.clearingEvent.findUnique({
        where: { id: eventId },
        select: { id: true, clearingCase: { select: { projectId: true } } }
      });
      if (!event) throw new NotFoundException("清分事件不存在，请刷新后重试");
      await assertProjectAllowsClearing(tx, event.clearingCase.projectId);
      await this.resolveIdentity(actorUserId, undefined, "clearing.prepare", "clearing_project", event.clearingCase.projectId);
      const [result] = await tx.$queryRaw<Array<{ deleted: boolean }>>(Prisma.sql`
        SELECT public.jg_delete_unsubmitted_clearing_event_draft(${eventId}, ${actorUserId}, ${expectedRevision}::integer) AS deleted
      `);
      if (!result?.deleted) {
        throw new ConflictException("只能删除本人尚未提交、无核验确认且版本未变化的草稿事件，请刷新后核对");
      }
      return { id: eventId, deleted: true };
    });
  }

  async reopenEvent(actorUserId: string, eventId: string, input: ReopenClearingEventDto) {
    requiredText(input.reason, "重开原因不能为空");
    return this.workflowCommand(actorUserId, eventId, input, "clearing.reopen", "draft", "clearing.event.reopen");
  }

  async withdrawEvent(actorUserId: string, eventId: string, input?: WithdrawClearingEventDto) {
    const rawReason = typeof input?.reason === "string" ? input.reason.trim() : "";
    if (rawReason.length > 500) {
      throw new BadRequestException("撤回原因不能超过 500 字");
    }
    const reason = rawReason || null;
    const idempotencyKey = input?.idempotencyKey?.trim() || randomUUID();
    validateIdempotencyKey(idempotencyKey);
    const identity = await this.resolveIdentity(
      actorUserId,
      input?.delegatorUserId,
      "clearing.submit",
      "clearing_event",
      eventId
    );
    const cmdInput = {
      idempotencyKey,
      expectedRevision: input?.expectedRevision ?? 0,
      delegatorUserId: input?.delegatorUserId,
      reason
    };
    const fingerprint = commandFingerprint("clearing.event.withdraw", eventId, cmdInput, identity);
    return this.serializable(async (tx) => {
      const replay = await this.replay(tx, idempotencyKey, fingerprint);
      if (replay) return replay;
      const event = await this.lockEvent(tx, eventId);
      if (input?.expectedRevision !== undefined) {
        assertRevision(event.revision, input.expectedRevision);
      }
      if (!canTransitionClearingEventStatus("withdraw", event.workflowStatus)) {
        throw new ConflictException("只有已提交待确认状态的清算事件可以撤回；已确认或草稿事件不可撤回");
      }
      const current = await this.currentVersion(tx, event);
      if (!canTransitionClearingEventStatus("withdraw", current.workflowStatus)) {
        throw new ConflictException("当前清算事件版本不是已提交状态，不可撤回");
      }
      if (typeof (tx as unknown as { clearingConfirmation?: { findUnique?: unknown } }).clearingConfirmation?.findUnique === "function") {
        const confirmation = await tx.clearingConfirmation.findUnique({
          where: { eventVersionId: current.id },
          select: { id: true }
        });
        if (confirmation) {
          throw new ConflictException("该清算事件已确认生效，不可撤回");
        }
      }
      const withdrawTransition = evaluateClearingEventTransition({
        action: "withdraw",
        workflowStatus: current.workflowStatus,
        actorUserId: identity.actualUserId,
        ownerUserId: current.createdByUserId,
        hasRoleCapability: true
      });
      if (!withdrawTransition.ok) {
        if (withdrawTransition.reason === "owner_required") {
          throw new ForbiddenException("仅原提交发起人本人可撤回该清算事件");
        }
        throw new ConflictException("当前清算事件版本不是已提交状态，不可撤回");
      }
      await this.revalidateIdentity(identity, "clearing.submit", "clearing_event", eventId);
      const nextVersionNo = event.currentVersionNo + 1;
      const versionId = randomUUID();
      const draftActorSet = actorIds(current.actorSetSnapshot);
      const reconciliationIntent = reconciliationIntentFrom(current.payloadSnapshot);
      const nextFingerprint = reconciliationIntent
        ? fingerprintClearingReconciliationEventVersion({
            clearingCaseId: event.clearingCaseId,
            eventKind: event.kind as ClearingEventKind,
            amountCents: current.amountCents.toString(),
            currencyCode: "CNY",
            previousVersionId: current.id,
            actorSetSnapshot: draftActorSet,
            reconciliationIntent
          })
        : fingerprint;
      await tx.clearingEventVersion.create({
        data: {
          id: versionId,
          clearingEventId: event.id,
          clearingCaseId: event.clearingCaseId,
          versionNo: nextVersionNo,
          workflowStatus: "draft",
          amountCents: current.amountCents,
          currencyCode: current.currencyCode,
          payableRef: current.payableRef,
          evidenceLevel: current.evidenceLevel,
          payloadSnapshot: jsonInput(current.payloadSnapshot),
          actorSetSnapshot: draftActorSet,
          fingerprint: nextFingerprint,
          previousVersionId: current.id,
          createdByUserId: identity.actualUserId
        }
      });
      const updated = await tx.clearingEvent.update({
        where: { id: event.id },
        data: {
          workflowStatus: "draft",
          revision: { increment: 1 },
          currentVersionNo: nextVersionNo
        }
      });
      await tx.clearingCase.update({
        where: { id: event.clearingCaseId },
        data: { revision: { increment: 1 } }
      });
      const result = {
        id: event.id,
        versionId,
        revision: updated.revision,
        workflowStatus: "draft"
      };
      await this.receipt(
        tx,
        { idempotencyKey, expectedRevision: event.revision, delegatorUserId: input?.delegatorUserId },
        "clearing.event.withdraw",
        event.id,
        fingerprint,
        identity,
        result
      );
      await this.audit.record(tx, {
        actorUserId,
        action: "clearing.event.withdraw",
        businessType: "clearing_event",
        businessId: event.id,
        metadata: {
          ...auditMetadata(identity, event.revision),
          previousVersionId: current.id,
          versionId,
          reason
        }
      });
      return result;
    });
  }

  private async workflowCommand(
    actorUserId: string,
    eventId: string,
    input: ReturnClearingEventDto | ReopenClearingEventDto,
    action: BusinessAction,
    targetStatus: "returned" | "draft",
    auditAction: string
  ) {
    validateCommand(input);
    const identity = await this.resolveIdentity(
      actorUserId,
      input.delegatorUserId,
      action,
      "clearing_event",
      eventId
    );
    const fingerprint = commandFingerprint(auditAction, eventId, input, identity);
    return this.serializable(async (tx) => {
      const replay = await this.replay(tx, input.idempotencyKey, fingerprint);
      if (replay) return replay;
      const event = await this.lockEvent(tx, eventId);
      assertRevision(event.revision, input.expectedRevision);
      const workflowAction = targetStatus === "returned" ? "return" : "reopen";
      const workflowTransition = evaluateClearingEventTransition({
        action: workflowAction,
        workflowStatus: event.workflowStatus,
        hasRoleCapability: true
      });
      if (!workflowTransition.ok) {
        throw new ConflictException(
          workflowAction === "return"
            ? "只有已提交事件可以退回"
            : "只有已退回事件可以重开"
        );
      }
      const nextStatus = CLEARING_EVENT_TRANSITIONS[workflowAction].nextStatus;
      await this.revalidateIdentity(identity, action, "clearing_event", eventId);
      const updated = await tx.clearingEvent.update({
        where: { id: event.id },
        data: { workflowStatus: nextStatus, revision: { increment: 1 } }
      });
      await tx.clearingCase.update({ where: { id: event.clearingCaseId }, data: { revision: { increment: 1 } } });
      const result = { id: event.id, revision: updated.revision, workflowStatus: nextStatus };
      await this.receipt(tx, input, auditAction, event.id, fingerprint, identity, result);
      await this.audit.record(tx, {
        actorUserId,
        action: auditAction,
        businessType: "clearing_event",
        businessId: event.id,
        metadata: { ...auditMetadata(identity, input.expectedRevision), reason: requiredText(input.reason, "原因不能为空") }
      });
      return result;
    });
  }

  private async persistConfirmation(
    tx: Tx,
    clearingCase: ClearingCase,
    event: ClearingEvent,
    version: ClearingEventVersion,
    plan: ClearingConfirmationPlan,
    identity: ActorIdentity,
    adjustment?: {
      suffix: string;
      adjustsFactId: string;
      entryKind: OperatingFactEntryKind;
      reversesImpactIds: Readonly<Record<string, string>>;
    },
    linkedOperatingFactId?: string,
    reconciliationIntent?: Record<string, unknown>
  ) {
    await tx.clearingConfirmation.create({
      data: {
        eventVersionId: version.id,
        confirmedByUserId: identity.actualUserId,
        confirmerActorSetSnapshot: identity.actorIds
      }
    });
    const frozenAllocationPlans = reconciliationIntent
      ? reconciliationEventAllocations(reconciliationIntent)
      : [];
    for (const [allocationIndex, allocation] of plan.allocations.entries()) {
      const frozen = frozenAllocationPlans[allocationIndex];
      if (
        reconciliationIntent &&
        (!frozen ||
          frozen.allocationSourceKind !== allocation.sourceKind ||
          frozen.sourceEventVersionId !== allocation.sourceEventVersionId ||
          positiveCents(frozen.amountCents) !== allocation.amountCents)
      ) {
        throw new ConflictException("已锁定的清算分配方案与当前确认内容不一致，请刷新后重试");
      }
      await tx.clearingAllocation.create({
        data: {
          ...(frozen ? { id: frozen.clearingAllocationId } : {}),
          eventVersionId: version.id,
          sourceEventVersionId: allocation.sourceEventVersionId,
          sourceKind: allocation.sourceKind,
          amountCents: allocation.amountCents,
          sourceRemainingAfterCents: allocation.sourceRemainingAfterCents,
          ...(allocation.reversesAllocationId
            ? { reversesAllocationId: allocation.reversesAllocationId }
            : {})
        }
      });
    }
    if (
      reconciliationIntent &&
      frozenAllocationPlans.length !== plan.allocations.length
    ) {
      throw new ConflictException("已锁定的清算分配方案明细不完整或包含多余条目，请刷新后重试");
    }
    if (
      event.kind === "technical_reversal" &&
      reconciliationIntent?.operation === "reverse_resolution"
    ) {
      await this.persistTechnicalReversalImpacts(
        tx,
        clearingCase,
        event,
        version,
        plan,
        frozenAllocationPlans,
        identity
      );
      return;
    }
    if (!plan.impacts.length) return;

    if (event.kind === "returned") {
      for (const [index, allocation] of plan.allocations.entries()) {
        if (!allocation.sourceEventVersionId) continue;
        const frozen = frozenAllocationPlans[index];
        const frozenSource = frozen ? asRecord(frozen.frozenSource) : null;
        const sourceImpactIds = frozenSource?.kind === "prior_economic_event"
          ? priorEconomicSourceImpactIds(frozenSource)
          : null;
        const sourceLinks = await tx.clearingImpactLink.findMany({
          where: sourceImpactIds
            ? {
                eventVersionId: allocation.sourceEventVersionId,
                id: { in: sourceImpactIds }
              }
            : { eventVersionId: allocation.sourceEventVersionId },
          orderBy: { sourceImpactKey: "asc" }
        });
        if (
          !sourceLinks.length ||
          (sourceImpactIds &&
            (sourceLinks.length !== 2 ||
              !sourceLinks.every((link) => sourceImpactIds.includes(link.id)) ||
              ![
                "original:confirmed-cost",
                "original:construction-enterprise-funds-decrease"
              ].every((key) =>
                sourceLinks.some((link) => link.sourceImpactKey === key)
              )))
        ) {
          throw new ConflictException("退回来源缺少已核定的经营账记录");
        }
        const sourceFactIds = new Set(sourceLinks.map((link) => link.operatingFactId));
        if (sourceFactIds.size !== 1) {
          throw new ConflictException("退回来源经营账数据异常，请停止操作并复核数据");
        }
        const partialPlan = buildClearingConfirmationPlan({
          kind: "returned",
          amountCents: allocation.amountCents,
          authoritativeGrossCapCents: clearingCase.authoritativeGrossCapCents,
          confirmedAgainstCapCents: 0n,
          category: requiredClearingCategory(clearingCase.category),
          allocations: [allocation]
        });
        await this.appendLedger(tx, clearingCase, event, version, partialPlan, identity, {
          suffix: `return-${index + 1}`,
          adjustsFactId: sourceLinks[0]!.operatingFactId,
          entryKind: adjustment?.entryKind ?? "correction",
          reversesImpactIds: reverseImpactIds(partialPlan, sourceLinks)
        });
      }
      return;
    }
    await this.appendLedger(tx, clearingCase, event, version, plan, identity, undefined, linkedOperatingFactId);
  }

  private async persistTechnicalReversalImpacts(
    tx: Tx,
    clearingCase: ClearingCase,
    event: ClearingEvent,
    version: ClearingEventVersion,
    plan: ClearingConfirmationPlan,
    frozenAllocationPlans: ReturnType<typeof reconciliationEventAllocations>,
    identity: ActorIdentity
  ) {
    for (const [index, allocation] of plan.allocations.entries()) {
      const frozen = frozenAllocationPlans[index];
      const reversesAllocationId = allocation.reversesAllocationId;
      if (!frozen || !reversesAllocationId) {
        throw new ConflictException("冲销记录缺少对应的原清算分配明细");
      }
      const originalLine = await tx.clearingReconciliationResolutionLine.findUnique({
        where: { clearingAllocationId: reversesAllocationId },
        include: {
          resolution: {
            include: {
              decisionEventVersion: {
                include: { clearingEvent: true, impactLinks: true }
              }
            }
          }
        }
      });
      if (
        !originalLine ||
        originalLine.clearingCaseId !== clearingCase.id ||
        originalLine.resolution.entryKind !== "resolution"
      ) {
        throw new ConflictException("冲销分配明细未关联同事项的原核销记录");
      }
      const originalKind = originalLine.resolution.decisionEventVersion
        .clearingEvent.kind as ClearingEventKind;
      if (
        originalKind !== "final_confirmed" &&
        originalKind !== "supplemental" &&
        originalKind !== "returned"
      ) {
        throw new ConflictException("技术反向原解决没有可反向的经济事件");
      }
      const forwardPlan = buildClearingConfirmationPlan({
        kind: originalKind,
        amountCents: allocation.amountCents,
        authoritativeGrossCapCents:
          clearingCase.authoritativeGrossCapCents > allocation.amountCents
            ? clearingCase.authoritativeGrossCapCents
            : allocation.amountCents,
        confirmedAgainstCapCents: 0n,
        category: requiredClearingCategory(clearingCase.category),
        allocations: [{
          sourceEventVersionId: allocation.sourceEventVersionId,
          sourceKind: allocation.sourceKind,
          amountCents: allocation.amountCents,
          sourceRemainingCents: allocation.amountCents
        }]
      });
      const reversePlan: ClearingConfirmationPlan = {
        allocations: [],
        impacts: forwardPlan.impacts.map((impact) => ({
          ...impact,
          direction:
            impact.direction === "increase"
              ? "decrease"
              : impact.direction === "decrease"
                ? "increase"
                : impact.direction
        }))
      };
      const sourceLinks = originalLine.resolution.decisionEventVersion.impactLinks;
      const originalIntent = reconciliationIntentFrom(
        originalLine.resolution.decisionEventVersion.payloadSnapshot
      );
      if (!originalIntent) {
        throw new ConflictException("清算原解决记录缺少冻结依据，请联系管理员核查");
      }
      const originalAllocationNo = reconciliationEventAllocations(originalIntent)
        .find((candidate) => candidate.clearingAllocationId === reversesAllocationId)
        ?.allocationNo;
      const sourcePrefix = originalKind === "returned"
        ? `return-${originalAllocationNo}:`
        : "original:";
      if (originalKind === "returned" && !originalAllocationNo) {
        throw new ConflictException("冲销记录无法定位原退回分配顺序");
      }
      const reversesImpactIds = Object.fromEntries(
        reversePlan.impacts.map((impact) => {
          const source = sourceLinks.find(
            (link) => link.sourceImpactKey === `${sourcePrefix}${impact.sourceImpactKey}`
          );
          if (!source) {
            throw new ConflictException("冲销记录缺少对应的原资金影响明细");
          }
          return [impact.sourceImpactKey, source.id];
        })
      );
      const sourceFactIds = new Set(
        sourceLinks
          .filter((link) => Object.values(reversesImpactIds).includes(link.id))
          .map((link) => link.operatingFactId)
      );
      if (sourceFactIds.size !== 1) {
        throw new ConflictException("技术反向原经营影响不属于唯一事实");
      }
      await this.appendLedger(
        tx,
        clearingCase,
        event,
        version,
        reversePlan,
        identity,
        {
          suffix: `technical-${index + 1}`,
          adjustsFactId: [...sourceFactIds][0]!,
          entryKind: "correction",
          reversesImpactIds
        }
      );
    }
  }

  private async appendLedger(
    tx: Tx,
    clearingCase: ClearingCase,
    event: ClearingEvent,
    version: ClearingEventVersion,
    plan: ClearingConfirmationPlan,
    identity: ActorIdentity,
    adjustment?: {
      suffix: string;
      adjustsFactId: string;
      entryKind: OperatingFactEntryKind;
      reversesImpactIds: Readonly<Record<string, string>>;
    },
    linkedOperatingFactId?: string
  ) {
    const occurredAt = new Date();
    const [project, assignment] = await Promise.all([
      tx.project.findUnique({ where: { id: clearingCase.projectId }, select: { operatingLedgerEffectiveDate: true } }),
      tx.projectAffiliateAssignment.findFirst({
        where: {
          id: clearingCase.constructionEnterpriseAssignmentId,
          projectId: clearingCase.projectId,
          effectiveFrom: { lte: occurredAt },
          OR: [{ endedAt: null }, { endedAt: { gt: occurredAt } }]
        }
      })
    ]);
    if (!project?.operatingLedgerEffectiveDate) throw new BadRequestException("项目尚未启用经营账");
    if (!assignment) throw new BadRequestException("当前施工企业档案已失效");
    const suffix = adjustment?.suffix ?? "original";
    if (
      adjustment &&
      plan.impacts.some((impact) => !adjustment.reversesImpactIds[impact.sourceImpactKey])
    ) {
      throw new ConflictException("退回来源影响链不完整，请停止操作并复核数据");
    }
    const sourceBusinessId = suffix === "original" ? version.id : `${version.id}:${suffix}`;
    const constructionEnterprise = { kind: "construction_enterprise" as const, id: assignment.businessPartyId };
    const impacts: Extract<OperatingImpactInput, { amountCents: bigint }>[] = plan.impacts.map((impact) => ({
      idempotencyKey: `${CLEARING_SOURCE_TYPE}:${sourceBusinessId}:${impact.sourceImpactKey}`,
      sourceImpactKey: impact.sourceImpactKey,
      impactKind: impact.impactKind,
      amountCents: impact.amountCents,
      direction: impact.direction,
      subjectRole: "cost_bearing_company",
      subject: constructionEnterprise,
      costCategoryCode: impact.costCategoryCode,
      description: `清分事项 ${clearingCase.governedSubjectKey}`,
      impactSnapshot: {
        clearingCaseId: clearingCase.id,
        clearingEventId: event.id,
        clearingEventVersionId: version.id,
        category: clearingCase.category,
        kind: event.kind,
        sourceImpactKey: impact.sourceImpactKey
      }
    }));
    const input: AppendOperatingFactInput = {
      projectId: clearingCase.projectId,
      sourceType: CLEARING_SOURCE_TYPE,
      sourceBusinessId,
      sourceBusinessCode: `CLR-${event.id.slice(0, 8)}-V${version.versionNo}`,
      sourceVersion: version.versionNo,
      idempotencyKey: `${CLEARING_SOURCE_TYPE}:${sourceBusinessId}`,
      occurredAt,
      confirmedAt: occurredAt,
      confirmedByUserId: identity.actualUserId,
      factKind: "construction_enterprise_deduction",
      operatingLevel: "construction_enterprise",
      evidenceLevel: requiredEvidenceLevel(version.evidenceLevel),
      amountCents: impacts.reduce((maximum, impact) => impact.amountCents > maximum ? impact.amountCents : maximum, 0n),
      currencyCode: "CNY",
      direction: "neutral",
      isBeforeOperatingLedgerEffectiveDate: occurredAt < project.operatingLedgerEffectiveDate,
      affiliateAssignmentId: assignment.id,
      affiliateBusinessPartyVersionId: assignment.businessPartyVersionId,
      affiliateNameSnapshot: assignment.affiliateNameSnapshot,
      affiliateCreditCodeSnapshot: assignment.affiliateCreditCodeSnapshot ?? undefined,
      sourceSnapshot: {
        clearingCaseId: clearingCase.id,
        clearingEventId: event.id,
        clearingEventVersionId: version.id,
        kind: event.kind,
        workflowStatus: "confirmed",
        amountCents: version.amountCents.toString(),
        category: clearingCase.category,
        governedSubjectKey: clearingCase.governedSubjectKey,
        payload: version.payloadSnapshot,
        actorSet: identity.actorIds,
        impacts: impacts.map((impact) => ({
          sourceImpactKey: impact.sourceImpactKey,
          impactKind: impact.impactKind,
          amountCents: impact.amountCents.toString(),
          direction: impact.direction
        }))
      } as Prisma.InputJsonObject,
      subjects: { costBearingCompany: constructionEnterprise },
      impacts,
      ...(adjustment ? { adjustsFactId: adjustment.adjustsFactId } : {})
    };
    let linkedFact: Prisma.OperatingFactGetPayload<{ include: { impacts: true } }> | null = null;
    const linkedImpactIds = new Map<string, string>();
    if (linkedOperatingFactId) {
      if (adjustment || suffix !== "original") throw new ConflictException("只有原始历史来源可以绑定既有经营事实");
      linkedFact = await tx.operatingFact.findUnique({
        where: { id: linkedOperatingFactId },
        include: { impacts: true }
      });
      const payload = version.payloadSnapshot as Record<string, unknown>;
      const sourceSnapshot = input.sourceSnapshot as Record<string, unknown>;
      const expectedAffiliateBusinessPartyVersionId = typeof sourceSnapshot.affiliateBusinessPartyVersionId === "string"
        ? sourceSnapshot.affiliateBusinessPartyVersionId
        : null;
      if (!expectedAffiliateBusinessPartyVersionId) {
        throw new ConflictException("历史经营记录缺少施工企业档案版本信息，无法继续，请先核对历史数据");
      }
      if (
        !linkedFact ||
        linkedFact.projectId !== clearingCase.projectId ||
        linkedFact.sourceType !== payload.sourceType ||
        linkedFact.sourceBusinessId !== payload.sourceBusinessId ||
        linkedFact.sourceVersion !== payload.sourceVersion ||
        linkedFact.factKind !== "construction_enterprise_deduction" ||
        linkedFact.entryKind !== "original" ||
        linkedFact.status !== "confirmed" ||
        linkedFact.amountCents !== version.amountCents ||
        linkedFact.affiliateAssignmentId !== clearingCase.constructionEnterpriseAssignmentId ||
        linkedFact.affiliateBusinessPartyVersionId !== expectedAffiliateBusinessPartyVersionId
      ) {
        throw new ConflictException("历史经营记录与清算权威来源不一致，无法继续，请先核对数据");
      }
      const consumedImpactIds = new Set<string>();
      for (const impact of impacts) {
        const candidates = linkedFact.impacts.filter((candidate) =>
          !consumedImpactIds.has(candidate.id) &&
          candidate.impactKind === impact.impactKind &&
          candidate.amountCents === impact.amountCents &&
          candidate.direction === impact.direction
        );
        if (candidates.length > 1) throw new ConflictException("历史经营记录存在多条关联流水，无法自动衔接，请先人工核对");
        const candidate = candidates[0];
        if (candidate) {
          consumedImpactIds.add(candidate.id);
          linkedImpactIds.set(impact.sourceImpactKey, candidate.id);
        }
      }
    }
    const ledgerImpacts = impacts.filter((impact) => !linkedImpactIds.has(impact.sourceImpactKey));
    const result = ledgerImpacts.length
      ? await this.ledger.appendConfirmedSourceInTransaction(
          tx as OperatingLedgerTransaction,
          { ...input, amountCents: ledgerImpacts.reduce((maximum, impact) => impact.amountCents > maximum ? impact.amountCents : maximum, 0n), impacts: ledgerImpacts },
          identity.actualUserId,
          adjustment?.entryKind ?? "original"
        )
      : linkedFact
        ? { id: linkedFact.id, projectId: linkedFact.projectId, sourceType: linkedFact.sourceType, sourceBusinessId: linkedFact.sourceBusinessId, created: false, impactIds: [] }
        : (() => { throw new ConflictException("正式经营账缺少对应的明细记录"); })();
    const linkRows = impacts.map((impact) => {
      const linkedImpactId = linkedImpactIds.get(impact.sourceImpactKey);
      const impactId = linkedImpactId ?? result.impactIds[ledgerImpacts.findIndex((entry) => entry.sourceImpactKey === impact.sourceImpactKey)];
      if (!impactId) throw new Error("经营账记录未返回完整影响分录");
      return {
        eventVersionId: version.id,
        operatingFactId: linkedImpactId && linkedFact ? linkedFact.id : result.id,
        operatingImpactId: impactId,
        sourceImpactKey: `${suffix}:${impact.sourceImpactKey}`,
        amountCents: impact.amountCents,
        reversesImpactId: adjustment?.reversesImpactIds[impact.sourceImpactKey]
      };
    });
    if (linkRows.length > 1 && typeof tx.clearingImpactLink.createMany === "function") {
      await tx.clearingImpactLink.createMany({ data: linkRows });
    } else {
      for (const data of linkRows) {
        await tx.clearingImpactLink.create({ data });
      }
    }
  }

  private async ensurePendingHasWithheld(
    tx: Tx,
    clearingCase: ClearingCase,
    event: ClearingEvent,
    version: ClearingEventVersion,
    input: ConfirmClearingEventDto,
    identity: ActorIdentity,
    attestation: ClearingEvidenceAttestation | null,
    reconciliationIntent: Record<string, unknown> | null
  ) {
    const rawItemDefinition = reconciliationIntent?.itemDefinition;
    const itemDefinition =
      rawItemDefinition &&
      typeof rawItemDefinition === "object" &&
      !Array.isArray(rawItemDefinition)
        ? rawItemDefinition as Record<string, unknown>
        : null;
    const replacementReliefRevisionId =
      itemDefinition &&
      itemDefinition.mode === "replacement" &&
      itemDefinition.correctsDefinitionReversalId === null &&
      typeof itemDefinition.replacesRevisionId === "string"
        ? itemDefinition.replacesRevisionId
        : null;
    const rows = await tx.$queryRaw<Array<{ remaining: bigint }>>(Prisma.sql`
      SELECT COALESCE(SUM(
        source."amountCents"
        - COALESCE((
            SELECT SUM(CASE WHEN allocation."reversesAllocationId" IS NULL
              THEN allocation."amountCents" ELSE -allocation."amountCents" END)
            FROM "ClearingAllocation" allocation
            WHERE allocation."sourceEventVersionId" = source.id
          ), 0)
        - public."pol275_active_coverage_occupancy"(source.id)
        + CASE WHEN ${replacementReliefRevisionId}::text IS NULL THEN 0 ELSE COALESCE((
            SELECT SUM(coverage."amountCents") - COALESCE(SUM((
              SELECT COALESCE(SUM(CASE WHEN resolution."entryKind" = 'resolution'
                THEN line."amountCents" ELSE -line."amountCents" END), 0)
              FROM "ClearingReconciliationResolutionLine" line
              JOIN "ClearingReconciliationResolution" resolution
                ON resolution.id = line."resolutionId"
              WHERE line."coverageId" = coverage.id
            )), 0)
            FROM "ClearingReconciliationCoverage" coverage
            WHERE coverage."reconciliationRevisionId" = ${replacementReliefRevisionId}
              AND coverage."withheldEventVersionId" = source.id
          ), 0) END
      ), 0)::bigint AS remaining
      FROM "ClearingEventVersion" source
      JOIN "ClearingEvent" source_event
        ON source_event.id = source."clearingEventId"
      JOIN "ClearingConfirmation" source_confirmation
        ON source_confirmation."eventVersionId" = source.id
      WHERE source."clearingCaseId" = ${clearingCase.id}
        AND source_event.kind = 'withheld'
    `);
    const remaining = rows[0]?.remaining ?? 0n;
    const plannedPair = reconciliationIntent
      ? plannedPairedWithheldFrom(reconciliationIntent)
      : null;
    if (remaining > 0n) {
      if (plannedPair) {
        throw new ConflictException("已有可用暂扣时不得执行冻结的自动配对计划");
      }
      return;
    }
    const pairedAmount = reconciliationIntent
      ? plannedPair?.amountCents ?? 0n
      : input.pairedWithheldAmountCents
        ? positiveCents(input.pairedWithheldAmountCents)
        : 0n;
    if (pairedAmount !== version.amountCents) {
      throw new BadRequestException("无暂扣余额时，待核对事件必须在同一事务配对等额暂扣");
    }
    const pairedEvent = await tx.clearingEvent.create({
      data: {
        ...(plannedPair ? { id: plannedPair.clearingEventId } : {}),
        clearingCaseId: clearingCase.id,
        kind: "withheld",
        workflowStatus: "confirmed",
        revision: 1,
        currentVersionNo: 1,
        createdByUserId: version.createdByUserId
      }
    });
    const pairedVersion = await tx.clearingEventVersion.create({
      data: {
        ...(plannedPair ? { id: plannedPair.eventVersionId } : {}),
        clearingEventId: pairedEvent.id,
        clearingCaseId: clearingCase.id,
        versionNo: 1,
        workflowStatus: "submitted",
        amountCents: pairedAmount,
        evidenceLevel: version.evidenceLevel,
        payloadSnapshot: { pairedPendingEventId: event.id },
        actorSetSnapshot: actorIds(version.actorSetSnapshot),
        fingerprint:
          plannedPair?.eventVersionFingerprint ??
          `${version.fingerprint}:paired-withheld`,
        createdByUserId: version.createdByUserId
      }
    });
    if (version.evidenceLevel === "B") {
      if (!attestation) {
        throw new ConflictException("B级配对暂扣缺少实名核验留档，请停止操作并联系财务主管复核");
      }
      await tx.clearingEvidenceAttestation.create({
        data: {
          eventVersionId: pairedVersion.id,
          attestedByUserId: attestation.attestedByUserId,
          attesterActorSetSnapshot: jsonInput(attestation.attesterActorSetSnapshot),
          attestedAt: attestation.attestedAt
        }
      });
    }
    assertClearingActorsDisjoint(actorIds(version.actorSetSnapshot), identity.actorIds);
    const plan = buildClearingConfirmationPlan({
      kind: "withheld",
      amountCents: pairedAmount,
      authoritativeGrossCapCents: clearingCase.authoritativeGrossCapCents,
      confirmedAgainstCapCents: 0n,
      category: requiredClearingCategory(clearingCase.category),
      allocations: []
    });
    await this.persistConfirmation(tx, clearingCase, pairedEvent, pairedVersion, plan, identity);
  }

  private async allocationInputs(
    tx: Tx,
    clearingCase: ClearingCase,
    kind: ClearingEventKind,
    input: ConfirmClearingEventDto,
    actorUserId: string
  ): Promise<ClearingAllocationInput[]> {
    const confirmedAgainstCapCents = await this.confirmedAgainstCap(tx, clearingCase.id);
    const output: ClearingAllocationInput[] = [];
    const plannedConsumptionBySource = new Map<string, bigint>();
    for (const allocation of input.allocations ?? []) {
      const amountCents = positiveCents(allocation.amountCents);
      if (allocation.sourceKind === "authority_cap") {
        if (allocation.sourceEventVersionId) throw new BadRequestException("权威额度不得引用来源版本");
        output.push({
          sourceEventVersionId: null,
          sourceKind: "authority_cap",
          amountCents,
          sourceRemainingCents: clearingCase.authoritativeGrossCapCents - confirmedAgainstCapCents
        });
        continue;
      }
      let sourceId = allocation.sourceEventVersionId;
      if (clearingCase.sourceDiscriminator && allocation.sourceSelectionRef) {
        if (!this.selectionRefs || !clearingCase.authoritySnapshotRef) throw new ConflictException("清分来源校验服务未启用，暂无法确认，请联系管理员");
        const candidates = await tx.clearingEventVersion.findMany({
          where: {
            clearingCaseId: clearingCase.id,
            confirmation: { isNot: null },
            clearingEvent: { workflowStatus: "confirmed" }
          },
          include: { clearingEvent: true, confirmation: true }
        });
        const selected = candidates.find((candidate) =>
          candidate.confirmation &&
          candidate.clearingEvent.kind === allocation.sourceKind &&
          this.selectionRefs?.matches(
            allocation.sourceSelectionRef ?? "",
            {
              actorUserId,
              authorityVersionId:
                clearingCase.authorityVersionId ?? clearingCase.id,
              authorityFingerprint:
                clearingCase.authoritySnapshotRef ?? clearingCase.id,
              clearingCaseId: clearingCase.id,
              purpose: "allocation",
              selectedKey: candidate.id,
              revision: clearingCase.revision
            }
          )
        );
        sourceId = selected?.id;
      }
      const resolvedSourceId = requiredText(sourceId, "清算分配必须引用服务端业务选项");
      const source = await tx.clearingEventVersion.findUnique({
        where: { id: resolvedSourceId },
        include: { clearingEvent: true, confirmation: true }
      });
      if (
        !source ||
        source.clearingCaseId !== clearingCase.id ||
        !source.confirmation ||
        source.clearingEvent.workflowStatus !== "confirmed" ||
        source.clearingEvent.kind !== allocation.sourceKind
      ) {
        throw new BadRequestException("清算分配来源不存在、未确认或类型不一致");
      }
      if (
        kind === "returned" &&
        (allocation.sourceKind === "final_confirmed" ||
          allocation.sourceKind === "supplemental")
      ) {
        await this.lockReturnSourceEventCompatibility(
          tx,
          resolvedSourceId,
          "legacy"
        );
      }
      const capacity = await this.lockSourceCapacity(
        tx,
        resolvedSourceId,
        allocation.sourceKind
      );
      if (!capacity) {
        throw new ConflictException("清算分配来源资格或容量已漂移，请刷新后重试");
      }
      const plannedConsumption =
        (plannedConsumptionBySource.get(resolvedSourceId) ?? 0n) + amountCents;
      if (plannedConsumption > capacity.usable) {
        throw new ConflictException("清算分配与有效覆盖合计超过来源余额");
      }
      plannedConsumptionBySource.set(resolvedSourceId, plannedConsumption);
      output.push({
        sourceEventVersionId: resolvedSourceId,
        sourceKind: allocation.sourceKind,
        amountCents,
        sourceRemainingCents: capacity.remaining
      });
    }
    if (!["final_confirmed", "supplemental", "returned"].includes(kind) && output.length) {
      throw new BadRequestException("当前事件类型不接受金额分配");
    }
    return output;
  }

  private async frozenAllocationInputs(
    tx: Tx,
    clearingCase: ClearingCase,
    reconciliationIntent: Record<string, unknown>
  ): Promise<ClearingAllocationInput[]> {
    const plans = reconciliationEventAllocations(reconciliationIntent);
    const output: ClearingAllocationInput[] = [];
    const plannedConsumptionBySource = new Map<string, bigint>();
    const plannedCoverageReliefBySource = new Map<string, bigint>();
    for (const plan of plans) {
      const amountCents = positiveCents(plan.amountCents);
      const frozenSource = asRecord(plan.frozenSource);
      const reversesAllocationId = await this.reversedAllocationIdFromFrozenIntent(
        tx,
        clearingCase,
        reconciliationIntent,
        plan
      );
      const reversedAllocation = reversesAllocationId
        ? await this.assertFrozenAllocationReversal(
            tx,
            clearingCase,
            reversesAllocationId,
            plan.allocationSourceKind,
            plan.sourceEventVersionId,
            amountCents
          )
        : null;
      if (plan.allocationSourceKind === "authority_cap") {
        if (
          frozenSource.kind !== "authority_cap" ||
          frozenSource.authorityVersionId !== clearingCase.authorityVersionId ||
          frozenSource.authoritySnapshotRef !== clearingCase.authoritySnapshotRef ||
          frozenSource.sourceDiscriminator !== clearingCase.sourceDiscriminator
        ) {
          throw new ConflictException("该笔清算引用的额度依据已更新，请重新修改并提交");
        }
        const [cap] = await tx.$queryRaw<Array<{ remaining: bigint }>>(Prisma.sql`
          SELECT (${clearingCase.authoritativeGrossCapCents}::bigint - COALESCE(SUM(
            CASE WHEN allocation."reversesAllocationId" IS NULL
              THEN allocation."amountCents" ELSE -allocation."amountCents" END
          ), 0))::bigint AS remaining
          FROM "ClearingAllocation" allocation
          JOIN "ClearingEventVersion" version
            ON version.id = allocation."eventVersionId"
          WHERE version."clearingCaseId" = ${clearingCase.id}
            AND allocation."sourceKind" = 'authority_cap'
        `);
        output.push({
          sourceEventVersionId: null,
          sourceKind: "authority_cap",
          amountCents,
          sourceRemainingCents:
            cap?.remaining ?? clearingCase.authoritativeGrossCapCents,
          reversesAllocationId: reversedAllocation?.id ?? null
        });
        continue;
      }
      const sourceEventVersionId = requiredText(
        plan.sourceEventVersionId,
        "已锁定的清算分配缺少来源事件版本记录"
      );
      const source = await tx.clearingEventVersion.findUnique({
        where: { id: sourceEventVersionId },
        include: { clearingEvent: true, confirmation: true }
      });
      if (
        !source ||
        source.clearingCaseId !== clearingCase.id ||
        !source.confirmation ||
        source.clearingEvent.workflowStatus !== "confirmed" ||
        source.clearingEvent.kind !== plan.allocationSourceKind
      ) {
        throw new ConflictException("该笔清算引用的来源数据已变化，请重新修改并提交");
      }
      const frozenEventVersionId =
        frozenSource.kind === "withheld_coverage"
          ? frozenSource.withheldEventVersionId
          : frozenSource.sourceEventVersionId;
      const frozenFingerprint =
        frozenSource.kind === "withheld_coverage"
          ? frozenSource.withheldEventVersionFingerprint
          : frozenSource.sourceEventVersionFingerprint;
      if (
        (frozenEventVersionId !== undefined &&
          frozenEventVersionId !== sourceEventVersionId) ||
        frozenFingerprint !== source.fingerprint
      ) {
        throw new ConflictException("该笔清算引用的来源校验信息已变化，请重新修改并提交");
      }
      if (frozenSource.kind === "prior_economic_event") {
        const sourceClearingAllocationId = requiredText(
          frozenSource.sourceClearingAllocationId,
          "已锁定的历史经济事件分配记录损坏，请核对数据"
        );
        const capacity = await this.lockPriorEconomicAllocationCapacity(
          tx,
          sourceEventVersionId,
          sourceClearingAllocationId,
          priorEconomicSourceImpactIds(frozenSource)
        );
        if (!reversedAllocation) {
          const sourceKey = `prior_economic_event:${sourceClearingAllocationId}`;
          const plannedConsumption =
            (plannedConsumptionBySource.get(sourceKey) ?? 0n) + amountCents;
          if (plannedConsumption > capacity.remaining) {
            throw new ConflictException("既有经济事件可退回金额已漂移，请重新准备版本");
          }
          plannedConsumptionBySource.set(sourceKey, plannedConsumption);
          output.push({
            sourceEventVersionId,
            sourceKind: plan.allocationSourceKind,
            amountCents,
            sourceRemainingCents: capacity.remaining,
            sourceCapacityKey: sourceKey
          });
          continue;
        }
      }
      const available = await this.lockSourceCapacity(
        tx,
        sourceEventVersionId,
        plan.allocationSourceKind
      );
      if (!available) {
        throw new ConflictException("该笔清算引用的来源资格或可用余额已变化，请重新修改并提交");
      }
      const frozenCoverageRelief =
        plan.allocationSourceKind === "withheld" &&
        allocationConsumesFrozenCoverage(reconciliationIntent, plan)
          ? amountCents
          : 0n;
      if (!reversedAllocation) {
        const sourceKey = `${plan.allocationSourceKind}:${sourceEventVersionId}`;
        const plannedConsumption =
          (plannedConsumptionBySource.get(sourceKey) ?? 0n) + amountCents;
        const plannedCoverageRelief =
          (plannedCoverageReliefBySource.get(sourceKey) ?? 0n) +
          frozenCoverageRelief;
        if (plannedConsumption > available.usable + plannedCoverageRelief) {
          throw new ConflictException("该笔清算引用的来源可用余额已变化，请重新修改并提交");
        }
        plannedConsumptionBySource.set(sourceKey, plannedConsumption);
        plannedCoverageReliefBySource.set(sourceKey, plannedCoverageRelief);
      }
      output.push({
        sourceEventVersionId,
        sourceKind: plan.allocationSourceKind,
        amountCents,
        sourceRemainingCents: available.remaining,
        reversesAllocationId: reversedAllocation?.id ?? null
      });
    }
    return output;
  }

  private async assertCoverageTargetStillCurrent(
    tx: Tx,
    clearingCase: ClearingCase,
    reconciliationIntent: Record<string, unknown>
  ): Promise<void> {
    if (!Array.isArray(reconciliationIntent.coverages)) {
      throw new ConflictException("该笔清算的补充覆盖计划数据异常，请停止操作并联系管理员核查");
    }
    const targetRevisionIds = new Set(
      reconciliationIntent.coverages.map((entry) =>
        requiredText(
          asRecord(entry).reconciliationRevisionId,
          "已锁定的补充覆盖方案缺少目标版本记录"
        )
      )
    );
    if (targetRevisionIds.size !== 1) {
      throw new ConflictException("补充覆盖必须对应唯一的核对记录");
    }
    const targetRevisionId = [...targetRevisionIds][0]!;
    // The case is locked. The reconciliation writer locks and rechecks the revision before appending coverage.
    const [target] = await tx.$queryRaw<Array<{
      itemId: string;
      revisionNo: number;
    }>>(Prisma.sql`
      SELECT revision."itemId", revision."revisionNo"
      FROM "ClearingReconciliationRevision" revision
      WHERE revision.id = ${targetRevisionId}
        AND revision."clearingCaseId" = ${clearingCase.id}
    `);
    if (!target) {
      throw new ConflictException("补充覆盖对应的核对记录已更新，请刷新后重试");
    }
    const [state] = await tx.$queryRaw<Array<{
      reversed: boolean;
      hasLaterEffective: boolean;
    }>>(Prisma.sql`
      SELECT
        EXISTS (
          SELECT 1
          FROM "ClearingReconciliationDefinitionReversal" reversal
          WHERE reversal."targetRevisionId" = ${targetRevisionId}
        ) AS reversed,
        EXISTS (
          SELECT 1
          FROM "ClearingReconciliationRevision" later
          WHERE later."itemId" = ${target.itemId}
            AND later."revisionNo" > ${target.revisionNo}
            AND NOT EXISTS (
              SELECT 1
              FROM "ClearingReconciliationDefinitionReversal" later_reversal
              WHERE later_reversal."targetRevisionId" = later.id
            )
        ) AS "hasLaterEffective"
    `);
    if (state?.reversed || state?.hasLaterEffective) {
      throw new ConflictException("只能给当前有效版本补充覆盖");
    }
  }

  private async lockPriorEconomicAllocationCapacity(
    tx: Tx,
    sourceEventVersionId: string,
    sourceClearingAllocationId: string,
    sourceImpactIds: readonly string[]
  ): Promise<{ remaining: bigint }> {
    await this.lockReturnSourceEventCompatibility(
      tx,
      sourceEventVersionId,
      "v1"
    );
    await tx.$executeRaw(Prisma.sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended('pol275:allocation:' || ${sourceClearingAllocationId}, 0)
      )
    `);
    const [original] = await tx.$queryRaw<Array<{
      eventVersionId: string;
      amountCents: bigint;
      reversesAllocationId: string | null;
      sourceKind: string;
      sourceStatus: string;
    }>>(Prisma.sql`
      SELECT allocation."eventVersionId", allocation."amountCents",
             allocation."reversesAllocationId", source_event.kind AS "sourceKind",
             source_event."workflowStatus" AS "sourceStatus"
      FROM "ClearingAllocation" allocation
      JOIN "ClearingEventVersion" source
        ON source.id = allocation."eventVersionId"
      JOIN "ClearingEvent" source_event
        ON source_event.id = source."clearingEventId"
      JOIN "ClearingConfirmation" source_confirmation
        ON source_confirmation."eventVersionId" = source.id
      WHERE allocation.id = ${sourceClearingAllocationId}
      FOR UPDATE OF allocation, source, source_event
    `);
    const sourceLinks = await tx.clearingImpactLink.findMany({
      where: {
        id: { in: [...sourceImpactIds] },
        eventVersionId: sourceEventVersionId
      },
      select: { id: true, sourceImpactKey: true, operatingFactId: true }
    });
    if (
      !original ||
      original.eventVersionId !== sourceEventVersionId ||
      original.reversesAllocationId !== null ||
      original.sourceStatus !== "confirmed" ||
      (original.sourceKind !== "final_confirmed" &&
        original.sourceKind !== "supplemental") ||
      sourceLinks.length !== 2 ||
      !sourceLinks.every((link) => sourceImpactIds.includes(link.id)) ||
      new Set(sourceLinks.map((link) => link.operatingFactId)).size !== 1 ||
      !sourceLinks.some(
        (link) =>
          link.id === sourceImpactIds[0] &&
          link.sourceImpactKey === "original:confirmed-cost"
      ) ||
      !sourceLinks.some(
        (link) =>
          link.id === sourceImpactIds[1] &&
          link.sourceImpactKey ===
            "original:construction-enterprise-funds-decrease"
      )
    ) {
      throw new ConflictException("关联的历史来源记录已变化，请重新修改并提交");
    }
    const [capacity] = await tx.$queryRaw<Array<{ remaining: bigint }>>(Prisma.sql`
      SELECT (
        original."amountCents"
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
                  returned_version."payloadSnapshot" -> 'reconciliationIntent' -> 'eventAllocations'
                ) frozen_plan
                WHERE frozen_plan ->> 'clearingAllocationId' = returned_allocation.id
                  AND frozen_plan -> 'frozenSource' ->> 'kind' = 'prior_economic_event'
                  AND frozen_plan -> 'frozenSource' ->> 'sourceClearingAllocationId' = original.id
              )
          ), 0)
      )::bigint AS remaining
      FROM "ClearingAllocation" original
      WHERE original.id = ${sourceClearingAllocationId}
    `);
    if (!capacity || capacity.remaining < 0n) {
      throw new ConflictException("历史经济事件的原分配占用记录损坏，请核对数据");
    }
    return capacity;
  }

  private async lockSourceCapacity(
    tx: Tx,
    sourceEventVersionId: string,
    sourceKind: Exclude<ClearingAllocationInput["sourceKind"], "authority_cap">
  ): Promise<{ remaining: bigint; usable: bigint } | null> {
    await tx.$executeRaw(Prisma.sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended('pol275:event-version:' || ${sourceEventVersionId}, 0)
      )
    `);
    const [capacity] = await tx.$queryRaw<Array<{
      remaining: bigint;
      usable: bigint;
    }>>(Prisma.sql`
      SELECT (
        source."amountCents" - COALESCE(SUM(
          CASE WHEN allocation."reversesAllocationId" IS NULL
            THEN allocation."amountCents" ELSE -allocation."amountCents" END
        ), 0)
      )::bigint AS remaining,
      (
        source."amountCents" - COALESCE(SUM(
          CASE WHEN allocation."reversesAllocationId" IS NULL
            THEN allocation."amountCents" ELSE -allocation."amountCents" END
        ), 0)
        - CASE WHEN ${sourceKind} = 'withheld'
            THEN public."pol275_active_coverage_occupancy"(source.id) ELSE 0 END
      )::bigint AS usable
      FROM "ClearingEventVersion" source
      JOIN "ClearingEvent" source_event
        ON source_event.id = source."clearingEventId"
      JOIN "ClearingConfirmation" source_confirmation
        ON source_confirmation."eventVersionId" = source.id
      LEFT JOIN "ClearingAllocation" allocation
        ON allocation."sourceEventVersionId" = source.id
      WHERE source.id = ${sourceEventVersionId}
        AND source_event.kind = ${sourceKind}
        AND source_event."workflowStatus" = 'confirmed'
      GROUP BY source.id, source."amountCents"
    `);
    return capacity ?? null;
  }

  private async lockReturnSourceEventCompatibility(
    tx: Tx,
    sourceEventVersionId: string,
    mode: "legacy" | "v1"
  ): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended('pol275:event-version:' || ${sourceEventVersionId}, 0)
      )
    `);
    const [conflict] = await tx.$queryRaw<Array<{ incompatible: boolean }>>(
      mode === "v1"
        ? Prisma.sql`
            SELECT EXISTS (
              SELECT 1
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
                AND returned_allocation."sourceEventVersionId" = ${sourceEventVersionId}
                AND returned_version."payloadSnapshot"
                  -> 'reconciliationIntent' ->> 'schema'
                  IS DISTINCT FROM 'clearing_reconciliation_intent/V1'
            ) AS incompatible
          `
        : Prisma.sql`
            SELECT EXISTS (
              SELECT 1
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
                AND returned_allocation."sourceEventVersionId" = ${sourceEventVersionId}
                AND returned_version."payloadSnapshot"
                  -> 'reconciliationIntent' ->> 'schema'
                  = 'clearing_reconciliation_intent/V1'
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(
                    returned_version."payloadSnapshot"
                      -> 'reconciliationIntent' -> 'eventAllocations'
                  ) frozen_plan
                  WHERE frozen_plan ->> 'clearingAllocationId'
                    = returned_allocation.id
                    AND frozen_plan -> 'frozenSource' ->> 'kind'
                      = 'prior_economic_event'
                )
            ) AS incompatible
          `
    );
    if (conflict?.incompatible) {
      throw new ConflictException(
        mode === "v1"
          ? "历史经济事件已有无法精确映射分摊记录的旧退回，暂不支持自动冲销"
          : "历史经济事件已按逐笔明细退回，不能与旧退回方式混用"
      );
    }
  }

  private async reversedAllocationIdFromFrozenIntent(
    tx: Tx,
    clearingCase: ClearingCase,
    reconciliationIntent: Record<string, unknown>,
    plan: ReturnType<typeof reconciliationEventAllocations>[number]
  ): Promise<string | null> {
    const reversedResolutionLineId = reversedResolutionLineIdFromIntent(
      reconciliationIntent,
      plan
    );
    if (!reversedResolutionLineId) return null;
    const originalLine = await tx.clearingReconciliationResolutionLine.findUnique({
      where: { id: reversedResolutionLineId },
      select: {
        clearingCaseId: true,
        clearingAllocationId: true
      }
    });
    if (
      !originalLine ||
      originalLine.clearingCaseId !== clearingCase.id ||
      !originalLine.clearingAllocationId
    ) {
      throw new ConflictException("技术反向未精确引用同案原经济解决行");
    }
    return originalLine.clearingAllocationId;
  }

  private async assertFrozenAllocationReversal(
    tx: Tx,
    clearingCase: ClearingCase,
    reversesAllocationId: string,
    sourceKind: ClearingAllocationInput["sourceKind"],
    sourceEventVersionId: string | null,
    amountCents: bigint
  ) {
    await tx.$executeRaw(Prisma.sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended('pol275:allocation:' || ${reversesAllocationId}, 0)
      )
    `);
    const original = await tx.clearingAllocation.findUnique({
      where: { id: reversesAllocationId },
      include: {
        eventVersion: { select: { clearingCaseId: true } }
      }
    });
    if (
      !original ||
      original.eventVersion.clearingCaseId !== clearingCase.id ||
      original.reversesAllocationId !== null ||
      original.sourceKind !== sourceKind ||
      original.sourceEventVersionId !== sourceEventVersionId
    ) {
      throw new ConflictException("冲销记录未精确对应同事项的原分配明细");
    }
    const reversed = await tx.clearingAllocation.aggregate({
      where: { reversesAllocationId: original.id },
      _sum: { amountCents: true }
    });
    const [priorReturns] = await tx.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
      SELECT COALESCE(SUM(
        returned_allocation."amountCents" - COALESCE((
          SELECT SUM(return_reversal."amountCents")
          FROM "ClearingAllocation" return_reversal
          WHERE return_reversal."reversesAllocationId" = returned_allocation.id
        ), 0)
      ), 0)::bigint AS total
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
            returned_version."payloadSnapshot" -> 'reconciliationIntent' -> 'eventAllocations'
          ) frozen_plan
          WHERE frozen_plan ->> 'clearingAllocationId' = returned_allocation.id
            AND frozen_plan -> 'frozenSource' ->> 'kind' = 'prior_economic_event'
            AND frozen_plan -> 'frozenSource' ->> 'sourceClearingAllocationId' = ${original.id}
        )
    `);
    if (
      amountCents >
      original.amountCents -
        (reversed._sum.amountCents ?? 0n) -
        (priorReturns?.total ?? 0n)
    ) {
      throw new ConflictException("冲销金额超过原分配明细的可冲销余额");
    }
    return original;
  }

  private async confirmationAction(eventId: string): Promise<BusinessAction> {
    const event = await this.prisma.clearingEvent.findUnique({
      where: { id: requiredText(eventId, "清算事件不能为空") },
      select: { kind: true }
    });
    if (!event) throw new NotFoundException("清算事件不存在，请刷新后重试");
    return event.kind === "technical_reversal"
      ? "clearing.reconciliation.reverse"
      : "clearing.confirm";
  }

  private async confirmedAgainstCap(tx: Tx, caseId: string): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
      SELECT GREATEST(0, (
        COALESCE((
          SELECT SUM(v."amountCents")
          FROM "ClearingEvent" e
          JOIN "ClearingEventVersion" v ON v."clearingEventId" = e.id
          JOIN "ClearingConfirmation" c ON c."eventVersionId" = v.id
          WHERE e."clearingCaseId" = ${caseId}
            AND e.kind IN ('final_confirmed', 'supplemental')
        ), 0) -
        COALESCE((
          SELECT SUM(
            CASE WHEN a."reversesAllocationId" IS NULL
              THEN a."amountCents" ELSE -a."amountCents" END
          )
          FROM "ClearingAllocation" a
          JOIN "ClearingEventVersion" allocVersion ON allocVersion.id = a."eventVersionId"
          JOIN "ClearingEvent" allocEvent ON allocEvent.id = allocVersion."clearingEventId"
          JOIN "ClearingConfirmation" allocConfirm ON allocConfirm."eventVersionId" = allocVersion.id
          JOIN "ClearingEventVersion" source ON source.id = a."sourceEventVersionId"
          JOIN "ClearingEvent" sourceEvent ON sourceEvent.id = source."clearingEventId"
          WHERE sourceEvent."clearingCaseId" = ${caseId}
            AND sourceEvent.kind IN ('final_confirmed', 'supplemental')
            AND allocEvent.kind IN ('returned', 'technical_reversal')
        ), 0) -
        COALESCE((
          SELECT SUM(a."amountCents")
          FROM "ClearingAllocation" a
          JOIN "ClearingEventVersion" allocVersion ON allocVersion.id = a."eventVersionId"
          JOIN "ClearingEvent" allocEvent ON allocEvent.id = allocVersion."clearingEventId"
          JOIN "ClearingConfirmation" allocConfirm ON allocConfirm."eventVersionId" = allocVersion.id
          WHERE allocEvent."clearingCaseId" = ${caseId}
            AND allocEvent.kind = 'technical_reversal'
            AND a."sourceKind" = 'authority_cap'
            AND a."reversesAllocationId" IS NOT NULL
        ), 0)
      ))::bigint AS total
    `);
    return rows[0]?.total ?? 0n;
  }

  private async confirmedGuaranteeWithheld(tx: Tx, caseId: string): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
      SELECT (
        COALESCE((
          SELECT SUM(v."amountCents")
          FROM "ClearingEvent" e
          JOIN "ClearingEventVersion" v ON v."clearingEventId" = e.id
          JOIN "ClearingConfirmation" c ON c."eventVersionId" = v.id
          WHERE e."clearingCaseId" = ${caseId} AND e.kind = 'withheld'
        ), 0) -
        COALESCE((
          SELECT SUM(
            CASE WHEN a."reversesAllocationId" IS NULL
              THEN a."amountCents" ELSE -a."amountCents" END
          )
          FROM "ClearingAllocation" a
          JOIN "ClearingEventVersion" source ON source.id = a."sourceEventVersionId"
          JOIN "ClearingEvent" sourceEvent ON sourceEvent.id = source."clearingEventId"
          WHERE sourceEvent."clearingCaseId" = ${caseId} AND a."sourceKind" = 'withheld'
        ), 0)
      )::bigint AS total
    `);
    return rows[0]?.total ?? 0n;
  }

  private async confirmedGuaranteeConsumedForTakeover(tx: Tx, caseId: string): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
      SELECT COALESCE(SUM(v."amountCents"), 0)::bigint AS total
      FROM "ClearingEvent" e
      JOIN "ClearingEventVersion" v ON v."clearingEventId" = e.id
      JOIN "ClearingConfirmation" c ON c."eventVersionId" = v.id
      WHERE e."clearingCaseId" = ${caseId} AND e.kind = 'withheld'
    `);
    return rows[0]?.total ?? 0n;
  }

  private async resolveIdentity(
    actorUserId: string,
    rawDelegatorUserId: string | undefined,
    action: BusinessAction,
    resourceType: "clearing_project" | "clearing_case" | "clearing_event",
    resourceId: string
  ): Promise<ActorIdentity> {
    let directRoles: Awaited<ReturnType<CompanyRoleResolverService["resolveActiveRoleScopes"]>>;
    try {
      directRoles = await this.roles.resolveActiveRoleScopes(actorUserId);
    } catch {
      throw new ForbiddenException("当前账号缺少执行该清分动作所需的公司级岗位");
    }
    const delegatorUserId = optionalText(rawDelegatorUserId);
    if (!delegatorUserId) {
      if (!canPerform(action, directRoles)) throw new ForbiddenException("当前公司岗位无权执行该清分动作");
      return { actualUserId: actorUserId, delegatorUserId: null, actorIds: [actorUserId] };
    }
    const active = await activeScopedApprovalDelegatorIds(this.prisma, actorUserId, {
      actionKey: action,
      resourceType,
      resourceId
    });
    if (!active.includes(delegatorUserId)) throw new ForbiddenException("指定委托不存在、已过期或超过一跳");
    let delegatedRoles: Awaited<ReturnType<CompanyRoleResolverService["resolveActiveRoleScopes"]>>;
    try {
      delegatedRoles = await this.roles.resolveActiveRoleScopes(delegatorUserId);
    } catch {
      throw new ForbiddenException("委托人缺少执行该清分动作所需的公司级岗位");
    }
    if (!canPerform(action, delegatedRoles)) throw new ForbiddenException("委托人的公司岗位无权执行该清分动作");
    return { actualUserId: actorUserId, delegatorUserId, actorIds: [actorUserId, delegatorUserId] };
  }

  private async revalidateIdentity(
    identity: ActorIdentity,
    action: BusinessAction,
    resourceType: "clearing_project" | "clearing_case" | "clearing_event",
    resourceId: string
  ) {
    const refreshed = await this.resolveIdentity(
      identity.actualUserId,
      identity.delegatorUserId ?? undefined,
      action,
      resourceType,
      resourceId
    );
    if (refreshed.actorIds.join("|") !== identity.actorIds.join("|")) {
      throw new ConflictException("清分操作前权限或委托已变化，请刷新后重试");
    }
  }

  private async revalidateIdentityInTransaction(
    tx: Tx,
    identity: ActorIdentity,
    action: BusinessAction,
    resourceType: "clearing_project" | "clearing_case" | "clearing_event",
    resourceId: string
  ) {
    const actorIds = [...identity.actorIds].sort();
    await tx.$queryRaw(Prisma.sql`
      /* pol275_confirmation_authorization_lock */
      WITH locked_users AS MATERIALIZED (
        SELECT "id"
        FROM "User"
        WHERE "id" IN (${Prisma.join(actorIds)})
        ORDER BY "id"
        FOR UPDATE
      ), locked_positions AS MATERIALIZED (
        SELECT assignment."id" AS assignment_id, position."id" AS position_id
        FROM "UserPosition" assignment
        JOIN "Position" position ON position."id" = assignment."positionId"
        WHERE assignment."userId" IN (${Prisma.join(actorIds)})
          AND assignment."projectId" IS NULL
        ORDER BY assignment."id", position."id"
        FOR UPDATE OF assignment, position
      ), locked_delegations AS MATERIALIZED (
        SELECT delegation."id"
        FROM "ApprovalDelegation" delegation
        WHERE delegation."toUserId" = ${identity.actualUserId}
          AND delegation."fromUserId" IS NOT DISTINCT FROM ${identity.delegatorUserId}
          AND delegation."actionKey" = ${action}
          AND delegation."resourceType" = ${resourceType}
          AND delegation."resourceId" = ${resourceId}
        ORDER BY delegation."id"
        FOR UPDATE
      )
      SELECT
        (SELECT COUNT(*) FROM locked_users)::bigint AS "lockedUsers",
        (SELECT COUNT(*) FROM locked_positions)::bigint AS "lockedPositions",
        (SELECT COUNT(*) FROM locked_delegations)::bigint AS "lockedDelegations"
    `);

    let actualRoles;
    try {
      actualRoles = await this.roles.resolveActiveRoleScopesInTransaction(
        tx,
        identity.actualUserId
      );
    } catch {
      throw new ClearingConfirmationAuthorizationDriftException();
    }
    if (!identity.delegatorUserId) {
      if (!canPerform(action, actualRoles)) {
        throw new ClearingConfirmationAuthorizationDriftException();
      }
      return;
    }

    const activeDelegators = await activeScopedApprovalDelegatorIds(
      tx,
      identity.actualUserId,
      { actionKey: action, resourceType, resourceId },
      new Date()
    );
    if (!activeDelegators.includes(identity.delegatorUserId)) {
      throw new ClearingConfirmationAuthorizationDriftException();
    }
    let delegatorRoles;
    try {
      delegatorRoles = await this.roles.resolveActiveRoleScopesInTransaction(
        tx,
        identity.delegatorUserId
      );
    } catch {
      throw new ClearingConfirmationAuthorizationDriftException();
    }
    if (!canPerform(action, delegatorRoles)) {
      throw new ClearingConfirmationAuthorizationDriftException();
    }
  }

  private async assertDirectAction(actorUserId: string, action: BusinessAction) {
    let roles: Awaited<ReturnType<CompanyRoleResolverService["resolveActiveRoleScopes"]>>;
    try {
      roles = await this.roles.resolveActiveRoleScopes(actorUserId);
    } catch {
      throw new ForbiddenException("当前账号缺少访问清分工作台所需的公司级岗位");
    }
    if (!canPerform(action, roles)) throw new ForbiddenException("当前公司岗位无权访问清分工作台");
  }

  private async lockCase(tx: Tx, caseId: string) {
    const id = requiredText(caseId, "清算事项不能为空");
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "ClearingCase" WHERE id = ${id} FOR UPDATE
    `);
    if (!locked.length) throw new NotFoundException("清算事项不存在，请刷新后重试");
    const row = await tx.clearingCase.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("清算事项不存在，请刷新后重试");
    await assertProjectAllowsClearing(tx, row.projectId);
    return row;
  }

  private async lockEvent(tx: Tx, eventId: string) {
    const id = requiredText(eventId, "清算事件不能为空");
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "ClearingEvent" WHERE id = ${id} FOR UPDATE
    `);
    if (!locked.length) throw new NotFoundException("清算事件不存在，请刷新后重试");
    const row = await tx.clearingEvent.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("清算事件不存在，请刷新后重试");
    if (typeof tx.clearingCase?.findUnique === "function") {
      const clearingCase = await tx.clearingCase.findUnique({
        where: { id: row.clearingCaseId },
        select: { projectId: true }
      });
      await assertProjectAllowsClearing(tx, clearingCase?.projectId);
    }
    return row;
  }

  private async currentVersion(tx: Tx, event: { id: string; currentVersionNo: number }) {
    const row = await tx.clearingEventVersion.findUnique({
      where: { clearingEventId_versionNo: { clearingEventId: event.id, versionNo: event.currentVersionNo } }
    });
    if (!row) throw new ConflictException("清算事件当前版本缺失，请停止操作并复核数据");
    return row;
  }

  private async replay(tx: Tx, idempotencyKey: string, fingerprint: string) {
    validateIdempotencyKey(idempotencyKey);
    const receipt = await tx.clearingCommandReceipt.findUnique({ where: { idempotencyKey } });
    if (!receipt) return null;
    if (receipt.fingerprint !== fingerprint) throw new ConflictException("该操作编号已用于其他清分请求，请刷新页面后重新提交");
    return receipt.resultSnapshot;
  }

  private receipt(
    tx: Tx,
    input: ClearingCommandDto,
    action: string,
    aggregateId: string,
    fingerprint: string,
    identity: ActorIdentity,
    result: unknown
  ) {
    return tx.clearingCommandReceipt.create({
      data: {
        idempotencyKey: input.idempotencyKey,
        action,
        aggregateId,
        expectedRevision: input.expectedRevision,
        actorUserId: identity.actualUserId,
        delegatorUserId: identity.delegatorUserId,
        fingerprint,
        resultSnapshot: jsonValue(result)
      }
    });
  }

  private serializable<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return withSerializableRetry(this.prisma, work);
  }
}

function validateCaseInput(input: CreateClearingCaseDto) {
  validateCommand(input);
  if (input.expectedRevision !== 0) {
    throw new ConflictException("新建清算事项的版本号须从 0 开始，请刷新页面后重试");
  }
  if (!isClearingCategory(input.category)) throw new BadRequestException("清分分类不正确");
  if (isAuthorityClearingCategory(input.category)) {
    requiredText(input.authoritySelectionRef, "清算必须选择系统提供的权威来源记录");
    if (
      input.projectId !== undefined ||
      input.constructionEnterpriseAssignmentId !== undefined ||
      input.governedSubjectKey !== undefined ||
      input.authoritativeGrossCapCents !== undefined
    ) {
      throw new BadRequestException("不允许直接提交项目、归属关系、清算事项标识或核定金额");
    }
    if (input.guaranteeTrancheAmountCents !== undefined) positiveCents(input.guaranteeTrancheAmountCents);
    return;
  }
  requiredText(input.projectId, "项目不能为空");
  requiredText(input.constructionEnterpriseAssignmentId, "施工企业档案不能为空");
  requiredText(input.governedSubjectKey, "清算事项标识不能为空");
  positiveCents(input.authoritativeGrossCapCents);
}

function isAuthorityClearingCategory(category: CreateClearingCaseDto["category"]): category is "assigned_management_salary" | "deposit" {
  return category === "assigned_management_salary" || category === "deposit";
}

function validateEventInput(input: CreateClearingEventDto) {
  validateCommand(input);
  if (!isClearingEventKind(input.kind)) throw new BadRequestException("清分事件类型不正确");
  if (requiresReconciliationIntent(input.kind) && input.reconciliationIntent === undefined) {
    throw new BadRequestException("当前清算事项缺少必要的核对说明，请返回表单补全后提交");
  }
  if (input.amountCents !== undefined) positiveCents(input.amountCents);
  if (input.evidenceLevel !== undefined && !['A', 'B'].includes(input.evidenceLevel)) throw new BadRequestException("清分正式流程只接受 A/B 级证据");
  if (input.payload !== undefined && (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload))) {
    throw new BadRequestException("清分事件业务快照格式不正确");
  }
  if (
    input.reconciliationIntent !== undefined &&
    (!input.reconciliationIntent ||
      typeof input.reconciliationIntent !== "object" ||
      Array.isArray(input.reconciliationIntent))
  ) {
    throw new BadRequestException("核对意图格式不正确");
  }
  if (input.reconciliationIntent !== undefined && input.payload !== undefined) {
    throw new BadRequestException("当前核对信息由系统自动锁定，请勿附带额外内容");
  }
}

function requiresReconciliationIntent(kind: string): boolean {
  return ["coverage_added", "continued_withheld", "technical_reversal"].includes(kind);
}

function assertRequiredReconciliationIntent(
  kind: string,
  intent: Record<string, unknown> | null
): void {
  if (requiresReconciliationIntent(kind) && !intent) {
    throw new ConflictException("当前清算事项缺少核对依据，请重新修改后提交");
  }
}

function authorityEventInput(
  clearingCase: ClearingCase,
  input: CreateClearingEventDto,
  defaultEvidenceLevel: "A" | "B" = "A"
): {
  amountCents: string;
  payableRef: string | null;
  evidenceLevel: "A" | "B";
  payload: Record<string, unknown>;
} {
  if (!clearingCase.sourceDiscriminator) {
    if (
      input.amountCents === undefined ||
      (input.payload === undefined && input.reconciliationIntent === undefined)
    ) {
      throw new BadRequestException("清分事件必须提供金额和业务快照");
    }
    return {
      amountCents: input.amountCents,
      payableRef: optionalText(input.payableRef),
      evidenceLevel: input.evidenceLevel ?? defaultEvidenceLevel,
      payload: input.payload ?? {}
    };
  }
  if (
    clearingCase.sourceDiscriminator !== "construction_enterprise_assigned_wage" &&
    clearingCase.sourceDiscriminator !== "construction_enterprise_guarantee"
  ) {
    throw new ConflictException("清算事项来源类型不受支持，无法继续办理");
  }
  if (input.payableRef?.trim()) throw new BadRequestException("不允许手动指定应付或付款关联，请由系统自动关联");
  if (input.payload && Object.keys(input.payload).length) throw new BadRequestException("不允许手动提交受保护的业务快照数据");
  const businessReason = requiredText(input.businessReason, "清算事件必须填写业务原因");
  const evidenceRef = optionalText(input.evidenceRef);
  const cap = BigInt(clearingCase.authoritativeGrossCapCents);
  const amount = input.reconciliationIntent
    ? positiveCents(input.amountCents)
    : clearingCase.sourceDiscriminator === "construction_enterprise_assigned_wage"
      ? cap
      : positiveCents(input.amountCents);
  if (amount > cap) throw new ConflictException("清算事件金额超过系统核定的权威上限");
  return {
    amountCents: amount.toString(),
    payableRef: null,
    evidenceLevel: clearingCase.coverageKind === "ROLE_SUMMARY" ? "B" : "A",
    payload: {
      sourceDiscriminator: clearingCase.sourceDiscriminator,
      authoritySnapshotRef: clearingCase.authoritySnapshotRef,
      businessReason,
      ...(evidenceRef ? { evidenceRef } : {})
    }
  };
}

function validateCommand(input: ClearingCommandDto) {
  validateIdempotencyKey(input.idempotencyKey);
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
    throw new BadRequestException("记录版本号格式不正确，请刷新页面后重试");
  }
}

function validateAllocationInputs(value: unknown): void {
  const sourceKinds = new Set([
    "authority_cap",
    "withheld",
    "final_confirmed",
    "supplemental"
  ]);
  if (!Array.isArray(value)) {
    throw new BadRequestException("清算分配必须是数组");
  }
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new BadRequestException("清算分配格式不正确");
    }
    const allocation = entry as Record<string, unknown>;
    if (
      !sourceKinds.has(String(allocation.sourceKind)) ||
      typeof allocation.amountCents !== "string" ||
      (allocation.sourceEventVersionId !== undefined &&
        typeof allocation.sourceEventVersionId !== "string") ||
      (allocation.sourceSelectionRef !== undefined &&
        typeof allocation.sourceSelectionRef !== "string") ||
      (allocation.sourceEventVersionId !== undefined && allocation.sourceSelectionRef !== undefined)
    ) {
      throw new BadRequestException("清算分配格式不正确");
    }
    if (
      allocation.sourceKind !== "authority_cap" &&
      allocation.sourceEventVersionId === undefined &&
      allocation.sourceSelectionRef === undefined
    ) {
      throw new BadRequestException("清算分配必须引用服务端业务选项");
    }
  }
}

function isVersionBoundConfirmation(input: ConfirmClearingEventDto): boolean {
  return [
    "eventVersionId",
    "expectedFingerprint",
    "expectedCaseRevision",
    "confirmed",
    "attestationId"
  ].some((key) => Object.hasOwn(input, key));
}

function validateVersionBoundConfirmation(input: ConfirmClearingEventDto): void {
  const allowedKeys = new Set([
    "idempotencyKey",
    "expectedRevision",
    "delegatorUserId",
    "eventVersionId",
    "expectedFingerprint",
    "expectedCaseRevision",
    "confirmed",
    "attestationId"
  ]);
  if (
    Object.keys(input).some((key) => !allowedKeys.has(key)) ||
    Object.hasOwn(input, "allocations") ||
    Object.hasOwn(input, "pairedWithheldAmountCents")
  ) {
    throw new BadRequestException("确认操作不接受额外修改关联或分配内容，请刷新页面后重试");
  }
  requiredText(input.eventVersionId, "确认操作必须对应当前最新事件版本，请刷新后重试");
  if (
    typeof input.expectedFingerprint !== "string" ||
    !/^[0-9a-f]{64}$/.test(input.expectedFingerprint)
  ) {
    throw new BadRequestException("确认操作缺少有效的数据校验码，请刷新页面后重试");
  }
  if (
    !Number.isSafeInteger(input.expectedCaseRevision) ||
    (input.expectedCaseRevision ?? -1) < 0
  ) {
    throw new BadRequestException("确认操作缺少有效的清算事项版本号，请刷新页面后重试");
  }
  if (input.confirmed !== true) {
    throw new BadRequestException("请勾选并确认核对结果后再提交");
  }
  if (input.attestationId !== undefined) {
    requiredText(input.attestationId, "实名复核声明编号不能为空");
  }
}

function assertExactVersionCommand(
  input: SubmitClearingEventDto | AttestClearingEventDto,
  eventVersionId: string,
  fingerprint: string
): void {
  if (
    input.eventVersionId !== eventVersionId ||
    input.expectedFingerprint !== fingerprint
  ) {
    throw new ConflictException(
      "当前操作必须绑定最新的事件版本与数据校验信息，请刷新页面后重试"
    );
  }
  if (!/^[0-9a-f]{64}$/.test(input.expectedFingerprint)) {
    throw new BadRequestException(
      "数据校验摘要格式无效，请刷新页面后重试"
    );
  }
}

function reconciliationIntentFrom(value: Prisma.JsonValue): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const payload = value as Record<string, unknown>;
  if (!Object.hasOwn(payload, "reconciliationIntent")) return null;
  const intent = asRecord(payload.reconciliationIntent);
  if (intent.schema !== "clearing_reconciliation_intent/V1") {
    throw new ConflictException("清算核对方案数据结构异常，请停止操作并联系管理员复核");
  }
  return intent;
}

function plannedPairedWithheldFrom(intent: Record<string, unknown>): {
  clearingEventId: string;
  eventVersionId: string;
  eventVersionFingerprint: string;
  amountCents: bigint;
} | null {
  if (intent.plannedPairedWithheld === null) return null;
  const plan = asRecord(intent.plannedPairedWithheld);
  const exactKeys = new Set([
    "clearingEventId",
    "eventVersionId",
    "eventVersionFingerprint",
    "amountCents",
    "currencyCode"
  ]);
  if (
    Object.keys(plan).length !== exactKeys.size ||
    Object.keys(plan).some((key) => !exactKeys.has(key)) ||
    typeof plan.clearingEventId !== "string" ||
    typeof plan.eventVersionId !== "string" ||
    typeof plan.eventVersionFingerprint !== "string" ||
    !/^[0-9a-f]{64}$/.test(plan.eventVersionFingerprint) ||
    typeof plan.amountCents !== "string" ||
    !/^[1-9]\d*$/.test(plan.amountCents) ||
    BigInt(plan.amountCents) > POSTGRES_BIGINT_MAX ||
    plan.currencyCode !== "CNY"
  ) {
    throw new ConflictException("冻结的配对暂扣计划数据异常，请停止操作并联系管理员核查");
  }
  return {
    clearingEventId: plan.clearingEventId,
    eventVersionId: plan.eventVersionId,
    eventVersionFingerprint: plan.eventVersionFingerprint,
    amountCents: BigInt(plan.amountCents)
  };
}

function reconciliationEventAllocations(intent: Record<string, unknown>): Array<{
  allocationNo: number;
  clearingAllocationId: string;
  purpose: "reconciliation_line" | "ordinary_remainder";
  resolutionLineId: string | null;
  amountCents: string;
  allocationSourceKind:
    | "withheld"
    | "authority_cap"
    | "final_confirmed"
    | "supplemental";
  sourceEventVersionId: string | null;
  frozenSource: Record<string, unknown>;
}> {
  if (!Array.isArray(intent.eventAllocations)) {
    throw new ConflictException("冻结的分配计划数据异常，请停止操作并联系管理员核查");
  }
  const plans = intent.eventAllocations.map((entry, index) => {
    const plan = asRecord(entry);
    assertExactSnapshotKeys(plan, [
      "allocationNo",
      "clearingAllocationId",
      "purpose",
      "resolutionLineId",
      "allocationSourceKind",
      "sourceEventVersionId",
      "amountCents",
      "frozenSource"
    ], "已锁定的清算分配方案");
    if (
      !Number.isSafeInteger(plan.allocationNo) ||
      Number(plan.allocationNo) !== index + 1 ||
      !["reconciliation_line", "ordinary_remainder"].includes(String(plan.purpose)) ||
      (plan.resolutionLineId !== null && typeof plan.resolutionLineId !== "string") ||
      typeof plan.amountCents !== "string" ||
      typeof plan.clearingAllocationId !== "string" ||
      ![
        "withheld",
        "authority_cap",
        "final_confirmed",
        "supplemental"
      ].includes(String(plan.allocationSourceKind)) ||
      (plan.sourceEventVersionId !== null &&
        typeof plan.sourceEventVersionId !== "string")
    ) {
      throw new ConflictException("冻结的分配计划数据异常，请停止操作并联系管理员核查");
    }
    const frozenSource = asRecord(plan.frozenSource);
    if (plan.allocationSourceKind === "withheld") {
      assertExactSnapshotKeys(frozenSource, [
        "kind",
        "sourceEventVersionId",
        "sourceEventVersionFingerprint"
      ], "已锁定的暂扣分配来源");
      if (frozenSource.kind !== "withheld") {
      throw new ConflictException("冻结的暂扣来源类型异常，请联系管理员核查");
      }
    } else if (plan.allocationSourceKind === "authority_cap") {
      assertExactSnapshotKeys(frozenSource, [
        "kind",
        "authorityVersionId",
        "authoritySnapshotRef",
        "sourceDiscriminator"
      ], "已锁定的权威额度分配来源");
      if (frozenSource.kind !== "authority_cap") {
      throw new ConflictException("冻结的额度来源类型异常，请联系管理员核查");
      }
    } else {
      assertExactSnapshotKeys(frozenSource, [
        "kind",
        "sourceEventVersionId",
        "sourceEventVersionFingerprint",
        "sourceClearingAllocationId",
        "sourceImpactIds"
      ], "已锁定的历史事件分配来源");
      if (frozenSource.kind !== "prior_economic_event") {
      throw new ConflictException("冻结的历史来源类型异常，请联系管理员核查");
      }
      priorEconomicSourceImpactIds(frozenSource);
    }
    return {
      allocationNo: Number(plan.allocationNo),
      purpose: plan.purpose as "reconciliation_line" | "ordinary_remainder",
      resolutionLineId: plan.resolutionLineId as string | null,
      amountCents: plan.amountCents,
      clearingAllocationId: plan.clearingAllocationId,
      allocationSourceKind: plan.allocationSourceKind as
        | "withheld"
        | "authority_cap"
        | "final_confirmed"
        | "supplemental",
      sourceEventVersionId: plan.sourceEventVersionId,
      frozenSource
    };
  });
  if (new Set(plans.map((plan) => plan.clearingAllocationId)).size !== plans.length) {
    throw new ConflictException("冻结的分配明细存在重复项，请联系管理员核查");
  }
  return plans;
}

function priorEconomicSourceImpactIds(
  frozenSource: Record<string, unknown>
): [string, string] {
  if (
    !Array.isArray(frozenSource.sourceImpactIds) ||
    frozenSource.sourceImpactIds.length !== 2 ||
    frozenSource.sourceImpactIds.some(
      (value) => typeof value !== "string" || value.trim().length === 0
    ) ||
    new Set(frozenSource.sourceImpactIds).size !== 2
  ) {
    throw new ConflictException(
      "已锁定的历史经济影响记录异常，请停止操作并复核数据"
    );
  }
  return frozenSource.sourceImpactIds as [string, string];
}

function assertExactSnapshotKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  label: string
): void {
  const expected = new Set(keys);
  if (
    Object.keys(value).length !== expected.size ||
    Object.keys(value).some((key) => !expected.has(key))
  ) {
    throw new ConflictException(`${label}字段集合不正确，请停止操作并复核数据`);
  }
}

function reversedResolutionLineIdFromIntent(
  intent: Record<string, unknown>,
  plan: ReturnType<typeof reconciliationEventAllocations>[number]
): string | null {
  if (intent.operation !== "reverse_resolution") return null;
  if (plan.purpose !== "reconciliation_line" || !plan.resolutionLineId) {
    throw new ConflictException("冲销分配明细未关联原核销条目");
  }
  if (!Array.isArray(intent.resolutions)) {
    throw new ConflictException("已锁定的冲销核销方案数据异常，请核对数据");
  }
  for (const rawResolution of intent.resolutions) {
    const resolution = asRecord(rawResolution);
    if (!Array.isArray(resolution.lines)) continue;
    for (const rawLine of resolution.lines) {
      const line = asRecord(rawLine);
      if (line.resolutionLineId !== plan.resolutionLineId) continue;
      if (
        resolution.entryKind !== "technical_reversal" ||
        line.plannedClearingAllocationId !== plan.clearingAllocationId ||
        line.amountCents !== plan.amountCents
      ) {
        throw new ConflictException("冲销分配明细与已锁定的原核销记录不一致");
      }
      return requiredText(
        line.reversesResolutionLineId,
        "冲销核销记录缺少对应的原明细条目"
      );
    }
  }
  throw new ConflictException("冲销分配明细找不到对应的原核销记录");
}

function allocationConsumesFrozenCoverage(
  intent: Record<string, unknown>,
  plan: ReturnType<typeof reconciliationEventAllocations>[number]
): boolean {
  if (plan.purpose !== "reconciliation_line" || !plan.resolutionLineId) {
    return false;
  }
  if (!Array.isArray(intent.resolutions)) {
    throw new ConflictException("冻结的清算处理方案数据异常，请停止操作并联系管理员核查");
  }
  for (const rawResolution of intent.resolutions) {
    const resolution = asRecord(rawResolution);
    if (!Array.isArray(resolution.lines)) {
      throw new ConflictException("冻结的清算处理明细数据异常，请联系管理员核查");
    }
    for (const rawLine of resolution.lines) {
      const line = asRecord(rawLine);
      if (line.resolutionLineId === plan.resolutionLineId) {
        return (
          resolution.entryKind === "resolution" &&
          line.sourceKind === "withheld_coverage" &&
          line.plannedClearingAllocationId === plan.clearingAllocationId &&
          line.amountCents === plan.amountCents
        );
      }
    }
  }
  throw new ConflictException("冻结的分配记录未找到对应的清算处理明细，请联系管理员核查");
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ConflictException("清算关系冻结快照损坏，请停止操作并复核数据");
  }
  return value as Record<string, unknown>;
}

function validateIdempotencyKey(value: string) {
  if (!UUID_V4.test(value)) throw new BadRequestException("提交防重编号格式无效，请刷新页面后重试");
}

function assertRevision(actual: number, expected: number) {
  if (actual !== expected) throw new ConflictException("清分事项版本已变化，请刷新后重试");
}

function positiveCents(value: unknown): bigint {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new BadRequestException("请填写大于 0 的有效金额（元）");
  }
  const cents = BigInt(value);
  if (cents > POSTGRES_BIGINT_MAX) {
    throw new BadRequestException("金额超出系统可保存上限，请核对后重新填写");
  }
  return cents;
}

function positiveInternalBigIntCents(value: unknown): bigint {
  if (typeof value !== "bigint" || value <= 0n) {
    throw new ConflictException("历史清分金额须为大于 0 的有效金额");
  }
  if (value > POSTGRES_BIGINT_MAX) {
    throw new ConflictException("历史清分金额超出系统上限，请联系管理员核查");
  }
  return value;
}

function requiredText(value: unknown, message: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new BadRequestException(message);
  return normalized;
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new BadRequestException("可选文本字段格式不正确");
  }
  const normalized = value.trim();
  return normalized || null;
}

function requiredClearingCategory(value: string): ClearingCategory {
  if (!isClearingCategory(value)) throw new ConflictException("清分事项分类损坏，请停止操作并复核数据");
  return value;
}

function requiredEvidenceLevel(value: string): EvidenceLevel {
  if (value !== "A" && value !== "B") {
    throw new ConflictException("清分证据等级损坏，请停止操作并复核数据");
  }
  return value;
}

function actorIds(value: Prisma.JsonValue): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry)) {
    throw new ConflictException("冻结经办人集合损坏，请停止操作并复核数据");
  }
  return [...new Set(value as string[])];
}

function mergeActorIds(...groups: readonly string[][]): string[] {
  return [...new Set(groups.flat().filter(Boolean))].sort();
}

function reverseImpactIds(
  plan: ClearingConfirmationPlan,
  sourceLinks: ReadonlyArray<{ id: string; sourceImpactKey: string }>
): Readonly<Record<string, string>> {
  const sourceKeyByReturnKey: Readonly<Record<string, string>> = {
    "construction-enterprise-funds-release": "original:construction-enterprise-funds-freeze",
    "confirmed-cost-return": "original:confirmed-cost",
    "construction-enterprise-funds-return": "original:construction-enterprise-funds-decrease"
  };
  return Object.fromEntries(plan.impacts.map((impact) => {
    const sourceKey = sourceKeyByReturnKey[impact.sourceImpactKey];
    const sourceLink = sourceLinks.find((link) => link.sourceImpactKey === sourceKey);
    if (!sourceLink) {
      throw new ConflictException("退回来源缺少对应原影响，请停止操作并复核数据");
    }
    return [impact.sourceImpactKey, sourceLink.id];
  }));
}

function commandFingerprint(
  action: string,
  aggregateId: string,
  input: ClearingCommandDto,
  identity: ActorIdentity
) {
  return fingerprintClearingCommand({
    action,
    aggregateId,
    expectedRevision: input.expectedRevision,
    actorUserId: identity.actualUserId,
    delegatorUserId: identity.delegatorUserId,
    payload: input
  });
}

function auditMetadata(identity: ActorIdentity, expectedRevision: number, plan?: ClearingConfirmationPlan) {
  return {
    expectedRevision,
    actualUserId: identity.actualUserId,
    delegatorUserId: identity.delegatorUserId,
    actorCount: identity.actorIds.length,
    ...(plan ? {
      allocationCount: plan.allocations.length,
      impactKinds: plan.impacts.map((impact) => impact.impactKind)
    } : {})
  } as Prisma.InputJsonObject;
}

function opaqueAuditFingerprint(value: string): string {
  return createHash("sha256")
    .update(`pol275/audit-identifier/V1\n${value}`, "utf8")
    .digest("hex");
}

function jsonObject(value: Record<string, unknown>): Prisma.InputJsonObject {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
}

function jsonInput(value: Prisma.JsonValue): Prisma.InputJsonValue {
  if (value === null) throw new ConflictException("冻结清分快照不能为空");
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function jsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value, (_, entry) => typeof entry === "bigint" ? entry.toString() : entry)) as Prisma.InputJsonValue;
}

function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_, entry) => typeof entry === "bigint" ? entry.toString() : entry)) as T;
}
