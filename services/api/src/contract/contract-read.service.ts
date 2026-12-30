import { canEditSimpleWorkbench, isSimpleWorkbenchEditable, readSimpleWorkbenchData } from "../contract-html-document/contract-simple-workbench-read";
import { SIMPLE_FORM_KEY } from "../contract-html-document/contract-simple-workbench.types";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import { resolveRoleHolderNamesBatch } from "../approval/pending-handler-display";
import { isConfirmedTextAgreementContract } from "../payment/payment-text-agreement";
import { isLegacyContractParallelRound, isPendingLegacyContractCutover } from "./contract-approval-cutover";
import {
  contractApprovalFormHasReaderRole,
  contractParallelApprovalEpoch,
  contractParallelDutyIdentity,
  contractPendingApprovalSnapshot,
  hasActiveContractVersionDelegation,
  hasEffectiveContractPaymentReadAccess,
  hasScopedContractApprovalFileRole,
  pendingContractApprovalFormHasReaderRole
} from "./contract-parallel-duty-access";
import { directPendingNumbers, directPendingNumberLabel } from "./contract-direct-pending-numbers";
import { hasDirectSigningInput } from "./contract-direct-pending-source";
import { readContractV2LifecycleContext } from "./contract-v2-lifecycle-context";
import { readQualifiedGeneratedUpwardReference } from "./contract-generated-upward-operating";
import { isBridgedChangeSupplementCarrier } from "./contract-supplement-convergence";
import { contractProxyPaidForContract } from "../contract-ledger/contract-proxy-capacity";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import {
  isUpwardContractVersion,
  loadTakeoverRootDraftDataByContractIds
} from "./contract-subject-guard";
import {
  calculateSettlementPaymentCapacityBigInt,
  type SettlementCapacityPaymentRequest
} from "../payment/settlement-payment-capacity";
import { summarizeContractInvoiceReceiptsByContractIds } from "../contract-invoice-receipt/contract-invoice-receipt.summary";
import { ContractEffectiveTaxService } from "./contract-effective-tax.service";
import {
  ContractTypeCorrectionService,
  evaluateEffectiveTypeCorrectionContext
} from "./contract-type-correction.service";
import {
  buildDirectPaymentUnconfirmedCostReminder,
  computePostTakeoverNetPaidCents,
  isDirectPaymentCostReminderCandidate,
  sumConfirmedWorkCompletionCents
} from "./direct-payment-unconfirmed-cost";
import { paymentExecutionVoucherFileId } from "../payment/payment-execution-voucher";
import {
  loadConvertedTemporaryAdvancesForContractDetail,
  type ConvertedTemporaryAdvanceContractRecord
} from "../temporary-contract-advance/temporary-contract-advance-capacity";
import {
  sensitiveBusinessReadAllowedBatch,
  hasSensitiveLedgerReadRole
} from "../auth/sensitive-business-read";
import { Prisma } from "@prisma/client";
import { assertContractDraftNumericProtocol } from "../contract-workbench/contract-draft-numeric-protocol";
import {
  businessAmountFromLegacyCents,
  canonicalContractTypeLabel,
  downstreamContractRelationship,
  isContractSettlementMode,
  isDirectPaymentContract,
  sumBusinessAmounts,
  CONTRACT_RELATIONSHIP_LABELS,
  type ContractSigningIdentity
} from "@jiangkong/shared-domain";
import { readRichBodyDocument, recordValue } from "../contract-html-document/contract-html-document.types";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { canReadContractDraftAsDirector } from "../common/draft-visibility";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  CONTRACT_INVOICE_TYPES,
  CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS,
  CONTRACT_VERSION_STATUSES,
  DRAFT_LEDGER_VIEWS,
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  canCreatePaymentFromSettlementStatus,
  canUseCurrentContractApprovalForm,
  canPerform,
  contractInvoiceTypeLabel,
  resolveEffectiveRoleKeys,
  type ContractVisibilityLevel,
  type ContractWorkbenchLedgerPage,
  type ContractWorkbenchView,
  type SettlementStatus,
  ContractBusinessOptionReadModel,
  ContractDetailReadModel,
  ContractSettlementPaymentReadModel,
  type ContractSigningMaterialChangeStatus,
  CoreFlowTone,
  type DetailActionReadModel,
  type DraftLedgerView,
  type LifecycleLedgerPage,
  type RoleKey
} from "@jiangkong/shared-domain";
import { canWithdrawApprovalInstanceBeforeFirstApproval } from "../approval/approval-withdrawal-guard";
import {
  resolveApprovalReviewOnFrozenNode,
  type ApprovalReviewAccess
} from "../approval/approval-node-access";
import { activeApprovalDelegatorIds } from "../approval/active-approval-delegations";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { requiresApprovalSelfReviewConfirmation } from "../approval/approval-self-review";
import type { ApprovalActorRoleScopes } from "../approval/approval-review-identity";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  detailAction,
  disabledActionReasons,
  primaryActionKey
} from "../core-flow/detail-actions";
import { approvalTimelineForBusiness } from "../core-flow/approval-timeline-read";
import {
  buildLedgerWorkbook,
  LEDGER_DATE_FORMAT,
  LEDGER_MONEY_FORMAT,
  ledgerNumericCellValue,
  shanghaiDateStamp,
  type LedgerExcelColumn
} from "../core-flow/ledger-excel";
import { watermarkExportedExcelBuffer } from "../common/export-watermark";
import {
  hasLedgerExportFilters,
  matchesLedgerExportQuery,
  normalizeLedgerExportQuery,
  resolveLedgerExportColumns,
  sortLedgerRows,
  type NormalizedLedgerExportQuery
} from "../core-flow/ledger-export-query";
import { PrismaService } from "../database/prisma.service";
import { MeService } from "../me/me.service";
import {
  dbMoneyToBigInt,
  formatMoneyCentsAsPlainYuan,
  formatMoneyCentsAsYuan,
  moneyCentsToApi
} from "../money/decimal-money";
import {
  CONTRACT_TAKEOVER_BALANCE_SELECT,
  historicalAdvancePaymentBasis,
  legacySettlementStoredPayableCents,
  loadLegacySettlementAdvanceDeductions,
  type ContractTakeoverBalanceRow,
  toHistoricalContractPaymentBalance
} from "../payment/contract-takeover-balance";
import { readUncappedContractAdvanceLimitCents } from "../payment/contract-advance-capacity";
import type { HistoricalContractPaymentBalance } from "../payment/settlement-payment-capacity";
import { contractChangeVersionsReadModel } from "./contract-change-read-model";
import {
  classifyContractDraftLifecycle,
  parseContractDraftLifecycleStatus,
  projectContractDraftLifecycleViews,
  type ContractDraftLifecycleClassification,
  type ContractDraftLifecycleFacts
} from "./contract-draft-lifecycle";
import { resolveContractOriginators } from "./contract-originators";
import { formatContractOwnerRiskMessage, loadContractOwnerRisk } from "./contract-owner-risk";
import { resolveGovernedFinalArchiveAccess } from "./contract-final-archive-access";
import { settlementContractTypeBlockReason } from "../settlement/contract-settlement-capacity";

function emptyApprovalReviewAccess(): ApprovalReviewAccess {
  return { canAct: false, canReview: false, requiresSelfReviewConfirmation: false };
}

interface CurrentContractApprovalReview {
  access: ApprovalReviewAccess;
  approval: {
    id: string;
    currentNodeIndex: number;
    updatedAt: Date;
    expectedParallelApprovalEpoch?: string;
  } | null;
}

interface CurrentContractApprovalWithdrawal {
  id: string;
  currentNodeIndex: number;
  updatedAt: Date;
}

function emptyCurrentContractApprovalReview(): CurrentContractApprovalReview {
  return { access: emptyApprovalReviewAccess(), approval: null };
}

const HISTORICAL_TAKEOVER_READ_ROLES = new Set<RoleKey>(
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS
);

const CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES = new Set<RoleKey>([
  "contract_staff",
  "contract_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "comprehensive_director",
  "comprehensive_staff",
  "project_manager"
]);

const MATERIAL_CHANGE_TASK_STATUS_BY_VERSION_STATUS: Record<
  ContractSigningMaterialChangeStatus,
  string
> = {
  approved_pending_seal: "pending_approval",
  in_seal: "in_seal",
  seal_approved_pending_archive: "completed",
  pending_archive_confirm: "completed"
};

type SimpleWorkbenchDetail = {
  simpleForm?: Awaited<ReturnType<typeof readSimpleWorkbenchData>>["form"];
  notionBill?: Awaited<ReturnType<typeof readSimpleWorkbenchData>>["notionBill"];
  qualificationFiles?: Awaited<ReturnType<typeof readSimpleWorkbenchData>>["qualificationFiles"];
  counterpartyScans?: Awaited<ReturnType<typeof readSimpleWorkbenchData>>["counterpartyScans"];
  richBody?: NonNullable<ReturnType<typeof readRichBodyDocument>> & { pdfDownloadUrl: string | null };
  canEditInSimpleWorkbench?: boolean;
  canReadVersionFiles?: boolean;
  formalFiles?: Array<
    NonNullable<ContractDetailReadModel["formalFiles"]>[number] & {
      canDownload?: boolean;
      disabledReason?: string | null;
    }
  >;
};

@Injectable()
export class ContractReadService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly projectVisibility?: ProjectVisibilityService,
    @Optional()
    private readonly audit?: AuditService,
    @Optional()
    private readonly me?: MeService,
    @Optional()
    private readonly effectiveFacts?: ContractEffectiveTaxService,
    @Optional()
    private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService,
    @Optional()
    private readonly typeCorrection?: ContractTypeCorrectionService
  ) {}

  /** The existing sensitive contract read decision, evaluated on the file transaction.
   * This is not summary visibility and never looks at the template's current status.
   */
  async assertCanReadVersionFile(tx: Prisma.TransactionClient, versionId: string, actorUserId: string): Promise<void> {
    const denied = () => new NotFoundException("未找到有权读取的合同文档");
    const user = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (!user?.isActive || !this.projectVisibility) throw denied();
    const version = await tx.contractVersion.findUnique({ where: { id: versionId } });
    const contract = version ? await tx.contract.findUnique({ where: { id: version.contractId } }) : null;
    if (!version || !contract) throw denied();
    const visible = await this.projectVisibility.visibleRequestedProjectIdsInTransaction(tx, actorUserId, [contract.projectId]);
    const projectVisible = visible.includes(contract.projectId);
    const actor = await this.actorRoles(actorUserId, contract.projectId, tx);
    const roles = actor.roleKeys;
    const isSuperAdmin =
      Boolean(actor.roleScopes?.globalRoleKeys.includes("super_admin")) ||
      Boolean(actor.roleScopes?.projectRoleKeys.includes("super_admin"));
    const lifecycle = (await this.contractDraftLifecycleByVersion([version], tx)).get(version.id);
    if (!lifecycle || lifecycle.contractLifecycleStage === "deleting" || !this.canReadContractVersionDraft(version, contract.ownerUserId, actorUserId, roles)) throw denied();
    const retainedHistory = lifecycle.contractLifecycleStage === "ended_retained";
    if (retainedHistory && (!projectVisible || this.getContractVisibilityLevel(roles) !== "full")) throw denied();
    const isDraftStage =
      version.status === "draft" ||
      lifecycle.contractLifecycleStage === "unsubmitted_draft" ||
      lifecycle.contractLifecycleStage === "returned_editable";
    if (isDraftStage) {
      if (!projectVisible) throw denied();
      if (contract.ownerUserId !== actorUserId && !canReadContractDraftAsDirector(roles)) throw denied();
    }
    const review = retainedHistory ? emptyCurrentContractApprovalReview() : await this.canReviewCurrentApproval("contract_version", version.id, contract.projectId, roles, actorUserId, actor.roleScopes, tx, version);
    if (review.access.canAct) return;

    if (!retainedHistory && !isDraftStage && !contract.voidedAt && !isSuperAdmin) {
      if (contract.ownerUserId === actorUserId) return;
      const approvalClient = (tx as unknown as {
        approvalInstance?: {
          findFirst?: (args: Record<string, unknown>) => Promise<{
            id: string;
            businessId?: string;
            status: string;
            applicantUserId: string;
            currentNodeIndex?: number | null;
            frozenNodes?: unknown;
          } | null>;
        };
      }).approvalInstance;
      const instance = typeof approvalClient?.findFirst === "function"
        ? await approvalClient.findFirst({
            where: { businessType: "contract_version", businessId: version.id },
            orderBy: version.status === "in_approval"
              ? [{ createdAt: "desc" }, { id: "desc" }]
              : [{ updatedAt: "desc" }, { id: "desc" }]
          })
        : null;
      if (instance) {
        if (instance.applicantUserId === actorUserId) return;
        if (await hasActiveContractVersionDelegation(tx, instance, contract.projectId, actorUserId)) return;
        const actionLogClient = (tx as unknown as {
          approvalActionLog?: { findFirst?: (args: Record<string, unknown>) => Promise<{ id: string } | null> };
        }).approvalActionLog;
        if (typeof actionLogClient?.findFirst === "function") {
          const participated = await actionLogClient.findFirst({
            where: {
              approvalInstanceId: instance.id,
              OR: [{ actorUserId }, { representedUserId: actorUserId }],
              action: { in: ["approve", "reject", "reject_previous", "return_to_previous", "return_to_applicant", "transfer", "delegate"] }
            },
            select: { id: true }
          });
          if (participated) return;
        }
      }
      if (
        version.status === "effective" &&
        (await hasEffectiveContractPaymentReadAccess(tx, contract.id, actorUserId, roles))
      ) {
        return;
      }
    }

    if (!projectVisible) throw denied();
    const versions = await tx.contractVersion.findMany({ where: { contractId: contract.id, status: { not: "deleting" } }, orderBy: { versionNo: "desc" } });
    const participants = await this.contractParticipantIds([contract], versions, new Map([[contract.projectId, roles]]), actorUserId, tx);
    if (this.resolveLedgerVisibility(roles, contract, actorUserId, participants) !== "full") throw denied();
  }

  private async confirmedHistoricalBalanceForContract(contractId: string) {
    const takeoverClient = (this.prisma as unknown as {
      contractTakeover?: {
        findFirst(args: {
          where: {
            contractId: string;
            takeoverStatus: string;
            historicalBalanceConfirmedAt: { not: null };
          };
          select: typeof CONTRACT_TAKEOVER_BALANCE_SELECT;
        }): Promise<ContractTakeoverBalanceRow | null>;
      };
    }).contractTakeover;

    if (!takeoverClient) {
      return undefined;
    }

    const takeover = await takeoverClient.findFirst({
      where: {
        contractId,
        takeoverStatus: "confirmed",
        historicalBalanceConfirmedAt: { not: null }
      },
      select: CONTRACT_TAKEOVER_BALANCE_SELECT
    });

    return toHistoricalContractPaymentBalance(takeover);
  }

  private async contractArchiveFilesForVersion(
    contractVersionId: string,
    roleKeys?: readonly RoleKey[],
    actorUserId?: string
  ): Promise<ContractDetailReadModel["archiveFiles"]> {
    const client = this.prisma;
    if (!client.contractArchiveFile || !client.fileObject) return [];
    const parents = await client.contractArchiveFile.findMany({ where: { contractVersionId }, orderBy: { createdAt: "desc" } });
    const parentIds = parents.filter(parent => parent.archiveProtocolVersion === 2).map(parent => parent.id);
    if (parentIds.length && !client.contractArchiveEvidenceFile) throw new BadRequestException("新版归档原件读取尚未就绪，请稍后核对");
    const evidence = parentIds.length ? await client.contractArchiveEvidenceFile.findMany({ where: { archiveFileId: { in: parentIds } }, orderBy: [{ archiveFileId: "asc" }, { displayOrder: "asc" }] }) : [];
    type Reference = { parent: typeof parents[number]; fileId: string; evidence?: typeof evidence[number] };
    const refs: Reference[] = [];
    for (const parent of parents) {
      if (parent.archiveProtocolVersion === 2) {
        const children = evidence.filter(child => child.archiveFileId === parent.id).sort((a, b) => a.displayOrder - b.displayOrder);
        if (parent.fileId !== null || !children.length || children.some((child, index) => child.contractVersionId !== contractVersionId || child.displayOrder !== index)) throw new BadRequestException("归档原件清单不完整，请核对原归档记录");
        for (const child of children) refs.push({ parent, evidence: child, fileId: child.fileId });
      } else {
        if (!parent.fileId) throw new BadRequestException("原归档记录缺少文件，请先核对资料");
        refs.push({ parent, fileId: parent.fileId });
      }
    }
    const confirmedV2Reviews = parentIds.length && typeof (client as unknown as { contractV2ArchiveReview?: { findMany?: Prisma.TransactionClient["contractV2ArchiveReview"]["findMany"] } }).contractV2ArchiveReview?.findMany === "function"
      ? await (client as unknown as Prisma.TransactionClient).contractV2ArchiveReview.findMany({
          where: { contractVersionId, status: "confirmed" },
          select: { archiveFileId: true, reviewedByUserId: true }
        })
      : [];
    const confirmedReviewerByArchiveId = new Map(
      confirmedV2Reviews
        .filter((review): review is { archiveFileId: string; reviewedByUserId: string } => Boolean(review.archiveFileId && review.reviewedByUserId))
        .map(review => [review.archiveFileId, review.reviewedByUserId])
    );
    const ids = [...new Set(refs.map(ref => ref.fileId))];
    const userIds = [
      ...new Set([
        ...parents.flatMap(parent => [parent.uploadedByUserId, ...(parent.confirmedByUserId ? [parent.confirmedByUserId] : [])]),
        ...confirmedReviewerByArchiveId.values()
      ])
    ];
    const [files, users] = await Promise.all([client.fileObject.findMany({ where: { id: { in: ids } } }), client.user && userIds.length ? client.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : Promise.resolve([])]);
    const fileById = new Map(files.map(file => [file.id, file]));
    const names = new Map(users.map(user => [user.id, user.name]));
    const roleAllowed =
      !actorUserId ||
      !this.ledgerRoleResolutionAvailable() ||
      (roleKeys ?? []).some((role) => CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES.has(role));
    return refs.flatMap(({ parent, fileId, evidence: child }) => {
      const file = fileById.get(fileId);
      if (!file) {
        if (child) throw new BadRequestException("归档原件资料缺失，请核对原归档记录");
        return []; // Preserve the old single-file historical read behavior.
      }
      if (child && (child.mimeType !== file.mimeType || child.sizeBytes !== file.sizeBytes || child.contentSha256 !== file.contentSha256)) throw new BadRequestException("归档原件身份与冻结记录不一致，请核对原文件");
      const isConfirmed = parent.status === "confirmed" || Boolean(parent.confirmedAt);
      const canDownload = isConfirmed && roleAllowed;
      const effectiveConfirmerId = confirmedReviewerByArchiveId.get(parent.id) ?? parent.confirmedByUserId;
      return [{ archiveRecordId: parent.id, ...(child ? { archiveProtocolVersion: 2 as const, evidenceId: child.id, displayOrder: child.displayOrder } : {}),
        fileId: file.id, fileName: file.originalName, mimeType: file.mimeType, sizeBytes: file.sizeBytes, status: parent.status,
        statusLabel: child ? "已归档" : this.contractArchiveFileStatusLabel(parent), uploadedByName: names.get(parent.uploadedByUserId) ?? "上传人待补充", createdAt: parent.createdAt.toISOString(),
        confirmedByName: effectiveConfirmerId ? (names.get(effectiveConfirmerId) ?? "确认人待补充") : null, confirmedAt: parent.confirmedAt?.toISOString() ?? null,
        canDownload, disabledReason: !isConfirmed ? "归档确认后开放下载" : !roleAllowed ? "当前角色无归档原件下载权限" : null }];
    });
  }

  private async governedSigningFacts(contractVersionId: string) {
    const [sealTask, formalFiles] = await Promise.all([
      this.prisma.contractSealTask.findFirst({
        where: { contractVersionId, status: { not: "cancelled" } },
        orderBy: { createdAt: "desc" }
      }),
      this.prisma.contractFormalFile.findMany({
        where: {
          contractVersionId,
          purpose: { in: ["approval_original", "mutually_signed_final"] }
        },
        orderBy: { createdAt: "desc" }
      })
    ]);
    const fileObjects = formalFiles.length ? await this.prisma.fileObject.findMany({
      where: { id: { in: formalFiles.map((item) => item.fileId) } },
      select: { id: true, originalName: true }
    }) : [];
    const names = new Map(fileObjects.map((item) => [item.id, item.originalName]));
    return {
      sealTask: sealTask ? {
        id: sealTask.id,
        status: sealTask.status,
        handlerUserId: sealTask.handlerUserId,
        approvedByUserId: sealTask.approvedByUserId,
        approvedAt: sealTask.approvedAt?.toISOString() ?? null,
        completedByUserId: sealTask.completedByUserId,
        completedAt: sealTask.completedAt?.toISOString() ?? null
      } : null,
      formalFiles: formalFiles.map((item) => {
        const content = this.formalFileDocumentContent(item.declarationSnapshot);
        return {
          formalFileId: item.id,
          purpose: item.purpose as "approval_original" | "mutually_signed_final",
          fileId: item.fileId,
          fileName: names.get(item.fileId) ?? "合同正式文件.pdf",
          pageCount: item.pageCount,
          sourceRevision: item.sourceRevision,
          documentContentRevision: content?.revision ?? null,
          documentContentFingerprint: content?.fingerprint ?? null,
          status: item.status,
          uploadedByUserId: item.uploadedByUserId,
          confirmedByUserId: item.confirmedByUserId,
          confirmedAt: item.confirmedAt?.toISOString() ?? null
        };
      })
    };
  }

  private formalFileDocumentContent(value: unknown): {
    revision: number;
    fingerprint: string;
  } | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const snapshot = value as Record<string, unknown>;
    const direct = this.documentContentCoordinates(snapshot);
    if (direct) return direct;
    const confirmed = snapshot["_counterparty_confirmed"];
    return confirmed && typeof confirmed === "object" && !Array.isArray(confirmed)
      ? this.documentContentCoordinates(confirmed as Record<string, unknown>)
      : null;
  }

  private documentContentCoordinates(value: Record<string, unknown>): {
    revision: number;
    fingerprint: string;
  } | null {
    const revision = value["documentContentRevision"];
    const fingerprint = value["documentContentFingerprint"];
    return Number.isInteger(revision) && (revision as number) > 0 &&
      typeof fingerprint === "string" && /^[a-f0-9]{64}$/u.test(fingerprint)
      ? { revision: revision as number, fingerprint }
      : null;
  }

  async listRecent(
    rawLimit?: string | number,
    visibleProjectIds?: string[],
    internalOptions?: { unbounded?: boolean; actorUserId?: string; numericProtocol?: string }
  ) {
    const take = internalOptions?.unbounded ? undefined : this.limit(rawLimit);
    const contracts = await this.prisma.contract.findMany({
      ...(visibleProjectIds ? { where: { projectId: { in: visibleProjectIds } } } : {}),
      ...(take === undefined ? {} : { take }),
      orderBy: { createdAt: "desc" }
    });
    const contractIds = contracts.map((contract) => contract.id);
    const projectIds = [...new Set(contracts.map((contract) => contract.projectId))];
    const [versions, terms, projects, roleKeysByProject] = await Promise.all([
      contractIds.length
        ? this.prisma.contractVersion.findMany({
            where: {
              contractId: { in: contractIds },
              status: { not: "deleting" }
            },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }],
            select: {
              id: true,
              contractId: true,
              versionNo: true,
              changeType: true,
              status: true,
              amountCents: true,
              originalSignedNumber: true,
              numericProtocolVersion: true,
              amountYuan: true,
              estimatedAmountCents: true,
              baseVersionId: true,
              supersedesVersionId: true,
              copiedFromContractVersionId: true,
              changeReason: true,
              changeDirection: true,
              changeAmountCents: true,
              originalBaseAmountCents: true,
              cumulativeIncreaseCents: true,
              cumulativeDecreaseCents: true,
              amountLimitType: true,
              settlementMode: true,
              settlementModeSource: true,
              settlementModeConfirmedByUserId: true,
              settlementModeConfirmedAt: true,
              paymentAgreementText: true,
              effectiveAt: true,
              businessTemplateVersionId: true,
              layoutTemplateVersionId: true,
              draftRevision: true,
              documentContentRevision: true,
              documentContentFingerprint: true,
              firstSubmittedAt: true,
              latestDraftPreviewDocumentId: true,
              pricingNature: true,
              amountSource: true,
              amountAdjustmentReason: true,
              invoiceType: true,
              taxMode: true,
              defaultTaxRatePercent: true,
              taxFactStatus: true,
              taxFactSource: true,
              taxFactExplanation: true,
              taxFactEvidenceFileId: true,
              taxFactRevision: true,
              taxFactsFrozenAt: true,
              contractGovernanceVersion: true,
              companyEntityIdSnapshot: true,
              companyEntityVersionId: true,
              companyEntityNameSnapshot: true,
              companyEntityCreditCodeSnapshot: true,
              companyEntityRegisteredAddressSnapshot: true,
              signingSubjectType: true,
              affiliateAssignmentId: true,
              affiliateBusinessPartyVersionId: true,
              affiliateNameSnapshot: true,
              affiliateCreditCodeSnapshot: true,
              draftData: true,
              abandonedAt: true,
              abandonedByUserId: true,
              abandonReason: true,
              endedAt: true,
              createdAt: true,
              updatedAt: true
            }
          })
        : Promise.resolve([]),
      contractIds.length
        ? this.prisma.paymentTermsVersion.findMany({
            where: { contractId: { in: contractIds } },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
          })
        : Promise.resolve([]),
      projectIds.length
        ? this.prisma.project.findMany({
            where: { id: { in: projectIds } }
          })
        : Promise.resolve([]),
      internalOptions?.actorUserId
        ? this.contractReadRolesByProject(internalOptions.actorUserId, projectIds)
        : Promise.resolve(new Map<string, RoleKey[]>())
    ]);
    const participantIds = await this.contractParticipantIds(contracts, versions, roleKeysByProject, internalOptions?.actorUserId);
    const inconsistentDirectEndings = new Set<string>();
    const [takeovers, lifecycleByVersion, initiatorNamesById, effectiveChangeAmounts] = await Promise.all([
      this.contractTakeoverLedgerRows(versions.map((version) => version.id)),
      this.contractDraftLifecycleByVersion(versions, this.prisma, inconsistentDirectEndings),
      this.loadInitiatorNames(contracts.map((contract) => contract.ownerUserId)),
      this.effectiveChangeAmountsByVersion(contracts, versions)
    ]);
    const versionsByContractId = new Map<string, Array<(typeof versions)[number]>>();
    for (const candidate of versions) {
      const list = versionsByContractId.get(candidate.contractId);
      if (list) list.push(candidate);
      else versionsByContractId.set(candidate.contractId, [candidate]);
    }
    const versionByContractId = new Map<string, (typeof versions)[number]>();
    for (const contract of contracts) {
      if (contract.voidedAt) continue;
      const candidates = versionsByContractId.get(contract.id) ?? [];
      const version = candidates.find((candidate) =>
        !inconsistentDirectEndings.has(candidate.id) &&
        !["deleting", "ended_retained"].includes(
          lifecycleByVersion.get(candidate.id)?.contractLifecycleStage ?? ""
        ) &&
        this.canReadContractVersionDraft(
          candidate,
          contract.ownerUserId,
          internalOptions?.actorUserId,
          roleKeysByProject.get(contract.projectId) ?? []
        )
      );
      if (version) versionByContractId.set(contract.id, version);
    }
    const termsByContractId = new Map<string, (typeof terms)[number]>();
    for (const term of terms) {
      const activeVersion = versionByContractId.get(term.contractId);
      if (
        activeVersion &&
        (!("contractVersionId" in term) || activeVersion.id === term.contractVersionId) &&
        !termsByContractId.has(term.contractId)
      ) {
        termsByContractId.set(term.contractId, term);
      }
    }
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const takeoverByVersion = new Map(
      takeovers.map((takeover) => [takeover.contractVersionId, takeover])
    );
    const pendingV2ArchiveReviewIds = await this.pendingV2ArchiveReviewVersionIds(
      [...versionByContractId.values()]
    );

    const rows = contracts.flatMap<Record<string, unknown>>((contract) => {
      const version = versionByContractId.get(contract.id);
      if (!version) return [];
      const displayVersion = pendingV2ArchiveReviewIds.has(version.id)
        ? { ...version, status: "pending_archive_confirm" }
        : version;
      if (isBridgedChangeSupplementCarrier(contract, version)) return [];
      const projectRoleKeys = roleKeysByProject.get(contract.projectId) ?? [];
      const visibility = this.resolveLedgerVisibility(projectRoleKeys, contract, internalOptions?.actorUserId, participantIds);
      if (visibility === "none") return [];
      if (visibility === "summary") {
        if (
          lifecycleByVersion.get(version.id)?.contractLifecycleStage !==
            "protected_formal" ||
          contract.voidedAt != null
        ) {
          return [];
        }
        return [this.contractEmployeeSummaryRow(
          contract,
          version,
          projectById.get(contract.projectId)
        )];
      }
      const termsVersion = termsByContractId.get(contract.id);
      const initiatorName = contract.ownerUserId
        ? initiatorNamesById.get(contract.ownerUserId)
        : undefined;
      return [this.contractLedgerRow(
        contract,
        displayVersion,
        termsVersion,
        projectById.get(contract.projectId),
        {
          ...(initiatorName ? { initiatorName } : {}),
          contractVersionId: version.id,
          contractLifecycleStage: lifecycleByVersion.get(version.id)?.contractLifecycleStage,
          contractLifecycleCapabilities: lifecycleByVersion.get(version.id)?.capabilities,
          lifecycleKind: lifecycleByVersion.get(version.id)?.lifecycleKind,
          lifecycleBlockers: lifecycleByVersion.get(version.id)?.blockers ?? [],
          draftRevision: version.draftRevision ?? null,
          lifecycleUpdatedAt: version.updatedAt instanceof Date
            ? version.updatedAt.toISOString()
            : contract.updatedAt.toISOString(),
          ...this.contractTakeoverLedgerProjection(
            contract,
            version,
            takeoverByVersion.get(version.id),
            false
          )
        },
        internalOptions?.numericProtocol,
        effectiveChangeAmounts.get(version.id)
      )];
    });

    await this.projectDirectPendingRows(rows, versions, take !== undefined && internalOptions?.actorUserId !== undefined);
    await this.attachPendingHandlersToRows(rows, versions, internalOptions?.actorUserId);
    return {
      rows,
      summary: {
        total: rows.length,
        inApproval: rows.filter((row) => row.currentNode === "等待审批").length,
        pendingSeal: rows.filter((row) => row.currentNode === "发起用章").length,
        pendingArchive: rows.filter((row) => String(row.currentNode ?? "").includes("归档")).length,
        effective: rows.filter((row) => row.currentNode === "可发起结算").length
      }
    };
  }

  private async contractDraftLifecycleByVersion<
    V extends {
      id: string;
      changeType?: string | null;
      versionNo?: number | null;
      status: string;
      firstSubmittedAt?: Date | null;
      abandonedAt?: Date | null;
      abandonedByUserId?: string | null;
      abandonReason?: string | null;
      draftData?: Prisma.JsonValue;
      numericProtocolVersion?: number;
      endedAt?: Date | null;
      effectiveAt?: Date | null;
    }
  >(
    versions: V[],
    readClient: PrismaService | Prisma.TransactionClient = this.prisma,
    inconsistentDirectEndings?: Set<string>
  ): Promise<Map<string, ContractDraftLifecycleClassification>> {
    const versionIds = versions.map((version) => version.id);
    if (!versionIds.length) return new Map();

    type VersionFact = { contractVersionId?: string };
    const client = readClient as unknown as {
      approvalInstance?: {
        findMany(args: unknown): Promise<Array<{ id?: string; businessId?: string }>>;
      };
      approvalActionLog?: {
        findMany(args: unknown): Promise<Array<{ approvalInstanceId?: string }>>;
      };
      contractFormalFile?: {
        findMany(args: unknown): Promise<Array<
          VersionFact & { purpose?: string; status?: string }
        >>;
      };
      contractAuthorization?: {
        findMany(args: unknown): Promise<Array<{ originContractVersionId?: string }>>;
      };
      contractVersionAuthorizationLink?: {
        findMany(args: unknown): Promise<Array<VersionFact>>;
      };
      contractSealTask?: {
        findMany(args: unknown): Promise<Array<VersionFact & { status?: string }>>;
      };
      contractArchiveFile?: {
        findMany(args: unknown): Promise<Array<VersionFact>>;
      };
      settlement?: {
        findMany(args: unknown): Promise<Array<VersionFact>>;
      };
      paymentRequest?: {
        findMany(args: unknown): Promise<Array<VersionFact>>;
      };
    };
    const [
      approvalInstances,
      formalFiles,
      authorizations,
      authorizationLinks,
      sealTasks,
      archiveFiles,
      settlements,
      paymentRequests
    ] = await Promise.all([
      client.approvalInstance?.findMany({
        where: {
          businessType: "contract_version",
          businessId: { in: versionIds }
        },
        select: { id: true, businessId: true }
      }) ?? Promise.resolve([]),
      client.contractFormalFile?.findMany({
        where: { contractVersionId: { in: versionIds } },
        select: { contractVersionId: true, purpose: true, status: true }
      }) ?? Promise.resolve([]),
      client.contractAuthorization?.findMany({
        where: { originContractVersionId: { in: versionIds } },
        select: { originContractVersionId: true }
      }) ?? Promise.resolve([]),
      client.contractVersionAuthorizationLink?.findMany({
        where: {
          contractVersionId: { in: versionIds },
          authorizationId: { not: null }
        },
        select: { contractVersionId: true }
      }) ?? Promise.resolve([]),
      client.contractSealTask?.findMany({
        where: { contractVersionId: { in: versionIds } },
        select: { contractVersionId: true, status: true }
      }) ?? Promise.resolve([]),
      client.contractArchiveFile?.findMany({
        where: { contractVersionId: { in: versionIds } },
        select: { contractVersionId: true }
      }) ?? Promise.resolve([]),
      client.settlement?.findMany({
        where: { contractVersionId: { in: versionIds } },
        select: { contractVersionId: true }
      }) ?? Promise.resolve([]),
      client.paymentRequest?.findMany({
        where: { contractVersionId: { in: versionIds } },
        select: { contractVersionId: true }
      }) ?? Promise.resolve([])
    ]);
    const versionIdSet = new Set(versionIds);
    const soleVersionId = versionIds.length === 1 ? versionIds[0] : undefined;
    const versionIdOf = (value?: string) => value
      ? versionIdSet.has(value) ? value : undefined
      : soleVersionId;
    const approvalVersionById = new Map<string, string>();
    const approvalInstanceCounts = new Map<string, number>();
    for (const instance of approvalInstances) {
      const versionId = versionIdOf(instance.businessId);
      if (!versionId) continue;
      approvalInstanceCounts.set(
        versionId,
        (approvalInstanceCounts.get(versionId) ?? 0) + 1
      );
      if (instance.id) approvalVersionById.set(instance.id, versionId);
    }
    const approvalInstanceIds = [...approvalVersionById.keys()];
    const approvalActions = approvalInstanceIds.length
      ? await client.approvalActionLog?.findMany({
          where: { approvalInstanceId: { in: approvalInstanceIds } },
          select: { approvalInstanceId: true }
        }) ?? []
      : [];
    const approvalActionCounts = new Map<string, number>();
    for (const action of approvalActions) {
      const versionId = action.approvalInstanceId
        ? approvalVersionById.get(action.approvalInstanceId)
        : undefined;
      if (!versionId) continue;
      approvalActionCounts.set(
        versionId,
        (approvalActionCounts.get(versionId) ?? 0) + 1
      );
    }
    const countByVersion = <T>(
      rows: T[],
      readVersionId: (row: T) => string | undefined,
      predicate: (row: T) => boolean = () => true
    ) => {
      const counts = new Map<string, number>();
      for (const row of rows) {
        if (!predicate(row)) continue;
        const versionId = versionIdOf(readVersionId(row));
        if (!versionId) continue;
        counts.set(versionId, (counts.get(versionId) ?? 0) + 1);
      }
      return counts;
    };
    const formalFileCounts = countByVersion(
      formalFiles,
      (row) => row.contractVersionId
    );
    const signedFormalFileCounts = countByVersion(
      formalFiles,
      (row) => row.contractVersionId,
      (row) => row.purpose === "mutually_signed_final"
    );
    const activeSignedFormalFileCounts = countByVersion(
      formalFiles,
      (row) => row.contractVersionId,
      (row) =>
        row.purpose === "mutually_signed_final" && row.status === "active"
    );
    const authorizationCounts = countByVersion(
      authorizations,
      (row) => row.originContractVersionId
    );
    const authorizationLinkCounts = countByVersion(
      authorizationLinks,
      (row) => row.contractVersionId
    );
    const sealTaskCounts = countByVersion(
      sealTasks,
      (row) => row.contractVersionId
    );
    const activeSealTaskCounts = countByVersion(
      sealTasks,
      (row) => row.contractVersionId,
      (row) => row.status !== "cancelled"
    );
    const archiveFileCounts = countByVersion(
      archiveFiles,
      (row) => row.contractVersionId
    );
    const settlementCounts = countByVersion(
      settlements,
      (row) => row.contractVersionId
    );
    const paymentRequestCounts = countByVersion(
      paymentRequests,
      (row) => row.contractVersionId
    );

    return new Map(versions.flatMap<[string, ContractDraftLifecycleClassification]>((version) => {
      const facts: ContractDraftLifecycleFacts = {
        changeType: version.changeType ?? "original",
        versionNo: version.versionNo ?? 1,
        status: parseContractDraftLifecycleStatus(version.status),
        firstSubmittedAt: version.firstSubmittedAt ?? null,
        approvalInstanceCount: approvalInstanceCounts.get(version.id) ?? 0,
        approvalActionCount: approvalActionCounts.get(version.id) ?? 0,
        formalFileCount: formalFileCounts.get(version.id) ?? 0,
        signedFormalFileCount: signedFormalFileCounts.get(version.id) ?? 0,
        activeSignedFormalFileCount:
          activeSignedFormalFileCounts.get(version.id) ?? 0,
        authorizationCount: authorizationCounts.get(version.id) ?? 0,
        authorizationLinkCount: authorizationLinkCounts.get(version.id) ?? 0,
        sealTaskCount: sealTaskCounts.get(version.id) ?? 0,
        activeSealTaskCount: activeSealTaskCounts.get(version.id) ?? 0,
        archiveFileCount: archiveFileCounts.get(version.id) ?? 0,
        settlementCount: settlementCounts.get(version.id) ?? 0,
        paymentRequestCount: paymentRequestCounts.get(version.id) ?? 0,
        abandonedAt: version.abandonedAt ?? null,
        abandonedByUserId: version.abandonedByUserId ?? null,
        abandonReason: version.abandonReason ?? null
      };
      if (inconsistentDirectEndings && facts.status === "abandoned" && hasDirectSigningInput(version.draftData)) {
        const draft = version.draftData && typeof version.draftData === "object" && !Array.isArray(version.draftData) ? version.draftData : null;
        const input = draft?.directSigningInput;
        const marker = input && typeof input === "object" && !Array.isArray(input) ? input : null;
        const sameTerminalTime = version.abandonedAt instanceof Date && version.endedAt instanceof Date
          && version.abandonedAt.getTime() === version.endedAt.getTime();
        const hasOtherWorkflowFacts = facts.approvalInstanceCount || facts.approvalActionCount || facts.formalFileCount
          || facts.authorizationCount || facts.authorizationLinkCount || facts.sealTaskCount || facts.archiveFileCount
          || facts.settlementCount || facts.paymentRequestCount;
        if (version.numericProtocolVersion !== 2 || version.changeType !== "original" || version.versionNo !== 1
          || marker?.protocolVersion !== 1 || marker.source !== "direct_signed" || marker.relationship !== "outside"
          || !sameTerminalTime || !facts.abandonedByUserId?.trim() || !facts.abandonReason?.trim()
          || version.firstSubmittedAt !== null || version.effectiveAt !== null || hasOtherWorkflowFacts) {
          inconsistentDirectEndings.add(version.id);
          return [];
        }
        const retained: ContractDraftLifecycleClassification = {
          contractLifecycleStage: "ended_retained",
          capabilities: {
            canView: true,
            canEdit: false,
            canSubmit: false,
            canAbandon: false,
            canPhysicallyDelete: false,
            canDownload: false,
            historyRetention: "permanent"
          },
          lifecycleKind: "pristine_draft",
          blockers: [],
          expectedAction: null
        };
        return [[version.id, retained]];
      }
      return [[version.id, classifyContractDraftLifecycle(facts)]];
    }));
  }

  async lifecycleLedger(
    view: DraftLedgerView,
    rawPage: string | number | undefined,
    rawPageSize: string | number | undefined,
    visibleProjectIds: string[],
    actorUserId: string,
    numericProtocol?: string,
    formalOptions?: { query: NormalizedLedgerExportQuery; unpaged?: boolean }
  ): Promise<LifecycleLedgerPage<Record<string, unknown>>> {
    const page = this.page(rawPage);
    const pageSize = this.pageSize(rawPageSize);
    const contracts = await this.prisma.contract.findMany({
      where: { projectId: { in: visibleProjectIds } },
      orderBy: { createdAt: "desc" }
    });
    const contractIds = contracts.map((contract) => contract.id);
    const [
      versions,
      terms,
      projects,
      takeoverReadableProjectIds,
      roleKeysByProject
    ] = await Promise.all([
      contractIds.length
        ? this.prisma.contractVersion.findMany({
            where: { contractId: { in: contractIds } },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
          })
        : Promise.resolve([]),
      contractIds.length
        ? this.prisma.paymentTermsVersion.findMany({
            where: { contractId: { in: contractIds } },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
          })
        : Promise.resolve([]),
      visibleProjectIds.length
        ? this.prisma.project.findMany({ where: { id: { in: visibleProjectIds } } })
        : Promise.resolve([]),
      this.historicalTakeoverReadableProjectIds(actorUserId, visibleProjectIds),
      this.contractReadRolesByProject(actorUserId, visibleProjectIds)
    ]);
    const participantIds = await this.contractParticipantIds(contracts, versions, roleKeysByProject, actorUserId);
    const inconsistentDirectEndings = new Set<string>();
    const [takeovers, lifecycleByVersion, initiatorNamesById, effectiveChangeAmounts] = await Promise.all([
      this.contractTakeoverLedgerRows(versions.map((version) => version.id), view === "formal_ledger"),
      this.contractDraftLifecycleByVersion(versions, this.prisma, inconsistentDirectEndings),
      this.loadInitiatorNames(contracts.map((contract) => contract.ownerUserId)),
      this.effectiveChangeAmountsByVersion(contracts, versions)
    ]);
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const versionsByContract = new Map<string, typeof versions>();
    for (const version of versions) {
      if (inconsistentDirectEndings.has(version.id)) continue;
      versionsByContract.set(version.contractId, [
        ...(versionsByContract.get(version.contractId) ?? []),
        version
      ]);
    }
    const termsByVersion = new Map(terms.map((term) => [term.contractVersionId, term]));
    const takeoverByVersion = new Map(
      takeovers.map((takeover) => [takeover.contractVersionId, takeover])
    );
    const pendingV2ArchiveReviewIds = await this.pendingV2ArchiveReviewVersionIds(versions);
    const filterMetaByRow = new WeakMap<
      Record<string, unknown>,
      { projectId: string; occurredAt: string | null }
    >();
    const buildClassifiedForView = (targetView: DraftLedgerView) =>
      contracts.flatMap<Record<string, unknown>>((contract) => {
        const projectRoleKeys = roleKeysByProject.get(contract.projectId) ?? [];
        const visibility = this.resolveLedgerVisibility(projectRoleKeys, contract, actorUserId, participantIds);
        if (visibility === "none") return [];
        const all = versionsByContract.get(contract.id) ?? [];
        const lifecycle = projectContractDraftLifecycleViews(
          contract,
          all,
          lifecycleByVersion,
          actorUserId,
          projectRoleKeys
        );
        const rowVersion = lifecycle.versionByView[targetView];
        if (!lifecycle.matches[targetView] || !rowVersion) return [];
        if (targetView === "formal_ledger" && isBridgedChangeSupplementCarrier(contract, rowVersion)) return [];
        const draftLifecycle = lifecycleByVersion.get(rowVersion.id);
        if (!draftLifecycle) return [];
        if (visibility === "summary") {
          // Employee summary never leaves the protected formal ledger; the
          // lifecycle view matcher already prevents drafts from appearing.
          if (
            draftLifecycle.contractLifecycleStage !== "protected_formal" ||
            contract.voidedAt != null
          ) {
            return [];
          }
          const summaryRow = this.contractEmployeeSummaryRow(
            contract,
            rowVersion,
            projectById.get(contract.projectId)
          );
          filterMetaByRow.set(summaryRow, {
            projectId: contract.projectId,
            occurredAt: contract.updatedAt.toISOString()
          });
          return [summaryRow];
        }
        const initiatorName = contract.ownerUserId
          ? initiatorNamesById.get(contract.ownerUserId)
          : undefined;
        const rowTakeover = takeoverByVersion.get(rowVersion.id);
        const canCreatePayment =
          targetView === "formal_ledger" &&
          canPerform("payment.create", projectRoleKeys) &&
          this.isContractPaymentReady(contract, rowVersion, rowTakeover);
        const displayRowVersion = pendingV2ArchiveReviewIds.has(rowVersion.id)
          ? { ...rowVersion, status: "pending_archive_confirm" }
          : rowVersion;
        return [this.contractLedgerRow(
          contract,
          displayRowVersion,
          termsByVersion.get(rowVersion.id),
          projectById.get(contract.projectId),
          {
            ...(initiatorName ? { initiatorName } : {}),
            contractVersionId: rowVersion.id,
            contractLifecycleStage: draftLifecycle.contractLifecycleStage,
            contractLifecycleCapabilities: draftLifecycle.capabilities,
            lifecycleKind: draftLifecycle.lifecycleKind,
            lifecycleBlockers: draftLifecycle.blockers,
            draftRevision: rowVersion.draftRevision,
            lifecycleUpdatedAt: rowVersion.updatedAt.toISOString(),
            abandonedAt: rowVersion.abandonedAt?.toISOString() ?? null,
            abandonReason: rowVersion.abandonReason ?? null,
            canCreatePayment,
            copyAvailable: targetView === "ended" &&
              draftLifecycle.contractLifecycleStage === "deleting" &&
              rowVersion.status === "abandoned" &&
              rowVersion.changeType === "original" && rowVersion.versionNo === 1 &&
              contract.ownerUserId === actorUserId,
            ...this.contractTakeoverLedgerProjection(
              contract,
              rowVersion,
              rowTakeover,
              takeoverReadableProjectIds.has(contract.projectId)
            )
          },
          numericProtocol,
          effectiveChangeAmounts.get(rowVersion.id)
        )];
      });
    const classified = buildClassifiedForView(view);
    const summary = {
      formal_ledger: this.lifecycleCount(
        contracts,
        versionsByContract,
        lifecycleByVersion,
        actorUserId,
        "formal_ledger",
        roleKeysByProject,
        participantIds
      ),
      my_drafts: this.lifecycleCount(
        contracts,
        versionsByContract,
        lifecycleByVersion,
        actorUserId,
        "my_drafts",
        roleKeysByProject,
        participantIds
      ),
      returned_for_revision: this.lifecycleCount(
        contracts,
        versionsByContract,
        lifecycleByVersion,
        actorUserId,
        "returned_for_revision",
        roleKeysByProject,
        participantIds
      ),
      ended: this.lifecycleCount(
        contracts,
        versionsByContract,
        lifecycleByVersion,
        actorUserId,
        "ended",
        roleKeysByProject,
        participantIds
      )
    };
    const options = formalOptions;
    const matching = options
      ? this.filterAndSortLedgerRows(classified, options.query, filterMetaByRow)
      : sortLedgerRows(classified, "createdAt", "desc", {
          createdAt: (row) => (typeof row.createdAt === "string" ? new Date(row.createdAt) : null)
        });
    const filteredSummary =
      options && hasLedgerExportFilters(options.query)
        ? {
            formal_ledger:
              view === "formal_ledger"
                ? matching.length
                : this.filterAndSortLedgerRows(buildClassifiedForView("formal_ledger"), options.query, filterMetaByRow).length,
            my_drafts:
              view === "my_drafts"
                ? matching.length
                : this.filterAndSortLedgerRows(buildClassifiedForView("my_drafts"), options.query, filterMetaByRow).length,
            returned_for_revision:
              view === "returned_for_revision"
                ? matching.length
                : this.filterAndSortLedgerRows(buildClassifiedForView("returned_for_revision"), options.query, filterMetaByRow).length,
            ended:
              view === "ended"
                ? matching.length
                : this.filterAndSortLedgerRows(buildClassifiedForView("ended"), options.query, filterMetaByRow).length
          }
        : { ...summary };
    const start = (page - 1) * pageSize;
    const pageRows = options?.unpaged ? matching : matching.slice(start, start + pageSize);
    if (!options?.unpaged) {
      await this.projectDirectPendingRows(pageRows, versions);
      await this.attachPendingHandlersToRows(pageRows, versions, actorUserId);
    }
    return {
      rows: pageRows,
      meta: { page, pageSize, total: matching.length, totalPages: Math.ceil(matching.length / pageSize) },
      summary,
      filteredSummary
    };
  }

  async workbenchLedger(
    view: ContractWorkbenchView,
    rawPage: string | number | undefined,
    rawPageSize: string | number | undefined,
    visibleProjectIds: string[],
    actorUserId: string,
    numericProtocol?: string
  ): Promise<ContractWorkbenchLedgerPage<Record<string, unknown>>> {
    const page = this.page(rawPage);
    const pageSize = this.pageSize(rawPageSize);
    const contracts = await this.prisma.contract.findMany({
      where: { projectId: { in: visibleProjectIds } },
      orderBy: { createdAt: "desc" }
    });
    const contractIds = contracts.map((contract) => contract.id);
    const [
      versions,
      terms,
      projects,
      pendingWorkItems,
      takeoverReadableProjectIds,
      roleKeysByProject
    ] = await Promise.all([
      contractIds.length
        ? this.prisma.contractVersion.findMany({
            where: { contractId: { in: contractIds } },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
          })
        : Promise.resolve([]),
      contractIds.length
        ? this.prisma.paymentTermsVersion.findMany({
            where: { contractId: { in: contractIds } },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
          })
        : Promise.resolve([]),
      visibleProjectIds.length
        ? this.prisma.project.findMany({ where: { id: { in: visibleProjectIds } } })
        : Promise.resolve([]),
      this.me?.getContractPendingWorkItems(actorUserId) ?? Promise.resolve([]),
      this.historicalTakeoverReadableProjectIds(actorUserId, visibleProjectIds),
      this.contractReadRolesByProject(actorUserId, visibleProjectIds),
    ]);
    const pendingVersionIds = new Set(
      pendingWorkItems
        .map((item) => item.businessId)
        .filter((businessId): businessId is string => Boolean(businessId))
    );
    const participantIds = await this.contractParticipantIds(contracts, versions, roleKeysByProject, actorUserId);
    const inconsistentDirectEndings = new Set<string>();
    const [takeovers, lifecycleByVersion, initiatorNamesById, effectiveChangeAmounts] = await Promise.all([
      this.contractTakeoverLedgerRows(versions.map((version) => version.id)),
      this.contractDraftLifecycleByVersion(versions, this.prisma, inconsistentDirectEndings),
      this.loadInitiatorNames(contracts.map((contract) => contract.ownerUserId)),
      this.effectiveChangeAmountsByVersion(contracts, versions)
    ]);
    const versionsByContract = new Map<string, typeof versions>();
    for (const version of versions) {
      if (inconsistentDirectEndings.has(version.id)) continue;
      versionsByContract.set(version.contractId, [...(versionsByContract.get(version.contractId) ?? []), version]);
    }
    const termsByVersion = new Map(terms.map((term) => [term.contractVersionId, term]));
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const takeoverByVersion = new Map(
      takeovers.map((takeover) => [takeover.contractVersionId, takeover])
    );
    const classified = contracts.flatMap((contract) => {
      const version = this.currentWorkbenchVersion(
        versionsByContract.get(contract.id) ?? [],
        view,
        lifecycleByVersion,
        pendingVersionIds
      );
      if (!version) return [];
      if (isBridgedChangeSupplementCarrier(contract, version)) return [];
      const draftLifecycle = lifecycleByVersion.get(version.id);
      if (!draftLifecycle) return [];
      const projectRoleKeys = roleKeysByProject.get(contract.projectId) ?? [];
      const visibility = this.resolveLedgerVisibility(projectRoleKeys, contract, actorUserId, participantIds);
      // The legacy workbench endpoint only serves full-view positions;
      // employee summary rows belong on the lifecycle ledger, never here.
      if (visibility !== "full") return [];
      if (!this.matchesWorkbenchView(
        view,
        version,
        draftLifecycle,
        contract.ownerUserId,
        actorUserId,
        pendingVersionIds,
        projectRoleKeys
      )) return [];
      const initiatorName = contract.ownerUserId
        ? initiatorNamesById.get(contract.ownerUserId)
        : undefined;
      return [this.contractLedgerRow(
        contract,
        version,
        termsByVersion.get(version.id),
        projectById.get(contract.projectId),
        {
          ...(initiatorName ? { initiatorName } : {}),
          contractVersionId: version.id,
          status: version.status,
          contractLifecycleStage: draftLifecycle.contractLifecycleStage,
          contractLifecycleCapabilities: draftLifecycle.capabilities,
          lifecycleKind: draftLifecycle.lifecycleKind,
          lifecycleBlockers: draftLifecycle.blockers,
          draftRevision: version.draftRevision,
          workbenchEditable: draftLifecycle.capabilities.canEdit,
          copyAvailable: view === "all" &&
            draftLifecycle.contractLifecycleStage === "deleting" &&
            version.status === "abandoned" &&
            version.changeType === "original" && version.versionNo === 1 &&
            contract.ownerUserId === actorUserId,
          lifecycleUpdatedAt: version.updatedAt.toISOString(),
          abandonReason: version.abandonReason ?? null,
          ...this.contractTakeoverLedgerProjection(
            contract,
            version,
            takeoverByVersion.get(version.id),
            takeoverReadableProjectIds.has(contract.projectId)
          )
        },
        numericProtocol,
        effectiveChangeAmounts.get(version.id)
      )];
    });
    const count = (targetView: ContractWorkbenchView) => contracts.filter((contract) => {
      const version = this.currentWorkbenchVersion(
        versionsByContract.get(contract.id) ?? [],
        targetView,
        lifecycleByVersion,
        pendingVersionIds
      );
      if (!version) return false;
      if (isBridgedChangeSupplementCarrier(contract, version)) return false;
      const draftLifecycle = lifecycleByVersion.get(version.id);
      if (!draftLifecycle) return false;
      const projectRoleKeys = roleKeysByProject.get(contract.projectId) ?? [];
      if (this.resolveLedgerVisibility(projectRoleKeys, contract, actorUserId, participantIds) !== "full") return false;
      return this.matchesWorkbenchView(
        targetView,
        version,
        draftLifecycle,
        contract.ownerUserId,
        actorUserId,
        pendingVersionIds,
        projectRoleKeys
      );
    }).length;
    const summary = {
      pending_action: count("pending_action"),
      my_drafts: count("my_drafts"),
      in_approval: count("in_approval"),
      pending_seal: count("pending_seal"),
      pending_archive: count("pending_archive"),
      effective: count("effective"),
      all: count("all")
    };
    const start = (page - 1) * pageSize;
    const pageRows = classified.slice(start, start + pageSize);
    await this.projectDirectPendingRows(pageRows, versions);
    await this.attachPendingHandlersToRows(pageRows, versions, actorUserId);
    return {
      rows: pageRows,
      meta: { page, pageSize, total: classified.length, totalPages: Math.ceil(classified.length / pageSize) },
      summary
    };
  }

  private async attachPendingHandlersToRows(
    rows: Array<Record<string, unknown>>,
    versions: ReadonlyArray<{ id: string; contractId: string; status: string }>,
    actorUserId?: string
  ): Promise<void> {
    if (!rows.length) return;
    const versionById = new Map(versions.map((v) => [v.id, v]));
    const pendingApprovalVersionIds: string[] = [];
    const projectIdByVersionId = new Map<string, string | null>();
    const roleRequests: Array<{
      key: string;
      roleKeys: readonly RoleKey[];
      projectId?: string | null;
      scope?: "global" | "project" | "any";
    }> = [];

    for (const row of rows) {
      const versionId =
        typeof row.contractVersionId === "string" ? row.contractVersionId : null;
      const status =
        typeof row.status === "string"
          ? row.status
          : versionId
            ? versionById.get(versionId)?.status ?? ""
            : "";
      const projectId = typeof row.projectId === "string" ? row.projectId : null;
      if (versionId && (status === "in_approval" || status === "approval_pending")) {
        pendingApprovalVersionIds.push(versionId);
        projectIdByVersionId.set(versionId, projectId);
      } else if (versionId) {
        if (status === "pending_archive_confirm") {
          roleRequests.push({
            key: versionId,
            roleKeys: ["contract_director"],
            projectId,
            scope: "any"
          });
        } else if (status === "approved_pending_seal" || status === "seal_pending") {
          roleRequests.push({
            key: versionId,
            roleKeys: ["comprehensive_director"],
            scope: "global"
          });
        } else if (status === "seal_approved_pending_archive") {
          roleRequests.push({
            key: versionId,
            roleKeys: ["contract_staff", "contract_director"],
            projectId,
            scope: "any"
          });
        }
      }
    }

    const [activeApprovals, roleHolders] = await Promise.all([
      loadActiveApprovalSummaries(this.prisma, "contract_version", pendingApprovalVersionIds, {
        projectIdByBusinessId: projectIdByVersionId,
        prioritizeUserId: actorUserId
      }),
      resolveRoleHolderNamesBatch(this.prisma, roleRequests)
    ]);

    for (const row of rows) {
      const versionId =
        typeof row.contractVersionId === "string" ? row.contractVersionId : null;
      const status =
        typeof row.status === "string"
          ? row.status
          : versionId
            ? versionById.get(versionId)?.status ?? ""
            : "";
      const initiatorName =
        typeof row.initiatorName === "string" && row.initiatorName.trim() && row.initiatorName !== "-"
          ? row.initiatorName.trim()
          : null;

      if (versionId && (status === "in_approval" || status === "approval_pending")) {
        const approval = activeApprovals.get(versionId);
        if (approval) {
          row.currentHandlerNames = approval.currentHandlerNames;
          row.currentHandlerMode = approval.currentHandlerMode;
          row.currentHandlerSubtitle = approval.currentHandlerSubtitle;
          if (approval.myApprovalTurnState !== undefined) {
            row.myApprovalTurnState = approval.myApprovalTurnState;
            row.nodesAheadCount = approval.nodesAheadCount ?? null;
            row.myUpcomingNodeName = approval.myUpcomingNodeName ?? null;
          }
        }
      } else if (status === "draft") {
        row.currentHandlerNames = initiatorName ? [initiatorName] : [];
        row.currentHandlerMode = "single";
        row.currentHandlerSubtitle =
          row.contractLifecycleStage === "returned_editable" ? "已退回待修改" : "草稿待提交";
      } else if (status === "returned") {
        row.currentHandlerNames = initiatorName ? [initiatorName] : [];
        row.currentHandlerMode = "single";
        row.currentHandlerSubtitle = "已退回待修改";
      } else if (status === "approval_rejected" || status === "rejected" || status === "abandoned" || status === "voided") {
        // B15：永久驳回/放弃/作废属终态，不再挂经办人待办，也不错标「已退回待修改」。
        row.currentHandlerNames = [];
        row.currentHandlerMode = "single";
        row.currentHandlerSubtitle =
          status === "abandoned" ? "已放弃（已结束）" : status === "voided" ? "已作废（已结束）" : "审批已驳回（已结束）";
      } else if (versionId && status === "pending_archive_confirm") {
        const holders = roleHolders.get(versionId) ?? [];
        row.currentHandlerNames = holders;
        row.currentHandlerMode = holders.length > 1 ? "any" : "single";
        row.currentHandlerSubtitle = "待合同部主管确认归档";
      } else if (versionId && (status === "approved_pending_seal" || status === "seal_pending")) {
        const holders = roleHolders.get(versionId) ?? [];
        row.currentHandlerNames = holders;
        row.currentHandlerMode = holders.length > 1 ? "any" : "single";
        row.currentHandlerSubtitle = "待综合部主管确认用章";
      } else if (versionId && status === "seal_approved_pending_archive") {
        const holders = roleHolders.get(versionId) ?? [];
        row.currentHandlerNames = holders;
        row.currentHandlerMode = holders.length > 1 ? "any" : "single";
        row.currentHandlerSubtitle = "待上传盖章合同";
      }
    }
  }

  private filterAndSortLedgerRows<Row extends Record<string, unknown>>(
    rows: Row[],
    query: NormalizedLedgerExportQuery,
    filterMetaByRow?: WeakMap<Record<string, unknown>, { projectId: string; occurredAt: string | null }>
  ) {
    const exactStatusFilter =
      query.status &&
      (CONTRACT_VERSION_STATUSES as readonly string[]).includes(query.status)
        ? query.status
        : undefined;
    const queryForMatcher: NormalizedLedgerExportQuery = exactStatusFilter
      ? { ...query, status: undefined }
      : query;
    const filtered = rows.filter((row) => {
      if (exactStatusFilter && row.status !== exactStatusFilter) {
        return false;
      }
      const meta = filterMetaByRow?.get(row);
      const projectId =
        typeof row.projectId === "string" ? row.projectId : (meta?.projectId ?? "");
      const occurredAt =
        typeof row.occurredAt === "string" ? row.occurredAt : (meta?.occurredAt ?? null);
      return matchesLedgerExportQuery(
        {
          projectId,
          occurredAt,
          status: `${row.status ?? ""} ${row.currentNode ?? ""} ${row.nextAction ?? ""} ${row.returnReason ?? ""}`,
          keywordParts: [
            row.contractNo,
            row.name,
            row.project,
            row.signingParty,
            row.counterparty,
            row.initiatorName,
            row.contractRelationshipLabel,
            row.currentNode,
            row.pendingOwner,
            row.nextAction,
            row.returnReason
          ].map((part) => (typeof part === "string" ? part : undefined))
        },
        queryForMatcher
      );
    });
    const effectiveSortField = query.sortField ?? "createdAt";
    const effectiveSortDirection = query.sortField ? query.sortDirection : "desc";
    return sortLedgerRows(
      hasLedgerExportFilters(query) || query.sortField ? filtered : rows,
      effectiveSortField,
      effectiveSortDirection,
      {
        createdAt: (row) => {
          const createdAt = typeof row.createdAt === "string" ? row.createdAt : null;
          return createdAt ? new Date(createdAt) : null;
        },
        updatedAt: (row) => {
          const occurredAt =
            typeof row.occurredAt === "string"
              ? row.occurredAt
              : (filterMetaByRow?.get(row)?.occurredAt ?? null);
          return occurredAt ? new Date(occurredAt) : null;
        },
        amount: (row) => ledgerNumericCellValue(row.amountYuan ?? row.amount),
        amountYuan: (row) => ledgerNumericCellValue(row.amountYuan ?? row.amount),
        project: (row) => (typeof row.project === "string" ? row.project : ""),
        code: (row) => (typeof row.contractNo === "string" ? row.contractNo : ""),
        contractNo: (row) => (typeof row.contractNo === "string" ? row.contractNo : "")
      }
    );
  }

  async exportLedger(
    visibleProjectIds: string[],
    actorUserId: string,
    rawQuery?: Record<string, unknown>,
    numericProtocol?: string
  ) {
    const exportableProjectIds = await this.filterExportableProjectIds(
      visibleProjectIds,
      actorUserId
    );
    const query = normalizeLedgerExportQuery(rawQuery);
    const requestedView =
      typeof rawQuery?.view === "string" &&
      (DRAFT_LEDGER_VIEWS as readonly string[]).includes(rawQuery.view)
        ? (rawQuery.view as DraftLedgerView)
        : rawQuery?.scope === "formal_ledger"
          ? "formal_ledger"
          : null;
    const sorted = requestedView
      ? (await this.lifecycleLedger(requestedView, undefined, undefined, exportableProjectIds, actorUserId, numericProtocol, {
          query,
          unpaged: true
        })).rows
      : this.filterAndSortLedgerRows((await this.listRecent(undefined, exportableProjectIds, {
          unbounded: true,
          actorUserId,
          ...(numericProtocol === undefined ? {} : { numericProtocol })
        })).rows, query);
    const rows = sorted.map((row) => {
      const amountYuan = row.amountYuan;
      return {
        contractNo: row.contractNo,
        name: row.name,
        contractRelationshipLabel:
          "contractRelationshipLabel" in row ? row.contractRelationshipLabel : "待确认分类",
        project: row.project,
        signingParty: typeof row.signingParty === "string" ? row.signingParty : "待确定",
        counterparty: row.counterparty,
        initiatorName: typeof row.initiatorName === "string" ? row.initiatorName : "-",
        typePricing: row.typePricing,
        amountYuan: contractExportAmountValue(amountYuan, row.amount),
        amountDisplay: row.amount,
        version: row.version,
        paymentTermsVersion: row.paymentTermsVersion ?? "-",
        currentNode: row.currentNode,
        pendingOwner: row.pendingOwner,
        stalledFor: row.stalledFor,
        returnReason: row.returnReason,
        nextAction: row.nextAction,
        createdAt: typeof row.createdAt === "string"
          ? row.createdAt
          : (typeof row.occurredAt === "string" ? row.occurredAt : null),
        updatedAt: typeof row.occurredAt === "string" ? row.occurredAt : null
      };
    });
    const columns: LedgerExcelColumn<Record<string, unknown>>[] = [
      { header: "合同编号", key: "contractNo", width: 20, required: true },
      { header: "合同名称", key: "name", width: 28 },
      { header: "合同分类", key: "contractRelationshipLabel", width: 24 },
      { header: "项目", key: "project", width: 24, required: true },
      { header: "签约方（甲方）", key: "signingParty", width: 26, required: true },
      { header: "相对方（乙方）", key: "counterparty", width: 26, required: true },
      { header: "类型/计价方式", key: "typePricing", width: 24 },
      {
        header: "合同金额（元）",
        key: "amountYuan",
        width: 18,
        kind: "number",
        numFmt: LEDGER_MONEY_FORMAT,
        total: "sum",
        required: true
      },
      { header: "金额说明", key: "amountDisplay", width: 18 },
      { header: "合同版本", key: "version", width: 12 },
      { header: "付款条款版本", key: "paymentTermsVersion", width: 16 },
      { header: "当前节点", key: "currentNode", width: 18 },
      { header: "当前责任人", key: "pendingOwner", width: 18 },
      { header: "停留时间", key: "stalledFor", width: 14 },
      { header: "退回原因", key: "returnReason", width: 28 },
      { header: "下一步", key: "nextAction", width: 22 },
      { header: "更新时间", key: "updatedAt", width: 16, kind: "date", numFmt: LEDGER_DATE_FORMAT },
      { header: "经办人", key: "initiatorName", width: 16 },
      { header: "提交时间", key: "createdAt", width: 16, kind: "date", numFmt: LEDGER_DATE_FORMAT }
    ];
    const selectedColumns = resolveLedgerExportColumns(columns, query.columnKeys);
    const rawBuffer = await buildLedgerWorkbook({
      sheetName: "合同台账",
      columns: selectedColumns,
      rows,
      totals: { label: "合计", note: "不含待确定金额" },
      print: { landscape: true }
    });
    const buffer = await watermarkExportedExcelBuffer(this.prisma, actorUserId, rawBuffer);

    if (!this.audit) {
      throw new Error("合同台账导出审计服务暂不可用，请稍后重试");
    }
    await this.audit.record(this.prisma, {
      actorUserId,
      action: "contract.ledger.export",
      businessType: "contract_ledger",
      metadata: {
        exportedRows: rows.length,
        visibleProjectCount: exportableProjectIds.length,
        scope: "all_filtered_visible_records",
        filters: {
          projectId: query.projectId ?? null,
          dateFrom: query.dateFrom ?? null,
          dateTo: query.dateTo ?? null,
          status: query.status ?? null,
          keyword: query.keyword ?? null
        },
        exportedColumns: selectedColumns.map((column) => String(column.key))
      }
    });
    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId,
        fileCount: 1,
        totalBytes: buffer.length,
        source: "ledger_export",
        targetLabel: `合同台账（${rows.length} 行）`
      })
      .catch(() => undefined);

    return {
      buffer,
      fileName: `合同台账-${shanghaiDateStamp()}.xlsx`
    };
  }

  private async filterExportableProjectIds(
    visibleProjectIds: string[],
    actorUserId: string
  ): Promise<string[]> {
    if (!visibleProjectIds.length) return [];
    const visibility =
      this.projectVisibility ??
      (typeof this.prisma?.userPosition?.findMany === "function" &&
      typeof this.prisma?.projectMember?.findMany === "function"
        ? new ProjectVisibilityService(this.prisma)
        : undefined);
    if (!visibility || typeof visibility.effectiveRoleKeysByProject !== "function") {
      return visibleProjectIds;
    }
    const rolesByProject = await visibility.effectiveRoleKeysByProject(
      actorUserId,
      visibleProjectIds
    );
    const allowed = visibleProjectIds.filter((projectId) =>
      (rolesByProject.get(projectId) ?? []).some((role) =>
        (CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS as readonly string[]).includes(role)
      )
    );
    if (!allowed.length) {
      throw new ForbiddenException("当前账号缺少导出所选项目合同台账的岗位权限");
    }
    return allowed;
  }

  async listCreateOptions(
    projectId: string,
    options?: {
      includeAffiliateFacts?: boolean;
      actorUserId?: string;
      requiredAction?: "settlement.create" | "payment.create";
    }
  ): Promise<ContractBusinessOptionReadModel[]> {
    const normalizedProjectId = typeof projectId === "string" ? projectId.trim() : "";
    if (!normalizedProjectId) {
      throw new BadRequestException("项目不能为空");
    }
    if (options?.actorUserId) {
      const visibility =
        this.projectVisibility ?? new ProjectVisibilityService(this.prisma);
      const visibleProjectIds = await visibility.visibleProjectIds(options.actorUserId);
      if (!visibleProjectIds.includes(normalizedProjectId)) {
        throw new ForbiddenException("当前账号无权查看该项目的合同业务选单");
      }
      if (options.requiredAction) {
        const roleKeys = await visibility.effectiveRoleKeys(
          options.actorUserId,
          normalizedProjectId
        );
        if (!canPerform(options.requiredAction, roleKeys)) {
          throw new ForbiddenException("当前账号缺少查看该项目业务选单所需的岗位权限");
        }
      }
    }
    projectId = normalizedProjectId;

    const contracts = await this.prisma.contract.findMany({
      where: { projectId, voidedAt: null },
      orderBy: [{ code: "asc" }, { temporaryCode: "asc" }, { updatedAt: "desc" }]
    });
    const contractIds = contracts.map((contract) => contract.id);
    if (!contractIds.length && !options?.includeAffiliateFacts) {
      return [];
    }

    const [
      versions,
      takeovers,
      takeoverRootDraftDataByContractId,
      settlements,
      settlementPaymentRequests
    ] = await Promise.all([
      this.prisma.contractVersion.findMany({
        where: { contractId: { in: contractIds } },
        orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
      }),
      (this.prisma as unknown as {
        contractTakeover?: {
          findMany(args: {
            where: { projectId: string; contractId: { in: string[] } };
            select: {
              contractId: true;
              takeoverLevel: true;
              takeoverStatus: true;
              historicalBalanceConfirmedAt: true;
              balanceSourceSummary: true;
            };
            orderBy: { updatedAt: "desc" };
          }): Promise<
            Array<{
              contractId: string;
              takeoverLevel: string;
              takeoverStatus: string;
              historicalBalanceConfirmedAt: Date | null;
              balanceSourceSummary: string | null;
            }>
          >;
        };
      }).contractTakeover?.findMany({
        where: { projectId, contractId: { in: contractIds } },
        select: {
          contractId: true,
          takeoverLevel: true,
          takeoverStatus: true,
          historicalBalanceConfirmedAt: true,
          balanceSourceSummary: true
        },
        orderBy: { updatedAt: "desc" }
      }) ?? Promise.resolve([]),
      loadTakeoverRootDraftDataByContractIds(this.prisma, contractIds),
      this.prisma.settlement.findMany({
        where: { projectId, contractId: { in: contractIds } },
        orderBy: [{ contractId: "asc" }, { createdAt: "desc" }]
      }),
      typeof this.prisma.paymentRequest?.findMany === "function"
        ? this.prisma.paymentRequest.findMany({
            where: { projectId, contractId: { in: contractIds } },
            select: {
              settlementId: true,
              status: true,
              requestedAmountCents: true,
              approvedAmountCents: true,
              paidAmountCents: true,
              remainingWithdrawnCents: true
            }
          })
        : Promise.resolve([])
    ]);

    const settlementIdsForProxy = settlements.map((settlement) => settlement.id);
    const [settlementProxyPayments, settlementContractDueAllocations] = settlementIdsForProxy.length
      ? await Promise.all([
          this.findProjectProxyPayments(settlementIdsForProxy),
          this.findContractDueAllocationsForSettlements(settlementIdsForProxy)
        ])
      : [[], []];
    const proxyPaidBySettlementId = new Map<string, bigint>();
    for (const proxy of settlementProxyPayments) {
      if (!proxy?.settlementId) continue;
      const prev = proxyPaidBySettlementId.get(proxy.settlementId) ?? 0n;
      proxyPaidBySettlementId.set(
        proxy.settlementId,
        prev + BigInt(proxy.amountCents ?? 0n)
      );
    }
    const contractDueAllocatedBySettlementId = new Map<string, bigint>();
    for (const allocation of settlementContractDueAllocations) {
      if (!allocation?.settlementId) continue;
      const prev = contractDueAllocatedBySettlementId.get(allocation.settlementId) ?? 0n;
      contractDueAllocatedBySettlementId.set(
        allocation.settlementId,
        prev + BigInt(allocation.amountCents ?? 0n)
      );
    }

    const latestVersionByContractId = new Map<string, (typeof versions)[number]>();
    const effectiveVersionByContractId = new Map<string, (typeof versions)[number]>();
    for (const version of versions) {
      if (!latestVersionByContractId.has(version.contractId)) {
        latestVersionByContractId.set(version.contractId, version);
      }
      if (version.status === "effective" && !effectiveVersionByContractId.has(version.contractId)) {
        effectiveVersionByContractId.set(version.contractId, version);
      }
    }

    const takeoverByContractId = new Map<string, (typeof takeovers)[number]>();
    for (const takeover of takeovers) {
      if (!takeoverByContractId.has(takeover.contractId)) {
        takeoverByContractId.set(takeover.contractId, takeover);
      }
    }

    const settlementsByContractId = new Map<string, typeof settlements>();
    for (const settlement of settlements) {
      const rows = settlementsByContractId.get(settlement.contractId) ?? [];
      settlementsByContractId.set(settlement.contractId, [...rows, settlement]);
    }
    const paymentRequestsBySettlementId = new Map<string, SettlementCapacityPaymentRequest[]>();
    for (const req of settlementPaymentRequests) {
      if (!req?.settlementId) {
        continue;
      }
      const list = paymentRequestsBySettlementId.get(req.settlementId) ?? [];
      list.push({
        status: req.status,
        requestedAmountCents: BigInt(req.requestedAmountCents ?? 0n),
        approvedAmountCents:
          (req as { approvedAmountCents?: bigint | null }).approvedAmountCents != null
            ? BigInt((req as { approvedAmountCents?: bigint | null }).approvedAmountCents!)
            : null,
        paidAmountCents: BigInt((req as { paidAmountCents?: bigint | null }).paidAmountCents ?? 0n),
        remainingWithdrawnCents:
          (req as { remainingWithdrawnCents?: bigint | null }).remainingWithdrawnCents != null
            ? BigInt((req as { remainingWithdrawnCents?: bigint | null }).remainingWithdrawnCents!)
            : null
      });
      paymentRequestsBySettlementId.set(req.settlementId, list);
    }

    const systemOptions: ContractBusinessOptionReadModel[] = contractIds.length
      ? contracts.filter((contract) => {
          const effective = effectiveVersionByContractId.get(contract.id);
          const latest = latestVersionByContractId.get(contract.id);
          const candidateVersion = effective ?? latest;
          if (candidateVersion && isBridgedChangeSupplementCarrier(contract, candidateVersion)) {
            return false;
          }
          return effective
            ? !hasDirectSigningInput(effective.draftData)
            : !hasDirectSigningInput(latest?.draftData) &&
                latest?.signingSubjectType !== "draft_unconfirmed";
        }).map((contract) => {
      const latestVersion = latestVersionByContractId.get(contract.id);
      const effectiveVersion = effectiveVersionByContractId.get(contract.id);
      const takeover = takeoverByContractId.get(contract.id);
      const takeoverRootDraftData = takeoverRootDraftDataByContractId.get(contract.id);
      const source = contract.source === "historical_takeover" ? "historical_takeover" : "system";
      const isUpwardContract = isUpwardContractVersion(effectiveVersion, takeoverRootDraftData);
      const isAffiliateContract =
        !isUpwardContract && effectiveVersion?.signingSubjectType === "affiliate";
      const paymentUnavailableReason = this.contractPaymentUnavailableReason(
        source,
        latestVersion?.status ?? "draft",
        effectiveVersion?.id ?? null,
        takeover
      );
      const settlementSubjectBlockReason = isUpwardContract
        ? "对上合同不从下游结算入口发起"
        : null;
      const settlementTypeBlockReason = settlementContractTypeBlockReason(
        contract.contractTypeKey,
        effectiveVersion?.settlementMode
      );
      const settlementClosedReason = contract.settlementClosedAt || contract.finalSettlementId
        ? "该合同已完成最终结算，不能再发起新的结算"
        : null;
      const canApplyContractDirectPayment = effectiveVersion && isConfirmedTextAgreementContract(contract, effectiveVersion);
      const isDirectPayment =
        Boolean(canApplyContractDirectPayment) ||
        isDirectPaymentContract(contract.contractTypeKey, effectiveVersion?.settlementMode);
      const uncappedAdvanceCap = effectiveVersion
        ? readUncappedContractAdvanceLimitCents({
            amountLimitType: effectiveVersion.amountLimitType,
            amountYuan: effectiveVersion.amountYuan,
            numericProtocolVersion: effectiveVersion.numericProtocolVersion,
            draftData: effectiveVersion.draftData
          })
        : null;
      const canApplyContractAdvance = Boolean(
        effectiveVersion &&
          effectiveVersion.signingSubjectType === "our_company" &&
          !isUpwardContract &&
          !paymentUnavailableReason &&
          !isDirectPayment &&
          !settlementTypeBlockReason &&
          (uncappedAdvanceCap === null || uncappedAdvanceCap > 0n)
      );
      const contractSettlements = settlementsByContractId.get(contract.id) ?? [];
      const hasEffectiveSettlement = contractSettlements.some((settlement) =>
        ["effective", "partially_paid", "paid"].includes(settlement.status)
      );
      const paymentSubjectBlockReason =
        isUpwardContract
          ? "对上合同不从付款工作台发起我方付款"
          : effectiveVersion?.signingSubjectType === "draft_unconfirmed"
            ? "签约主体尚未确认，不能发起付款申请"
            : null;
      const paymentTypeBlockReason =
        contract.contractTypeKey === "generic_contract" ||
        isDirectPayment ||
        !settlementTypeBlockReason ||
        hasEffectiveSettlement
          ? null
          : "请先明确合同类型，再发起付款申请";

      return {
        contractId: contract.id,
        contractVersionId: effectiveVersion?.id ?? null,
        contractNo: contract.code ?? contract.temporaryCode ?? contract.id,
        contractName: contract.name,
        contractTypeKey: contract.contractTypeKey ?? null,
        settlementMode: isContractSettlementMode(effectiveVersion?.settlementMode)
          ? effectiveVersion.settlementMode
          : null,
        counterparty: contract.counterparty,
        amountCents: this.centsValue(effectiveVersion?.amountCents ?? latestVersion?.amountCents ?? 0n),
        versionLabel: effectiveVersion ? `合同 v${effectiveVersion.versionNo}` : "-",
        contractStatus: effectiveVersion?.status ?? latestVersion?.status ?? "draft",
        contractStatusLabel: this.statusView(effectiveVersion?.status ?? latestVersion?.status ?? "draft").label,
        ...(!isUpwardContract &&
        (effectiveVersion?.signingSubjectType === "affiliate" ||
          effectiveVersion?.signingSubjectType === "our_company")
          ? { paymentSubjectType: effectiveVersion.signingSubjectType }
          : {}),
        contractSourceKind: "system_contract" as const,
        ...(isAffiliateContract
          ? {
              affiliateName: effectiveVersion?.affiliateNameSnapshot ?? null,
              affiliateSourceMode:
                source === "historical_takeover"
                  ? ("historical_takeover" as const)
                  : null
            }
          : {}),
        source,
        sourceLabel:
          isUpwardContract && source === "historical_takeover"
            ? `对上（施工企业—我方 · 历史接管${takeover?.balanceSourceSummary ? ` · ${takeover.balanceSourceSummary}` : ""}）`
            : isUpwardContract
              ? "对上（施工企业—我方）"
              : isAffiliateContract && source === "historical_takeover"
                ? `表外（施工企业签约 · 历史接管${takeover?.balanceSourceSummary ? ` · ${takeover.balanceSourceSummary}` : ""}）`
                : isAffiliateContract
                  ? "表外（施工企业签约）"
                  : source === "historical_takeover"
                    ? `历史接管${takeover?.balanceSourceSummary ? ` · ${takeover.balanceSourceSummary}` : ""}`
                    : "系统合同",
        takeoverLevel: takeover?.takeoverLevel ?? null,
        takeoverStatus: takeover?.takeoverStatus ?? null,
        takeoverStatusLabel: takeover ? this.takeoverStatusLabel(takeover.takeoverStatus) : null,
        historicalBalanceConfirmedAt: takeover?.historicalBalanceConfirmedAt?.toISOString() ?? null,
        canCreateSettlement:
          Boolean(effectiveVersion) &&
          !settlementSubjectBlockReason &&
          !settlementTypeBlockReason &&
          !settlementClosedReason,
        settlementUnavailableReason: effectiveVersion
          ? settlementSubjectBlockReason ?? settlementClosedReason ?? settlementTypeBlockReason
          : "合同尚未生效，不能发起结算",
        canCreatePayment: !paymentUnavailableReason && !paymentSubjectBlockReason && !paymentTypeBlockReason,
        ...(canApplyContractDirectPayment ? { canApplyContractDirectPayment: true } : {}),
        ...(canApplyContractAdvance ? { canApplyContractAdvance: true } : {}),
        paymentUnavailableReason: paymentUnavailableReason ?? paymentSubjectBlockReason ?? paymentTypeBlockReason,
        settlements: contractSettlements.map((settlement) => {
          const statusAllowsPayment = canCreatePaymentFromSettlementStatus(settlement.status as SettlementStatus);
          const settlementPaidCents = BigInt(settlement.paidAmountCents ?? 0n);
          const proxyPaidCents = proxyPaidBySettlementId.get(settlement.id) ?? 0n;
          const contractDueAllocatedCents = contractDueAllocatedBySettlementId.get(settlement.id) ?? 0n;
          const payableCents = BigInt(settlement.payableAmountCents ?? 0n);
          const settlementRequests = paymentRequestsBySettlementId.get(settlement.id) ?? [];
          const capacity = calculateSettlementPaymentCapacityBigInt({
            payableAmountCents: payableCents,
            actualPaidAmountCents: settlementPaidCents,
            proxyPaidAmountCents: proxyPaidCents + contractDueAllocatedCents,
            paymentRequests: settlementRequests
          });
          const remainingRequestable = capacity.remainingCents;
          const exhausted =
            statusAllowsPayment &&
            settlement.payableAmountCents != null &&
            remainingRequestable <= 0n;
          const isOpeningSettlement =
            (settlement as { sourceType?: string | null }).sourceType === "historical_takeover" ||
            (settlement as { sourceTakeoverId?: string | null }).sourceTakeoverId != null ||
            (typeof settlement.code === "string" && settlement.code.startsWith("HT-OPEN-"));
          const fullyPaidBySettlementPaid =
            exhausted && payableCents > 0n && settlementPaidCents >= payableCents;
          const fullyPaidHistoricallyOnly =
            fullyPaidBySettlementPaid &&
            isOpeningSettlement &&
            capacity.outstandingPaymentCents === 0n &&
            settlementRequests.every((req) => req.paidAmountCents === 0n);
          const hasRetention =
            settlement.payableAmountCents != null &&
            BigInt(settlement.amountCents ?? 0n) > payableCents;
          const canCreatePayment = statusAllowsPayment && !exhausted;
          const unavailableReason = canCreatePayment
            ? null
            : !statusAllowsPayment
              ? "结算未生效或已付款完成"
              : fullyPaidHistoricallyOnly
                ? "该结算历史已全额付清，剩余可付为 0"
                : fullyPaidBySettlementPaid
                  ? "该结算已全额付清"
                  : payableCents <= 0n && capacity.occupiedCents === 0n
                    ? hasRetention
                      ? "本期可付金额为 0（未到期质保金暂不可申请）"
                      : "本期剩余可付金额为 0"
                    : hasRetention
                      ? "本期可付金额已全部申请完毕（未到期质保金暂不可申请）"
                      : "本期可付金额已全部申请完毕";
          return {
            settlementId: settlement.id,
            settlementNo: settlement.code,
            periodLabel: settlement.periodLabel,
            amountCents: moneyCentsToApi(settlement.amountCents),
            payableAmountCents: moneyCentsToApi(settlement.payableAmountCents),
            paidAmountCents: moneyCentsToApi(settlement.paidAmountCents),
            status: settlement.status,
            statusLabel: this.settlementApprovalStatusLabel(settlement.status),
            canCreatePayment,
            unavailableReason
          };
        })
      };
    })
      : [];

    if (
      !options?.includeAffiliateFacts ||
      typeof this.prisma.projectAffiliateContractFact?.findMany !== "function"
    ) {
      return systemOptions;
    }

    const [affiliateContracts, affiliateSettlementFacts] = await Promise.all([
      this.prisma.projectAffiliateContractFact.findMany({
        where: { projectId, status: "confirmed" },
        orderBy: [{ signedAt: "desc" }, { id: "asc" }]
      }),
      typeof this.prisma.projectAffiliateSettlementFact?.findMany === "function"
        ? this.prisma.projectAffiliateSettlementFact.findMany({
            where: { projectId, status: "confirmed", affiliateCompanyContractId: null },
            orderBy: [{ settledAt: "desc" }, { id: "asc" }]
          })
        : Promise.resolve([])
    ]);

    const contractFactsByLedger = new Map<string, typeof affiliateContracts>();
    for (const fact of affiliateContracts) {
      const list = contractFactsByLedger.get(fact.ledgerId) ?? [];
      list.push(fact);
      contractFactsByLedger.set(fact.ledgerId, list);
    }

    const settlementFactsByContractLedger = new Map<
      string,
      Map<
        string,
        {
          settlementFactId: string;
          settlementLedgerId: string;
          periodLabel: string;
          settledAt: Date;
          netConfirmedCents: bigint;
        }
      >
    >();
    for (const s of affiliateSettlementFacts) {
      let bySettlement = settlementFactsByContractLedger.get(s.contractLedgerId);
      if (!bySettlement) {
        bySettlement = new Map();
        settlementFactsByContractLedger.set(s.contractLedgerId, bySettlement);
      }
      const delta = s.effectDirection === "decrease" ? -s.amountCents : s.amountCents;
      const existing = bySettlement.get(s.ledgerId);
      if (!existing) {
        bySettlement.set(s.ledgerId, {
          settlementFactId: s.id,
          settlementLedgerId: s.ledgerId,
          periodLabel: s.periodLabel,
          settledAt: s.settledAt,
          netConfirmedCents: delta
        });
      } else {
        if (s.entryKind === "original") {
          existing.settlementFactId = s.id;
          existing.periodLabel = s.periodLabel;
          existing.settledAt = s.settledAt;
        }
        existing.netConfirmedCents += delta;
      }
    }

    const affiliateOptions: ContractBusinessOptionReadModel[] = [];
    for (const [ledgerId, facts] of contractFactsByLedger.entries()) {
      const original = facts.find((f) => f.entryKind === "original");
      if (!original) continue;
      const netAmountCents =
        original.amountNature === "uncapped"
          ? 0n
          : facts.reduce(
              (sum, f) =>
                sum + (f.effectDirection === "decrease" ? -1n : 1n) * (f.amountCents ?? 0n),
              0n
            );
      const isDirect = isDirectPaymentContract(original.contractType);
      const sourceMode =
        original.sourceMode === "approved_new_contract"
          ? ("approved_new_contract" as const)
          : ("post_sign_record" as const);
      const settlementEntries = [
        ...(settlementFactsByContractLedger.get(ledgerId)?.values() ?? [])
      ]
        .filter((entry) => entry.netConfirmedCents > 0n)
        .sort((a, b) => b.settledAt.getTime() - a.settledAt.getTime())
        .map((entry) => ({
          settlementFactId: entry.settlementFactId,
          settlementLedgerId: entry.settlementLedgerId,
          periodLabel: entry.periodLabel,
          settledAt: entry.settledAt.toISOString(),
          netConfirmedCents: moneyCentsToApi(entry.netConfirmedCents)
        }));

      affiliateOptions.push({
        contractId: ledgerId,
        contractVersionId: null,
        contractNo: original.externalContractReference,
        contractName: original.externalContractReference,
        contractTypeKey: original.contractType,
        settlementMode: isDirect ? ("direct_payment" as const) : ("settlement_required" as const),
        counterparty: original.counterpartyName,
        amountCents: this.centsValue(netAmountCents > 0n ? netAmountCents : 0n),
        versionLabel: "表外生效合同",
        contractStatus: "effective",
        contractStatusLabel: "已确认生效",
        paymentSubjectType: "affiliate",
        contractSourceKind: "affiliate_contract_fact",
        affiliateContractFactId: original.id,
        affiliateContractLedgerId: ledgerId,
        affiliateName: original.affiliateNameSnapshot,
        affiliateSourceMode: sourceMode,
        affiliateSettlements: settlementEntries,
        source: "system",
        sourceLabel:
          sourceMode === "approved_new_contract"
            ? "表外（施工企业签约 · 新签审批）"
            : "表外（施工企业签约 · 已签补录）",
        takeoverLevel: null,
        takeoverStatus: null,
        takeoverStatusLabel: null,
        historicalBalanceConfirmedAt: null,
        canCreateSettlement: false,
        settlementUnavailableReason: "表外合同请在项目经营表外台账或已签结算登记处办理结算",
        canCreatePayment: true,
        ...(isDirect ? { canApplyContractDirectPayment: true as const } : {}),
        paymentUnavailableReason: null,
        settlements: []
      });
    }

    return [...systemOptions, ...affiliateOptions];
  }

  async getDetail(
    contractId: string,
    visibleProjectIds?: string[],
    actorUserId?: string,
    requestedVersionId?: string,
    numericProtocol?: string
  ): Promise<ContractDetailReadModel & SimpleWorkbenchDetail> {
    if (process.env.SKIP_DATABASE_CONNECT === "true") {
      return this.sampleDetail(contractId);
    }

    let contract = await this.prisma.contract.findFirst({
      where: {
        OR: [{ id: contractId }, { code: contractId }],
        ...(visibleProjectIds ? { projectId: { in: visibleProjectIds } } : {})
      }
    });

    const contractInReadScope = Boolean(contract);
    if (!contract && actorUserId) {
      const candidate = await this.prisma.contract.findFirst({
        where: { OR: [{ id: contractId }, { code: contractId }] }
      });
      if (candidate) {
        const candidateVersions = await this.prisma.contractVersion.findMany({
          where: { contractId: candidate.id, status: { not: "deleting" } },
          orderBy: { versionNo: "desc" }
        });
        const handlerTask = candidateVersions[0]
          ? await this.prisma.contractSealTask.findFirst({
              where: {
                contractVersionId: candidateVersions[0].id,
                handlerUserId: actorUserId,
                status: { not: "cancelled" }
              },
              select: { id: true }
            })
          : null;
        if (handlerTask) {
          contract = candidate;
        } else if (!candidate.voidedAt) {
          const actorRecord =
            typeof this.prisma.user?.findUnique === "function"
              ? await this.prisma.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } })
              : { isActive: true };
          const candidateActorRoles = actorRecord?.isActive !== false
            ? await this.actorRoles(actorUserId, candidate.projectId)
            : null;
          const isCandidateSuperAdmin = Boolean(
            candidateActorRoles &&
              (candidateActorRoles.roleScopes?.globalRoleKeys.includes("super_admin") ||
                candidateActorRoles.roleScopes?.projectRoleKeys.includes("super_admin"))
          );
          if (candidateActorRoles && !isCandidateSuperAdmin) {
            const nonDraftVersions = candidateVersions.filter((v) => v.status !== "draft");
            let crossProjectAllowed = false;
            for (const candidateVersion of nonDraftVersions) {
              if (candidateVersion.status === "in_approval") {
                const review = await this.canReviewCurrentApproval(
                  "contract_version",
                  candidateVersion.id,
                  candidate.projectId,
                  candidateActorRoles.roleKeys,
                  actorUserId,
                  candidateActorRoles.roleScopes,
                  this.prisma,
                  candidateVersion
                );
                if (review.access.canAct) {
                  crossProjectAllowed = true;
                  break;
                }
              }
              const latestInst =
                typeof this.prisma.approvalInstance?.findFirst === "function"
                  ? await this.prisma.approvalInstance.findFirst({
                      where: { businessType: "contract_version", businessId: candidateVersion.id },
                      orderBy: candidateVersion.status === "in_approval"
                        ? [{ createdAt: "desc" }, { id: "desc" }]
                        : [{ updatedAt: "desc" }, { id: "desc" }]
                    })
                  : null;
              if (latestInst) {
                if (latestInst.applicantUserId === actorUserId) {
                  crossProjectAllowed = true;
                  break;
                }
                if (
                  await hasActiveContractVersionDelegation(
                    this.prisma,
                    latestInst,
                    candidate.projectId,
                    actorUserId
                  )
                ) {
                  crossProjectAllowed = true;
                  break;
                }
                if (typeof this.prisma.approvalActionLog?.findFirst === "function") {
                  const participated = await this.prisma.approvalActionLog.findFirst({
                    where: {
                      approvalInstanceId: latestInst.id,
                      OR: [{ actorUserId }, { representedUserId: actorUserId }],
                      action: { in: ["approve", "reject", "reject_previous", "return_to_previous", "return_to_applicant", "transfer", "delegate"] }
                    },
                    select: { id: true }
                  });
                  if (participated) {
                    crossProjectAllowed = true;
                    break;
                  }
                }
              }
            }
            if (
              !crossProjectAllowed &&
              nonDraftVersions.some((v) => v.status === "effective") &&
              (await hasEffectiveContractPaymentReadAccess(
                this.prisma,
                candidate.id,
                actorUserId,
                candidateActorRoles.roleKeys
              ))
            ) {
              crossProjectAllowed = true;
            }
            if (crossProjectAllowed) contract = candidate;
          }
        }
      }
    }

    if (!contract) {
      throw new NotFoundException("未找到合同，请刷新合同台账后重试");
    }

    const [project, versions, actorRoles] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: contract.projectId } }),
      this.prisma.contractVersion.findMany({
        where: {
          contractId: contract.id,
          status: { not: "deleting" }
        },
        orderBy: { versionNo: "desc" }
      }),
      this.actorRoles(actorUserId, contract.projectId)
    ]);
    const roleKeys = actorRoles.roleKeys;

    const inconsistentDirectEndings = new Set<string>();
    const lifecycleByVersion = versions.every((candidate) =>
      typeof candidate.status === "string"
    )
      ? await this.contractDraftLifecycleByVersion(versions, this.prisma, inconsistentDirectEndings)
      : new Map<string, ContractDraftLifecycleClassification>();
    const defaultVersion = versions.find((candidate) => {
      const stage = lifecycleByVersion.get(candidate.id)?.contractLifecycleStage;
      return !inconsistentDirectEndings.has(candidate.id) &&
        stage !== "deleting" &&
        stage !== "ended_retained" &&
        this.canReadContractVersionDraft(
          candidate,
          contract.ownerUserId,
          actorUserId,
          roleKeys
        );
    });

    const requestedVersion = requestedVersionId
      ? versions.find((candidate) => candidate.id === requestedVersionId)
      : null;
    const endedHistoryRead = Boolean(
      requestedVersion &&
      lifecycleByVersion.get(requestedVersion.id)?.contractLifecycleStage === "ended_retained"
    );
    if (requestedVersionId && !requestedVersion) {
      throw new NotFoundException("未找到请求的合同版本，请刷新合同台账后重试");
    }
    const inconsistentEnding = requestedVersion ? inconsistentDirectEndings.has(requestedVersion.id) : false;
    if (
      ((endedHistoryRead || inconsistentEnding) && this.getContractVisibilityLevel(roleKeys) !== "full") ||
      (inconsistentEnding && !contractInReadScope)
    ) {
      throw new NotFoundException("未找到合同，请刷新合同台账后重试");
    }
    if (inconsistentEnding) {
      throw new ConflictException({
        statusCode: 409,
        code: "CONTRACT_LIFECYCLE_INVARIANT_VIOLATION",
        message: "已签合同资料的结束记录不完整或存在冲突，请核对后重试"
      });
    }
    // An unapproved precision-v2 draft must not replace an already effective
    // contract's financial view. Its exact draft is reachable explicitly.
    const effectiveDefault = defaultVersion?.numericProtocolVersion === 2 && defaultVersion.status === "draft"
      ? versions.find(candidate => candidate.status === "effective") ?? defaultVersion : defaultVersion;
    const requestedPrecisionOrEffective = requestedVersion && (requestedVersion.numericProtocolVersion === 2 || requestedVersion.status === "effective")
      ? requestedVersion : null;
    const version = endedHistoryRead ? requestedVersion : requestedPrecisionOrEffective ?? effectiveDefault;

    if (!version) {
      throw new NotFoundException("未找到合同版本，请刷新合同台账后重试");
    }

    if (!this.canReadContractVersionDraft(version, contract.ownerUserId, actorUserId, roleKeys)) throw new NotFoundException("未找到合同，请刷新合同台账后重试");
    const simpleWorkbench = Object.hasOwn(recordValue(version.draftData), SIMPLE_FORM_KEY);
    if (simpleWorkbench) numericProtocol ??= "2";
    assertContractDraftNumericProtocol(version, numericProtocol);

    const directPending = hasDirectSigningInput(version.draftData);
    const sourceDraft = version.draftData && typeof version.draftData === "object" && !Array.isArray(version.draftData) ? version.draftData : null;
    const sourceMarker = sourceDraft?.directSigningInput && typeof sourceDraft.directSigningInput === "object" && !Array.isArray(sourceDraft.directSigningInput) ? sourceDraft.directSigningInput : null;
    const terms = directPending
      ? typeof sourceMarker?.fixedPaymentTermsVersionId === "string" ? await this.prisma.paymentTermsVersion.findUnique({ where: { id: sourceMarker.fixedPaymentTermsVersionId } }) : null
      : await this.prisma.paymentTermsVersion.findFirst({ where: { contractVersionId: version.id }, orderBy: { versionNo: "desc" } });
    if (directPending && terms && (terms.contractVersionId !== version.id || terms.contractId !== contract.id)) throw new NotFoundException("付款约定来源与本合同不一致，请核对后重试");
    if (!terms && !directPending && !simpleWorkbench) {
      throw new NotFoundException("未找到合同付款条款版本，请刷新合同台账后重试");
    }

    const [
      stages,
      allSettlements,
      allPaymentRequests,
      contractArchiveFiles,
      approvalTimeline,
      signingFacts,
      latestApprovalInstance,
      historicalApprovedInstances
    ] = await Promise.all([
      terms ? this.prisma.paymentTermsStage.findMany({
        where: { paymentTermsVersionId: terms.id },
        orderBy: { createdAt: "asc" }
      }) : Promise.resolve([]),
      this.prisma.settlement.findMany({
        where: { contractId: contract.id },
        orderBy: { createdAt: "asc" }
      }),
      this.prisma.paymentRequest.findMany({
        where: { contractId: contract.id },
        orderBy: { updatedAt: "desc" }
      }),
      this.contractArchiveFilesForVersion(version.id, roleKeys, actorUserId),
      approvalTimelineForBusiness(this.prisma, "contract_version", version.id),
      version.contractGovernanceVersion === 1
        ? this.governedSigningFacts(version.id)
        : Promise.resolve({ sealTask: null, formalFiles: [] }),
      this.prisma.approvalInstance?.findFirst({
        where: { businessType: "contract_version", businessId: version.id },
        orderBy: version.status === "in_approval"
          ? [{ createdAt: "desc" }, { id: "desc" }]
          : [{ updatedAt: "desc" }, { id: "desc" }]
      }) ?? Promise.resolve(null),
      this.prisma.approvalInstance?.findMany({
        where: {
          businessType: "contract_version",
          businessId: { in: versions.map((item) => item.id) },
          flowType: "contract.approve",
          status: { in: ["approved", "in_progress"] }
        },
        orderBy: { updatedAt: "desc" },
        select: {
          businessId: true,
          frozenNodes: true,
          currentNodeIndex: true,
          status: true
        }
      }) ?? Promise.resolve([])
    ]);
    const nonDraftPaymentPlanIds = [
      ...new Set(
        allPaymentRequests
          .filter(
            (row) =>
              row.status !== "draft" &&
              typeof row.paymentPlanId === "string" &&
              row.paymentPlanId.length > 0
          )
          .map((row) => row.paymentPlanId as string)
      )
    ];
    const [allowedSettlementIds, allowedPaymentIds, allowedPaymentPlanIds] = actorUserId
      ? await Promise.all([
          sensitiveBusinessReadAllowedBatch(
            this.prisma,
            "settlement",
            actorUserId,
            allSettlements.map((row) => ({
              businessId: row.id,
              roleKeys,
              preparedByUserId: row.preparedByUserId
            }))
          ),
          sensitiveBusinessReadAllowedBatch(
            this.prisma,
            "payment_request",
            actorUserId,
            allPaymentRequests.map((row) => ({
              businessId: row.id,
              roleKeys
            }))
          ),
          nonDraftPaymentPlanIds.length
            ? (async () => {
                const planClient = (this.prisma as unknown as {
                  paymentPlan?: {
                    findMany?: (args: Record<string, unknown>) => Promise<
                      Array<{ id: string; createdByUserId?: string | null; submittedByUserId?: string | null }>
                    >;
                  };
                }).paymentPlan;
                const planRows = typeof planClient?.findMany === "function"
                  ? await planClient.findMany({
                      where: { id: { in: nonDraftPaymentPlanIds } },
                      select: { id: true, createdByUserId: true, submittedByUserId: true }
                    })
                  : [];
                const planById = new Map(
                  (Array.isArray(planRows) ? planRows : []).map((plan) => [plan.id, plan])
                );
                return sensitiveBusinessReadAllowedBatch(
                  this.prisma,
                  "project_fund_plan",
                  actorUserId,
                  nonDraftPaymentPlanIds.map((planId) => {
                    const plan = planById.get(planId);
                    const preparedByUserId =
                      plan &&
                      (plan.createdByUserId === actorUserId || plan.submittedByUserId === actorUserId)
                        ? actorUserId
                        : null;
                    return {
                      businessId: planId,
                      roleKeys,
                      preparedByUserId
                    };
                  })
                );
              })()
            : Promise.resolve(new Set<string>())
        ])
      : [null, null, null];
    const settlements = allowedSettlementIds
      ? allSettlements.filter((row) => allowedSettlementIds.has(row.id))
      : allSettlements;
    const paymentRequests = allowedPaymentIds
      ? allPaymentRequests.filter((row) => allowedPaymentIds.has(row.id))
      : allPaymentRequests;
    const paymentIds = paymentRequests.map((payment) => payment.id);
    const settlementIds = settlements.map((settlement) => settlement.id);
    const [paymentExecutions, settlementArchiveFiles, projectProxyPayments, contractProxyExecutionPaidCents] = await Promise.all([
      paymentIds.length
        ? this.prisma.paymentExecution.findMany({
            where: { paymentRequestId: { in: paymentIds } }
          })
        : Promise.resolve([]),
      settlementIds.length
        ? this.prisma.settlementArchiveFile.findMany({
            where: { settlementId: { in: settlementIds } },
            orderBy: { createdAt: "desc" }
          })
        : Promise.resolve([]),
      this.findProjectProxyPaymentsForContract(contract.id, settlementIds),
      typeof (this.prisma as unknown as { contractProxyExecution?: { findMany?: unknown } })
        .contractProxyExecution?.findMany === "function" &&
      typeof this.prisma.settlement?.findMany === "function"
        ? contractProxyPaidForContract(
            this.prisma as unknown as Prisma.TransactionClient,
            contract.id
          )
        : Promise.resolve(0n)
    ]);
    const executionIds = paymentExecutions
      .map((execution) => (execution as { id?: string }).id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    const [paymentExecutionRefunds, paymentExecutionCorrections] = await Promise.all([
      executionIds.length &&
      typeof (this.prisma as unknown as {
        paymentExecutionRefund?: { findMany?: unknown };
      }).paymentExecutionRefund?.findMany === "function"
        ? this.prisma.paymentExecutionRefund.findMany({
            where: {
              paymentExecutionId: { in: executionIds },
              executionType: "payment_execution"
            },
            select: {
              paymentExecutionId: true,
              paymentRequestId: true,
              amountCents: true
            }
          })
        : Promise.resolve([]),
      executionIds.length &&
      typeof (this.prisma as unknown as {
        paymentExecutionCorrection?: { findMany?: unknown };
      }).paymentExecutionCorrection?.findMany === "function"
        ? this.prisma.paymentExecutionCorrection.findMany({
            where: {
              paymentExecutionId: { in: executionIds },
              status: "confirmed"
            },
            select: {
              paymentExecutionId: true,
              paymentRequestId: true,
              amountDeltaCents: true
            }
          })
        : Promise.resolve([])
    ]);
    const historicalBalance = await this.confirmedHistoricalBalanceForContract(contract.id);
    const canReadSignedSettlements =
      !actorUserId ||
      hasSensitiveLedgerReadRole("settlement", roleKeys) ||
      roleKeys.some(
        (role) =>
          role !== "super_admin" &&
          ((CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS as readonly string[]).includes(role) ||
            (CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS as readonly string[]).includes(role))
      );
    const confirmedSignedSettlements =
      canReadSignedSettlements &&
      typeof (this.prisma as unknown as {
        signedContractSettlement?: { findMany?: unknown };
      }).signedContractSettlement?.findMany === "function"
        ? await this.prisma.signedContractSettlement.findMany({
            where: { projectId: contract.projectId, contractId: contract.id, state: "confirmed" },
            orderBy: [{ reviewedAt: "asc" }, { createdAt: "asc" }],
            select: {
              id: true,
              number: true,
              amountYuan: true,
              settlementCategory: true,
              grossAmountYuan: true,
              deductionAmountYuan: true,
              retentionWithheldYuan: true,
              retentionReleasedYuan: true,
              payableAmountYuan: true,
              confirmationNo: true,
              reviewedAt: true,
              createdAt: true,
              updatedAt: true
            }
          })
        : [];
    const draftLifecycle = lifecycleByVersion.get(version.id) ??
      (await this.contractDraftLifecycleByVersion([version], this.prisma, inconsistentDirectEndings)).get(version.id);
    if (!draftLifecycle) {
      throw new NotFoundException("未找到合同版本生命周期，请刷新合同台账后重试");
    }
    const readOnlyHistory = endedHistoryRead || (
      version.status === "abandoned" &&
      version.changeType === "historical_takeover" &&
      draftLifecycle.lifecycleKind === "formal_record"
    );
    if (
      actorUserId &&
      (draftLifecycle.contractLifecycleStage === "unsubmitted_draft" ||
        draftLifecycle.contractLifecycleStage === "returned_editable") &&
      contract.ownerUserId !== actorUserId &&
      !canReadContractDraftAsDirector(roleKeys)
    ) {
      throw new NotFoundException("未找到合同，请刷新合同台账后重试");
    }
    const currentApprovalReview = readOnlyHistory
      ? emptyCurrentContractApprovalReview()
      : await this.canReviewCurrentApproval(
          "contract_version",
          version.id,
          contract.projectId,
          roleKeys,
          actorUserId,
          actorRoles.roleScopes,
          this.prisma,
          version
        );
    const isSuperAdminActor =
      Boolean(actorRoles.roleScopes?.globalRoleKeys.includes("super_admin")) ||
      Boolean(actorRoles.roleScopes?.projectRoleKeys.includes("super_admin"));
    const isDraftVersion =
      version.status === "draft" ||
      draftLifecycle.contractLifecycleStage === "unsubmitted_draft" ||
      draftLifecycle.contractLifecycleStage === "returned_editable";
    const hasActiveContractDelegation =
      !readOnlyHistory &&
      !isDraftVersion &&
      !contract.voidedAt &&
      !isSuperAdminActor &&
      Boolean(
        actorUserId &&
          latestApprovalInstance &&
          (await hasActiveContractVersionDelegation(
            this.prisma,
            latestApprovalInstance,
            contract.projectId,
            actorUserId
          ))
      );
    const hasApprovalActionHistory =
      !isDraftVersion &&
      !contract.voidedAt &&
      !isSuperAdminActor &&
      Boolean(
        actorUserId &&
          latestApprovalInstance &&
          typeof this.prisma.approvalActionLog?.findFirst === "function" &&
          (await this.prisma.approvalActionLog.findFirst({
            where: {
              approvalInstanceId: latestApprovalInstance.id,
              OR: [{ actorUserId }, { representedUserId: actorUserId }],
              action: {
                in: [
                  "approve",
                  "reject",
                  "reject_previous",
                  "return_to_previous",
                  "return_to_applicant",
                  "transfer",
                  "delegate"
                ]
              }
            },
            select: { id: true }
          }))
      );
    const hasRelatedNonDraftPaymentAccess =
      !isDraftVersion &&
      version.status === "effective" &&
      !contract.voidedAt &&
      !isSuperAdminActor &&
      Boolean(
        actorUserId &&
          allPaymentRequests.some(
            (payment) =>
              payment.status !== "draft" &&
              (Boolean(allowedPaymentIds?.has(payment.id)) ||
                Boolean(payment.paymentPlanId && allowedPaymentPlanIds?.has(payment.paymentPlanId)))
          )
      );
    const isDynamicContractFileReader = Boolean(
      actorUserId &&
        !contract.voidedAt &&
        !isSuperAdminActor &&
        (contract.ownerUserId === actorUserId ||
          (!isDraftVersion &&
            (currentApprovalReview.access.canAct ||
              latestApprovalInstance?.applicantUserId === actorUserId ||
              hasApprovalActionHistory ||
              hasActiveContractDelegation ||
              hasRelatedNonDraftPaymentAccess)))
    );
    const hasScopedTypeApprovalRole = Boolean(
      actorUserId &&
        !isDraftVersion &&
        !contract.voidedAt &&
        project?.isActive !== false &&
        hasScopedContractApprovalFileRole(contract.contractTypeKey, actorRoles.roleScopes)
    );
    let hasFullLedgerVisibility = true;
    if (actorUserId && !currentApprovalReview.access.canAct && !isDynamicContractFileReader) {
      const participantIds = await this.contractParticipantIds([contract], versions, new Map([[contract.projectId, roleKeys]]), actorUserId);
      hasFullLedgerVisibility =
        this.resolveLedgerVisibility(roleKeys, contract, actorUserId, participantIds) === "full";
      if (!hasFullLedgerVisibility) throw new NotFoundException("未找到合同，请刷新合同台账后重试");
    }
    const canReadArchiveOrFormalByAcl =
      !actorUserId || !this.ledgerRoleResolutionAvailable()
        ? true
        : isDraftVersion
          ? (!contract.voidedAt && !isSuperAdminActor && contract.ownerUserId === actorUserId) ||
            canReadContractDraftAsDirector(roleKeys)
          : roleKeys.some((role) => CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES.has(role)) ||
            hasScopedTypeApprovalRole ||
            isDynamicContractFileReader;
    const resolvedContractArchiveFiles = contractArchiveFiles.map((item) => {
      const isConfirmed = item.status === "confirmed" || Boolean(item.confirmedAt);
      const canDownload = isConfirmed && canReadArchiveOrFormalByAcl;
      return {
        ...item,
        canDownload,
        disabledReason: !isConfirmed
          ? "归档确认后开放下载"
          : !canReadArchiveOrFormalByAcl
            ? "当前角色无归档原件下载权限"
            : null
      };
    });
    const resolvedFormalFiles = signingFacts.formalFiles.map((item) => {
      const isActive = item.status === "active";
      const canDownload =
        isActive &&
        (!actorUserId ||
          !this.ledgerRoleResolutionAvailable() ||
          canReadArchiveOrFormalByAcl ||
          item.uploadedByUserId === actorUserId ||
          item.confirmedByUserId === actorUserId ||
          signingFacts.sealTask?.handlerUserId === actorUserId);
      return {
        ...item,
        canDownload,
        disabledReason: !isActive
          ? "该正式文件已失效，暂不能下载"
          : !canDownload
            ? "当前角色无权下载该正式签署文件"
            : null
      };
    });
    const canReadVersionFiles =
      !actorUserId || !this.ledgerRoleResolutionAvailable()
        ? true
        : draftLifecycle.contractLifecycleStage === "deleting"
          ? false
          : isDraftVersion
            ? contract.ownerUserId === actorUserId || canReadContractDraftAsDirector(roleKeys)
            : readOnlyHistory
              ? contractInReadScope && this.getContractVisibilityLevel(roleKeys) === "full"
              : contractInReadScope
                ? currentApprovalReview.access.canAct ||
                  isDynamicContractFileReader ||
                  hasScopedTypeApprovalRole ||
                  hasFullLedgerVisibility
                : currentApprovalReview.access.canAct || isDynamicContractFileReader;
    const candidateReviewApprovalContext =
      currentApprovalReview.access.canReview &&
      version.updatedAt instanceof Date &&
      currentApprovalReview.approval?.updatedAt instanceof Date
        ? {
            expectedContractUpdatedAt: version.updatedAt.toISOString(),
            expectedApprovalInstanceId: currentApprovalReview.approval.id,
            expectedNodeIndex: currentApprovalReview.approval.currentNodeIndex,
            expectedApprovalUpdatedAt:
              currentApprovalReview.approval.updatedAt.toISOString(),
            ...(currentApprovalReview.approval.expectedParallelApprovalEpoch
              ? { expectedParallelApprovalEpoch: currentApprovalReview.approval.expectedParallelApprovalEpoch }
              : {})
          }
        : null;
    const currentApprovalWithdrawal = readOnlyHistory
      ? null
      : await this.currentApprovalWithdrawal(
          "contract_version",
          version.id,
          actorUserId
        );
    const withdrawApprovalContext =
      version.status === "in_approval" &&
      version.updatedAt instanceof Date &&
      currentApprovalWithdrawal?.updatedAt instanceof Date
        ? {
            expectedContractUpdatedAt: version.updatedAt.toISOString(),
            expectedApprovalInstanceId: currentApprovalWithdrawal.id,
            expectedNodeIndex: currentApprovalWithdrawal.currentNodeIndex,
            expectedApprovalUpdatedAt:
              currentApprovalWithdrawal.updatedAt.toISOString()
          }
        : null;
    const approvalReviewAccess = candidateReviewApprovalContext
      ? currentApprovalReview.access
      : { ...currentApprovalReview.access, canReview: false };
    const activeFinal = signingFacts.formalFiles.find((item) =>
      item.purpose === "mutually_signed_final" && item.status === "active"
    ) ?? null;
    const governedFinalAccess = readOnlyHistory
      ? { canUpload: false, canConfirm: false, canSelfConfirm: false }
      : await this.governedFinalAccess(
          actorUserId,
          contract.projectId,
          signingFacts.sealTask,
          activeFinal
        );
    const canReportSigningMaterialChange = readOnlyHistory
      ? false
      : await this.canReportSigningMaterialChange(
          actorUserId,
          signingFacts.sealTask
        );
    const ownerRiskClient = this.prisma as unknown as {
      projectOwnerContract?: { findMany?: unknown };
      contract?: { findMany?: unknown };
      contractVersion?: { findMany?: unknown };
    };
    const ownerContractRisk =
      !readOnlyHistory &&
      typeof ownerRiskClient.projectOwnerContract?.findMany === "function" &&
      typeof ownerRiskClient.contract?.findMany === "function" &&
      typeof ownerRiskClient.contractVersion?.findMany === "function"
        ? await loadContractOwnerRisk(this.prisma, contract.projectId)
        : null;

    const lifecycleReadOnly = readOnlyHistory || version.id !== versions[0]?.id;
    const externalLifecycle = !lifecycleReadOnly && !directPending && version.numericProtocolVersion === 2
      && (version.signingSubjectType === "affiliate" || version.signingSubjectType === "upward")
      && ["approved_pending_seal", "seal_approved_pending_archive", "effective"].includes(version.status);
    const v2Lifecycle = externalLifecycle
      ? await this.prisma.$transaction(tx => readContractV2LifecycleContext(tx, contract, version, actorUserId, lifecycleReadOnly))
      : await readContractV2LifecycleContext(this.prisma, contract, version, actorUserId, lifecycleReadOnly);
    const canReadUpwardReference = actorUserId && this.projectVisibility && contractInReadScope
      && (contract.ownerUserId === actorUserId || hasSensitiveLedgerReadRole("settlement", roleKeys));
    const upwardReference = canReadUpwardReference && version.numericProtocolVersion === 2
      && version.signingSubjectType === "upward" && version.status === "effective"
      ? await this.readUpwardOperatingReference(contract.id, version.id, contract.projectId, actorUserId)
      : null;
    const directDisplay = directPending ? this.directPendingDisplay(version.status) : null;
    const displayStatus =
      !directPending &&
      version.numericProtocolVersion === 2 &&
      v2Lifecycle?.status === "ready" &&
      v2Lifecycle.state === "pending_archive_confirm"
        ? "pending_archive_confirm"
        : version.status;
    const status = directDisplay ? { label: directDisplay.label, tone: "default" as const } : this.statusView(displayStatus);
    const pendingLegacyForm = isPendingLegacyContractCutover(version, latestApprovalInstance) &&
      Boolean(contract.code?.trim()) && historicalApprovedInstances.filter(item => item.businessId === version.id && item.status === "in_progress").length === 1;
    const pendingApprovalForm = pendingLegacyForm || contractPendingApprovalSnapshot(version, latestApprovalInstance);
    const approvedApprovalForm = latestApprovalInstance?.status === "approved" &&
      canUseCurrentContractApprovalForm(version.status);
    const approvalParticipant = !readOnlyHistory && actorUserId && latestApprovalInstance &&
      (pendingApprovalForm
        ? latestApprovalInstance.applicantUserId === actorUserId ||
          pendingContractApprovalFormHasReaderRole(latestApprovalInstance.frozenNodes, actorRoles.roleScopes, actorUserId) ||
          hasActiveContractDelegation
        : approvedApprovalForm && (latestApprovalInstance.applicantUserId === actorUserId ||
          hasScopedTypeApprovalRole ||
          hasRelatedNonDraftPaymentAccess ||
          await this.prisma.approvalActionLog?.findFirst({
            where: {
              approvalInstanceId: latestApprovalInstance.id,
              OR: [{ actorUserId }, { representedUserId: actorUserId }],
              action: "approve"
            },
            select: { id: true }
          })));
    const currentApproval = historicalApprovedInstances.find(
      (item) => item.businessId === version.id && item.status === "in_progress"
    );
    const currentApprovalNodes = Array.isArray(currentApproval?.frozenNodes)
      ? currentApproval.frozenNodes
      : [];
    const legacyParallelCutover = version.numericProtocolVersion === 1 && isLegacyContractParallelRound(currentApprovalNodes);
    const availableActions = readOnlyHistory
      ? []
      : this.contractActions(
      version.status,
      roleKeys,
      approvalReviewAccess,
      resolvedContractArchiveFiles,
      {
        actorUserId,
        ownerUserId: contract.ownerUserId,
        contractTypeKey: contract.contractTypeKey,
        governed: version.contractGovernanceVersion === 1,
        sealTask: signingFacts.sealTask,
        activeFinal,
        approvalFormAvailable: Boolean(pendingApprovalForm || approvedApprovalForm),
        pendingApprovalForm: Boolean(pendingApprovalForm),
        approvalParticipant: Boolean(approvalParticipant),
        canUploadGovernedFinal: governedFinalAccess.canUpload,
        canConfirmGovernedFinal: governedFinalAccess.canConfirm,
        canSelfConfirmGovernedFinal: governedFinalAccess.canSelfConfirm,
        canReportSigningMaterialChange,
        genericDraftActionsAllowed: Boolean(draftLifecycle.expectedAction),
        numericProtocolVersion: version.numericProtocolVersion,
        legacyParallelCutover,
        withdrawApprovalContext
      }
    );

    if (version.numericProtocolVersion === 2) {
      const legacySigningKeys = new Set(["approve_seal", "complete_seal", "upload_archive", "upload_final_contract", "confirm_archive", "confirm_final_contract", "return_final_contract", "report_signing_material_change", "generate_pdf_archive"]);
      for (let index = availableActions.length - 1; index >= 0; index -= 1) if (legacySigningKeys.has(availableActions[index].key)) availableActions.splice(index, 1);
      if (v2Lifecycle?.status === "ready" && v2Lifecycle.state !== "archived") {
        if (v2Lifecycle.state === "pending_seal") {
          availableActions.unshift(detailAction({ key: v2Lifecycle.sealAction.key, label: "确认已盖章", kind: "primary", roleKeys, skipRoleCheck: true, enabled: v2Lifecycle.sealAction.enabled && v2Lifecycle.webWriteReleased, disabledReason: v2Lifecycle.sealAction.reason ?? "当前合同办理资料或权限已变化", requiresFile: false }));
        } else if (v2Lifecycle.state === "pending_archive_confirm") {
          if (v2Lifecycle.returnArchiveAction) {
            availableActions.unshift(detailAction({ key: v2Lifecycle.returnArchiveAction.key, label: "退回补正", kind: "danger", roleKeys, skipRoleCheck: true, enabled: v2Lifecycle.returnArchiveAction.enabled && v2Lifecycle.webWriteReleased, disabledReason: v2Lifecycle.returnArchiveAction.reason ?? "当前不处于待主管确认归档阶段", requiresComment: true }));
          }
          if (v2Lifecycle.confirmArchiveAction) {
            availableActions.unshift(detailAction({ key: v2Lifecycle.confirmArchiveAction.key, label: "确认归档并生效", kind: "primary", roleKeys, skipRoleCheck: true, enabled: v2Lifecycle.confirmArchiveAction.enabled && v2Lifecycle.webWriteReleased, disabledReason: v2Lifecycle.confirmArchiveAction.reason ?? "当前不处于待主管确认归档阶段" }));
          }
        } else if (v2Lifecycle.archiveMode === "submit_for_director_confirm" && v2Lifecycle.submitArchiveAction) {
          availableActions.unshift(detailAction({ key: v2Lifecycle.submitArchiveAction.key, label: "提交双方签章原件待主管确认", kind: "primary", roleKeys, skipRoleCheck: true, enabled: v2Lifecycle.submitArchiveAction.enabled && v2Lifecycle.webWriteReleased, disabledReason: v2Lifecycle.submitArchiveAction.reason ?? "当前合同办理资料或权限已变化", requiresFile: true }));
        } else {
          availableActions.unshift(detailAction({ key: v2Lifecycle.archiveAction.key, label: "归档双方签章原件", kind: "primary", roleKeys, skipRoleCheck: true, enabled: v2Lifecycle.archiveAction.enabled && v2Lifecycle.webWriteReleased, disabledReason: v2Lifecycle.archiveAction.reason ?? "当前合同办理资料或权限已变化", requiresFile: true }));
        }
      }
    }

    if (
      !readOnlyHistory &&
      draftLifecycle.expectedAction &&
      actorUserId &&
      actorUserId === contract.ownerUserId
    ) {
      availableActions.push(detailAction({
        key: draftLifecycle.expectedAction,
        label: draftLifecycle.expectedAction === "delete_pristine_draft"
          ? "删除草稿"
          : "放弃申请",
        kind: "danger",
        roleKeys,
        skipRoleCheck: true,
        enabled: true,
        requiresComment:
          draftLifecycle.expectedAction === "abandon_application"
      }));
    }

    const enabledReviewActions = availableActions.filter(
      (action) => action.key === "review_approval" && action.enabled
    );
    const reviewApprovalContext =
      candidateReviewApprovalContext && enabledReviewActions.length === 1
        ? candidateReviewApprovalContext
        : null;

    const directNumbers = directPending ? await directPendingNumbers(this.prisma, [version]) : null;
    const contractCode = directNumbers ? directPendingNumberLabel(directNumbers.get(version.id)) : contract.code ?? contract.temporaryCode ?? contract.id;
    const latestSettlement = settlements.at(-1);
    const draftIncludesSelfUncapped =
      version.status === "draft" &&
      version.signingSubjectType !== "upward" &&
      !isHistoricalUpwardDraft(version.draftData) &&
      (version.amountLimitType === "unlimited" || version.amountLimitType === "uncapped");
    const ownerContractRiskReadModel = ownerContractRisk
      ? {
          status: ownerContractRisk.status,
          ownerContractAmountCents:
            ownerContractRisk.ownerContractAmountCents.toString(),
          downstreamContractAmountCents:
            ownerContractRisk.downstreamContractAmountCents.toString(),
          excessAmountCents: ownerContractRisk.excessAmountCents.toString(),
          message: formatContractOwnerRiskMessage(
            draftIncludesSelfUncapped
              ? {
                  ...ownerContractRisk,
                  uncappedDownstreamContractCount:
                    (ownerContractRisk.uncappedDownstreamContractCount ?? 0) + 1
                }
              : ownerContractRisk
          ),
          requiresExplicitConfirmation: Boolean(
            (ownerContractRisk.status === "missing_owner_contract" ||
              ownerContractRisk.status === "exceeds_owner_contract") &&
            currentApproval &&
            (legacyParallelCutover
              ? reviewApprovalContext?.expectedNodeIndex
              : currentApproval.currentNodeIndex) === currentApprovalNodes.length - 1 &&
            availableActions.some(
              (action) => action.key === "review_approval" && action.enabled
            )
          )
        } satisfies NonNullable<ContractDetailReadModel["ownerContractRisk"]>
      : null;
    const signingMaterialChangeContext =
      signingFacts.sealTask &&
      availableActions.some(
        (action) => action.key === "report_signing_material_change" && action.enabled
      )
        ? {
            expectedRevision: version.draftRevision,
            expectedSealTaskId: signingFacts.sealTask.id,
            expectedStatus: version.status as ContractSigningMaterialChangeStatus
          }
        : null;
    const entryReceipts = await this.prisma.contractDraftSubmissionRequest.findMany({
      where: { contractVersionId: version.id },
      orderBy: { createdAt: "asc" },
      select: { approvalInstanceId: true, responseSnapshot: true }
    });
    const businessEntrySubmissions = entryReceipts.flatMap((receipt) => {
      const response = receipt.responseSnapshot;
      if (!response || typeof response !== "object" || Array.isArray(response)) return [];
      const billSnapshots = Array.isArray(response.billEntrySnapshots) ? response.billEntrySnapshots : [];
      const partySnapshots = Array.isArray(response.partyEntrySnapshots) ? response.partyEntrySnapshots : [];
      const paymentStageSnapshots = Array.isArray(response.paymentStageEntrySnapshots) ? response.paymentStageEntrySnapshots : [];
      return [response.businessEntrySnapshot, response.templateEntrySnapshot, ...billSnapshots,
        response.commercialEntrySnapshot, ...partySnapshots, response.paymentTermsEntrySnapshot, ...paymentStageSnapshots].flatMap((snapshot) => {
        if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return [];
        return [{
        approvalInstanceId: receipt.approvalInstanceId,
        snapshot: snapshot as unknown as NonNullable<ContractDetailReadModel["businessEntrySubmissions"]>[number]["snapshot"]
        }];
      });
    });
    const executionVoucherViews = await Promise.all(paymentExecutions.map(async row=>({...row,voucherFileId:await paymentExecutionVoucherFileId(this.prisma,row)})));
    const effectiveFacts = version.id === effectiveDefault?.id && version.status === "effective" && !readOnlyHistory
      ? await this.effectiveFacts?.readEffectiveContractFacts(version.id, contract.projectId, contract.id)
      : undefined;
    const effectiveAmount = effectiveFacts?.amount?.effectiveAmountYuan;
    const currentTax = effectiveFacts?.tax ?? version;
    const precisionDraft = version.numericProtocolVersion === 2 && version.status === "draft";
    const directEnded = directPending && draftLifecycle.contractLifecycleStage === "ended_retained";
    const convertedTempAdvances = precisionDraft || directEnded
      ? []
      : await loadConvertedTemporaryAdvancesForContractDetail(this.prisma, contract.id);
    const contractInvoiceSummary =
      !precisionDraft && !directEnded && canReadSignedSettlements
        ? (
            await summarizeContractInvoiceReceiptsByContractIds(this.prisma, [contract.id], {
              sourceBusinessIdsByContractId: new Map([
                [contract.id, [contract.id, ...settlementIds, ...paymentIds, ...executionIds]]
              ])
            })
          ).get(contract.id)
        : undefined;
    const effectiveLegacySystemSettlements = settlements.filter(
      (settlement) =>
        settlement.sourceType !== "historical_takeover" &&
        !settlement.sourceTakeoverId &&
        this.isEffectiveSettlementStatus(settlement.status)
    );
    const legacyAdvanceDeductions =
      !precisionDraft && !directEnded
        ? await loadLegacySettlementAdvanceDeductions(
            this.prisma,
            effectiveLegacySystemSettlements,
            historicalBalance
              ? {
                  takeoverId: historicalBalance.takeoverId,
                  takeoverLevel: historicalBalance.takeoverLevel,
                  historicalAdvancePaidCents: historicalBalance.advancePaidCents,
                  historicalAdvanceDeductedCents: historicalBalance.advanceDeductedCents
                }
              : null
          )
        : { totalDeductedCents: 0n, bySettlementId: new Map<string, bigint>() };
    const isUnlimitedVersion =
      version.amountLimitType === "unlimited" ||
      version.amountLimitType === "uncapped";
    const fallbackSimpleFormAmountYuan =
      version.numericProtocolVersion === 2 && version.amountYuan == null
        ? this.readSimpleFormAmountYuan(version.draftData)
        : null;
    const resolvedContractAmountCents: bigint | null = isUnlimitedVersion
      ? null
      : version.numericProtocolVersion === 2
        ? version.amountYuan != null
          ? this.decimalYuanToCents(version.amountYuan)
          : fallbackSimpleFormAmountYuan !== null
            ? this.decimalYuanToCents(new Prisma.Decimal(fallbackSimpleFormAmountYuan))
            : version.amountCents > 0n
              ? version.amountCents
              : null
        : version.amountCents;
    const financialReadModel = precisionDraft || directEnded ? {
      summary: [], settlementRows: [], paymentRows: [],
      calculationNote: directEnded
        ? "合同资料已结束并保留，财务余额不适用。"
        : "合同草稿尚未生效，财务余额不适用；请进入合同草稿工作台查看并保存精确金额。"
    } : this.settlementPayment(resolvedContractAmountCents, settlements, settlementArchiveFiles,
      paymentRequests, executionVoucherViews, projectProxyPayments, historicalBalance, effectiveAmount, convertedTempAdvances, {
        projectId: contract.projectId,
        contractCode,
        signedSettlements: confirmedSignedSettlements,
        paymentExecutionRefunds,
        paymentExecutionCorrections,
        invoicedTotalCents: contractInvoiceSummary?.totalInvoicedCents,
        legacyAdvanceDeductedBySettlementId: legacyAdvanceDeductions.bySettlementId,
        legacyAdvanceDeductedTotalCents: legacyAdvanceDeductions.totalDeductedCents,
        contractProxyExecutionPaidCents
      });
    if (!precisionDraft && !directEnded && actorUserId && (!hasSensitiveLedgerReadRole("settlement", roleKeys) || !hasSensitiveLedgerReadRole("payment_request", roleKeys))) {
      financialReadModel.summary = [];
      financialReadModel.calculationNote = "仅展示本人发起或参与的结算及付款记录；因资料权限范围有限，不展示汇总余额，请由有权岗位核对。";
      delete financialReadModel.paidTotalCents;
      delete financialReadModel.settledTotalCents;
      delete financialReadModel.invoicedTotalCents;
    }
    const richBody = readRichBodyDocument(version.draftData);
    let richBodyLifecycle: ContractDetailReadModel["richBodyLifecycle"];
    let richBodyDocument: ContractDetailReadModel["richBodyDocument"];
    let simpleDetail: SimpleWorkbenchDetail = {
      canEditInSimpleWorkbench: Boolean(actorUserId && contract.ownerUserId === actorUserId &&
        draftLifecycle.capabilities.canEdit && isSimpleWorkbenchEditable(contract, version) && canPerform("contract.create", roleKeys))
    };
    if ((simpleWorkbench || richBody) && actorUserId) {
      try {
        await this.assertCanReadVersionFile(this.prisma, version.id, actorUserId);
        const data = await readSimpleWorkbenchData(this.prisma, contract, version);
        simpleDetail = {
          simpleForm: data.form, notionBill: data.notionBill, qualificationFiles: data.qualificationFiles,
          counterpartyScans: data.counterpartyScans,
          canEditInSimpleWorkbench: Boolean(this.projectVisibility &&
            await canEditSimpleWorkbench(this.prisma, this.projectVisibility, contract, version, actorUserId)),
          ...(data.richBody ? { richBody: { ...data.richBody, pdfDownloadUrl: `/contract-drafts/${version.id}/rich-body/pdf` } } : {})
        };
        if (richBody?.pdfFileId && richBody.pdfFileName) {
          richBodyDocument = { title: richBody.title, revision: richBody.revision, pdfFileName: richBody.pdfFileName };
        }
        const snapshot = recordValue(version.readinessSnapshot);
        if (snapshot.bodySource === "rich_html_pdf" && Array.isArray(snapshot.counterpartySignedFiles)) {
          richBodyLifecycle = { status: version.status, counterpartySignedFiles: snapshot.counterpartySignedFiles.flatMap(value => {
            const { fileId, originalName } = recordValue(value);
            return typeof fileId === "string" && typeof originalName === "string" ? [{ fileId, originalName }] : [];
          }) };
        }
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    const detailTakeover =
      contract.source === "historical_takeover" && historicalBalance
        ? { takeoverStatus: "confirmed", historicalBalanceConfirmedAt: new Date() }
        : undefined;
    const canCreatePayment =
      !readOnlyHistory &&
      !directPending &&
      canPerform("payment.create", roleKeys) &&
      this.isContractPaymentReady(contract, version, detailTakeover);

    const ownerUser =
      contract.ownerUserId && typeof this.prisma.user?.findUnique === "function"
        ? await this.prisma.user.findUnique({
            where: { id: contract.ownerUserId },
            select: { name: true }
          })
        : null;
    const timelineSubmitter = approvalTimeline.find((entry) =>
      ["submit", "resubmit"].includes(entry.action)
    );
    const contractApplicantName =
      (typeof ownerUser?.name === "string" && ownerUser.name.trim()
        ? ownerUser.name.trim()
        : null) ??
      (timelineSubmitter?.actorName?.trim() || null);
    const NOT_CURRENT_APPROVER_REASON = "当前用户不是当前审批节点处理人";
    const filteredDisabledReasons = disabledActionReasons(availableActions).filter(
      (reason) => !reason.includes(NOT_CURRENT_APPROVER_REASON)
    );
    const normalizedSettlementMode = isContractSettlementMode(version.settlementMode)
      ? version.settlementMode
      : null;

    const typeCorrectionContext =
      !readOnlyHistory && !directPending && actorUserId
        ? await (this.typeCorrection
            ? this.typeCorrection.evaluateEffectiveTypeCorrectionContext({
                actorUserId,
                actorGlobalRoleKeys: actorRoles.roleScopes?.globalRoleKeys,
                contract,
                version,
                projectIsActive: project?.isActive ?? null
              })
            : evaluateEffectiveTypeCorrectionContext(this.prisma, {
                actorUserId,
                actorGlobalRoleKeys: actorRoles.roleScopes?.globalRoleKeys,
                contract,
                version,
                projectIsActive: project?.isActive ?? null
              }))
        : null;

    let directPaymentCostReminder: ContractDetailReadModel["directPaymentCostReminder"] = null;
    if (
      !readOnlyHistory &&
      !directPending &&
      !precisionDraft &&
      !directEnded &&
      isDirectPaymentCostReminderCandidate(contract, version)
    ) {
      const canRegisterWorkCompletion = await this.canRegisterWorkCompletionForContract(
        actorUserId,
        contract,
        version,
        project?.isActive ?? null,
        roleKeys,
        actorRoles.roleScopes
      );
      const canViewDirectPaymentReminder =
        !actorUserId ||
        hasSensitiveLedgerReadRole("payment_request", roleKeys) ||
        canRegisterWorkCompletion;
      if (canViewDirectPaymentReminder) {
        let reminderExecutions = paymentExecutions;
        let reminderRefunds = paymentExecutionRefunds;
        let reminderCorrections = paymentExecutionCorrections;
        if (allPaymentRequests.length > paymentRequests.length) {
          const loadedPaymentIdSet = new Set(paymentIds);
          const missingPaymentIds = allPaymentRequests
            .map((row) => row.id)
            .filter((id) => !loadedPaymentIdSet.has(id));
          if (
            missingPaymentIds.length > 0 &&
            typeof this.prisma.paymentExecution?.findMany === "function"
          ) {
            const extraExecutions = await this.prisma.paymentExecution.findMany({
              where: { paymentRequestId: { in: missingPaymentIds } }
            });
            const extraExecutionIds = extraExecutions
              .map((row) => (row as { id?: string }).id)
              .filter((id): id is string => typeof id === "string" && id.length > 0);
            const [extraRefunds, extraCorrections] = await Promise.all([
              extraExecutionIds.length &&
              typeof (this.prisma as unknown as {
                paymentExecutionRefund?: { findMany?: unknown };
              }).paymentExecutionRefund?.findMany === "function"
                ? this.prisma.paymentExecutionRefund.findMany({
                    where: {
                      paymentExecutionId: { in: extraExecutionIds },
                      executionType: "payment_execution"
                    },
                    select: {
                      paymentExecutionId: true,
                      paymentRequestId: true,
                      amountCents: true
                    }
                  })
                : Promise.resolve([]),
              extraExecutionIds.length &&
              typeof (this.prisma as unknown as {
                paymentExecutionCorrection?: { findMany?: unknown };
              }).paymentExecutionCorrection?.findMany === "function"
                ? this.prisma.paymentExecutionCorrection.findMany({
                    where: {
                      paymentExecutionId: { in: extraExecutionIds },
                      status: "confirmed"
                    },
                    select: {
                      paymentExecutionId: true,
                      paymentRequestId: true,
                      amountDeltaCents: true
                    }
                  })
                : Promise.resolve([])
            ]);
            reminderExecutions = [...paymentExecutions, ...extraExecutions];
            reminderRefunds = [...paymentExecutionRefunds, ...extraRefunds];
            reminderCorrections = [...paymentExecutionCorrections, ...extraCorrections];
          }
        }
        const contractVersionIds = [...new Set(versions.map((item) => item.id))];
        const confirmedWorkCompletions =
          contractVersionIds.length > 0 &&
          typeof (this.prisma as unknown as {
            contractWorkCompletion?: { findMany?: unknown };
          }).contractWorkCompletion?.findMany === "function"
            ? await this.prisma.contractWorkCompletion.findMany({
                where: {
                  contractVersionId: { in: contractVersionIds },
                  status: "confirmed"
                },
                select: { amountYuan: true }
              })
            : [];
        const postTakeoverPaidCents = computePostTakeoverNetPaidCents({
          paymentRequests: allPaymentRequests,
          paymentExecutions: reminderExecutions,
          paymentExecutionRefunds: reminderRefunds,
          paymentExecutionCorrections: reminderCorrections,
          convertedTempAdvances
        });
        const confirmedWorkCompletionCents = sumConfirmedWorkCompletionCents(
          confirmedWorkCompletions
        );
        directPaymentCostReminder = buildDirectPaymentUnconfirmedCostReminder({
          source: contract.source,
          postTakeoverPaidCents,
          confirmedWorkCompletionCents,
          canRegisterWorkCompletion
        });
      }
    }

    return {
      businessEntrySubmissions,
      id: directPending ? contract.id : contractCode,
      contractId: contract.id,
      projectId: contract.projectId,
      contractTypeKey: contract.contractTypeKey ?? null,
      settlementMode: normalizedSettlementMode,
      typeCorrectionContext,
      directPaymentCostReminder,
      counterpartyName: contract.counterparty,
      applicantName: contractApplicantName,
      canCreatePayment,
      contractVersionId: version.id,
      title: `${contractCode} · ${contract.name}`,
      meta: [
        { label: "当前状态", value: status.label, tone: status.tone },
        { label: "当前版本", value: `合同 v${version.versionNo}` },
        { label: "合同分类", value: CONTRACT_RELATIONSHIP_LABELS[upwardReference ? "upward" : downstreamContractRelationship(version)] },
        { label: "付款条款", value: terms ? `v${terms.versionNo} ${this.termsStatusLabel(terms.status)}` : "未填写付款约定" },
        { label: "责任部门", value: "合同部" },
        { label: "当前处理人", value: this.currentOwnerLabel(displayStatus) },
        { label: "下一步动作", value: directDisplay?.nextAction ?? this.nextActionLabel(displayStatus), tone: status.tone }
      ],
      baseInfo: [
        { label: "合同编号", value: contractCode },
        { label: "合同名称", value: contract.name },
        { label: "项目", value: project?.name ?? contract.projectId },
        { label: "相对方", value: contract.counterparty },
        ...(upwardReference ? [{ label: "对上内部依据",
          value: `我方公司：${upwardReference.company.name}；施工企业：${upwardReference.enterprise.name}` }] : []),
        { label: "合同金额", value: effectiveFacts?.amount
          ? effectiveAmount == null ? "待确定" : `¥${effectiveAmount.toFixed(4)}`
          : this.formatContractAmount(version, numericProtocol) },
        ...(effectiveFacts?.amount ? [{ label: "原版本合同金额", value: this.formatContractAmount(version, numericProtocol) }] : []),
        {
          label: "发票类型",
          value: this.formatContractInvoiceType(currentTax.invoiceType)
        },
        {
          label: "合同税率",
          value: currentTax.defaultTaxRatePercent == null
            ? "未明确"
            : `${currentTax.defaultTaxRatePercent.toString()}%`
        },
        { label: "创建人", value: contractApplicantName ?? "未记录" }
      ],
      effectivenessSteps: directDisplay?.steps ?? this.effectivenessSteps(displayStatus),
      paymentTermStages: terms ? stages.map((stage) => ({
        id: stage.id,
        version: `v${terms.versionNo}`,
        paymentTermsVersion: `v${terms.versionNo}`,
        status: this.termsStatusLabel(terms.status),
        contractVersion: `合同 v${version.versionNo}`,
        basis: this.basisLabel(stage.basis),
        ratio: this.ratioLabel(stage.ratioBps),
        accountPeriod: `${stage.dueDays}天`,
        triggerEvent: stage.triggerEvent,
        advanceDeductionMode: stage.advanceDeductionMode,
        advanceDeductionRatioBps: stage.advanceDeductionRatioBps,
        advanceDeductionStartRatioBps: stage.advanceDeductionStartRatioBps
      })) : [],
      settlementBlockMessage: this.settlementBlockMessage(
        version.status,
        contract.contractTypeKey,
        version.settlementMode
      ),
      settlementPayment: financialReadModel,
      canReadVersionFiles,
      archiveFiles: resolvedContractArchiveFiles,
      ...simpleDetail,
      ...(richBodyDocument ? { richBodyDocument } : {}),
      ...(richBodyLifecycle ? { richBodyLifecycle } : {}),
      ...(v2Lifecycle ? { v2Lifecycle } : {}),
      formalFiles: resolvedFormalFiles,
      ...(ownerContractRiskReadModel
        ? { ownerContractRisk: ownerContractRiskReadModel }
        : {}),
      sealTask: signingFacts.sealTask,
      signingMaterialChangeContext,
      approvalTimeline,
      availableActions: directPending ? availableActions.map(action => ({ ...action, enabled: false, disabledReason: "已签合同待登记后续办理尚未开放" })) : availableActions,
      availableActionKeys: (directPending ? [] : availableActions)
        .filter((action) => action.enabled)
        .map((action) => action.key),
      reviewApprovalContext,
      withdrawApprovalContext,
      historyReadOnly: readOnlyHistory,
      contractLifecycleStage: draftLifecycle.contractLifecycleStage,
      contractLifecycleCapabilities: directPending ? { ...draftLifecycle.capabilities, canSubmit: false, canPhysicallyDelete: false, canAbandon: version.status === "draft" } : draftLifecycle.capabilities,
      lifecycleKind: draftLifecycle.lifecycleKind,
      lifecycleBlockers: draftLifecycle.blockers,
      draftRevision: version.draftRevision,
      documentContentRevision: directPending ? null : version.documentContentRevision,
      documentContentFingerprint: version.documentContentFingerprint,
      lifecycleUpdatedAt: version.updatedAt?.toISOString() ?? contract.updatedAt?.toISOString() ?? "",
      primaryAction: primaryActionKey(directPending ? [] : availableActions),
      disabledReasons: filteredDisabledReasons,
      chainLinks: [
        { label: "关联合同台账", to: "/contracts" },
        { label: "关联结算", to: latestSettlement ? `/settlements/${latestSettlement.code}` : "/settlements" },
        { label: "归档资料", to: "/archives" },
        { label: "审计日志", to: "/audit" }
      ],
      changeVersions: contractChangeVersionsReadModel(
        versions
          .filter(candidate => !inconsistentDirectEndings.has(candidate.id))
          .map(candidate =>
            candidate.id === version.id && displayStatus !== version.status
              ? { ...candidate, status: displayStatus }
              : candidate
          ),
        historicalApprovedInstances
      )
    };
  }

  private async readUpwardOperatingReference(contractId: string, versionId: string, projectId: string, actorUserId: string) {
    return this.prisma.$transaction(async tx => {
      const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
      if (!actor?.isActive || !(await this.projectVisibility?.visibleProjectIdsInTransaction(tx, actorUserId))?.includes(projectId)) return null;
      const contract = await tx.contract.findUnique({ where: { id: contractId } });
      const version = await tx.contractVersion.findUnique({ where: { id: versionId } });
      if (!contract || contract.projectId !== projectId || contract.voidedAt || version?.contractId !== contract.id
        || version.numericProtocolVersion !== 2 || version.signingSubjectType !== "upward" || version.status !== "effective") return null;
      const { roleKeys } = await this.actorRoles(actorUserId, projectId, tx);
      if (contract.ownerUserId !== actorUserId && !hasSensitiveLedgerReadRole("settlement", roleKeys)) return null;
      const archive = await tx.contractArchiveFile.findFirst({ where: { contractVersionId: version.id,
        archiveProtocolVersion: 2, archiveSource: "generated_approval", status: "confirmed" } });
      return archive ? readQualifiedGeneratedUpwardReference(tx, contract, version, archive) : null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }).catch(error => {
      if (error instanceof ConflictException || error instanceof ServiceUnavailableException) return null;
      throw error;
    });
  }

  private sampleDetail(contractId: string): ContractDetailReadModel & SimpleWorkbenchDetail {
    return {
      canReadVersionFiles: true,
      id: contractId,
      contractVersionId: "contract-version-sample",
      title: "HT-2026-001 · 钢材采购合同",
      meta: [
        { label: "当前状态", value: "待用章", tone: "warning" },
        { label: "当前版本", value: "合同 v1" },
        { label: "付款条款", value: "v1 草拟中" },
        { label: "责任部门", value: "合同部" },
        { label: "当前处理人", value: "合同部成员" },
        { label: "下一步动作", value: "发起用章", tone: "warning" }
      ],
      baseInfo: [
        { label: "合同编号", value: contractId },
        { label: "合同名称", value: "钢材采购合同" },
        { label: "项目", value: "建设项目一期" },
        { label: "相对方", value: "钢材供应商" },
        { label: "合同金额", value: "¥1,280,000.00" },
        { label: "发票类型", value: "增值税专用发票" },
        { label: "合同税率", value: "13%" },
        { label: "创建人", value: "合同部 李工" }
      ],
      effectivenessSteps: [
        { label: "合同审批", status: "已通过", tone: "success" },
        { label: "用章", status: "待处理", tone: "warning" },
        { label: "归档上传", status: "未开始", tone: "default" },
        { label: "主管确认", status: "未开始", tone: "default" },
        { label: "合同生效", status: "阻塞", tone: "danger" }
      ],
      paymentTermStages: [
        {
          id: "current-settlement-payment",
          version: "v1",
          paymentTermsVersion: "v1",
          status: "随合同生效",
          contractVersion: "合同 v1",
          basis: "当期结算",
          ratio: "80%",
          accountPeriod: "30天",
          triggerEvent: "结算归档生效"
        },
        {
          id: "retention-payment",
          version: "v1",
          paymentTermsVersion: "v1",
          status: "随合同生效",
          contractVersion: "合同 v1",
          basis: "质保金",
          ratio: "20%",
          accountPeriod: "365天",
          triggerEvent: "质保期满"
        }
      ],
      settlementBlockMessage:
        "合同尚未生效，暂不可发起结算；结算未生效前不可创建付款申请。",
      settlementPayment: {
        summary: [
          { label: "累计生效结算", value: "¥0.00", tone: "default" },
          { label: "保守可申请余额", value: "¥0.00", tone: "warning" },
          { label: "审批中占用", value: "¥0.00", tone: "warning" },
          { label: "已批待付", value: "¥0.00", tone: "default" },
          { label: "已实付", value: "¥0.00", tone: "default" },
          { label: "最新合同剩余额度", value: "¥1,280,000.00", tone: "primary" }
        ],
        settlementRows: [],
        paymentRows: [],
        calculationNote:
          "当前可申请余额暂按已生效应付金额 - 已实付 - 审批中占用 - 已批待付计算，未纳入账期、质保金、预付款扣回和项目资金池；最新合同剩余额度以当前最新合同金额扣减合同维度累计生效结算，仅作台账提示。"
      },
      archiveFiles: [],
      approvalTimeline: [],
      availableActions: [],
      availableActionKeys: [],
      reviewApprovalContext: null,
      withdrawApprovalContext: null,
      documentContentRevision: 1,
      documentContentFingerprint: null,
      primaryAction: null,
      disabledReasons: [],
      chainLinks: [
        { label: "关联合同台账", to: "/contracts" },
        { label: "关联结算", to: "/settlements/JS-2026-018" },
        { label: "归档资料", to: "/archives" },
        { label: "审计日志", to: "/audit" }
      ]
    };
  }

  private async findProjectProxyPayments(settlementIds: string[]) {
    const projectProxyPaymentClient = (this.prisma as unknown as {
      projectProxyPayment?: {
        findMany: (args: {
          where: { settlementId: { in: string[] }; voidedAt: null };
          select: { settlementId: true; amountCents: true };
        }) => Promise<Array<{ settlementId: string | null; amountCents: bigint }>>;
      };
    }).projectProxyPayment;

    if (!projectProxyPaymentClient) {
      return [];
    }

    return projectProxyPaymentClient.findMany({
      where: { settlementId: { in: settlementIds }, voidedAt: null },
      select: { settlementId: true, amountCents: true }
    });
  }

  private async findProjectProxyPaymentsForContract(
    contractId: string,
    settlementIds: string[]
  ) {
    const projectProxyPaymentClient = (this.prisma as unknown as {
      projectProxyPayment?: {
        findMany: (args: {
          where: {
            voidedAt: null;
            OR: Array<{ contractId: string } | { settlementId: { in: string[] } }>;
          };
          select: { settlementId: true; amountCents: true };
        }) => Promise<Array<{ settlementId: string | null; amountCents: bigint }>>;
      };
    }).projectProxyPayment;

    if (!projectProxyPaymentClient) {
      return [];
    }

    return projectProxyPaymentClient.findMany({
      where: {
        voidedAt: null,
        OR: [
          { contractId },
          ...(settlementIds.length > 0 ? [{ settlementId: { in: settlementIds } }] : [])
        ]
      },
      select: { settlementId: true, amountCents: true }
    });
  }

  private async findContractDueAllocationsForSettlements(settlementIds: string[]) {
    const allocationClient = (this.prisma as unknown as {
      paymentExecutionAllocation?: {
        findMany: (args: {
          where: {
            settlementId: { in: string[] };
            allocationType: { in: string[] };
          };
          select: { settlementId: true; amountCents: true };
        }) => Promise<Array<{ settlementId: string | null; amountCents: bigint }>>;
      };
    }).paymentExecutionAllocation;

    if (!allocationClient || !settlementIds.length) {
      return [];
    }

    return allocationClient.findMany({
      where: {
        settlementId: { in: settlementIds },
        allocationType: { in: ["contract_due_payment", "advance_deduction"] }
      },
      select: { settlementId: true, amountCents: true }
    });
  }

  private settlementPayment(
    contractAmountCents: bigint | null,
    settlements: Array<{
      id: string;
      code: string;
      periodLabel: string;
      status: string;
      amountCents: bigint;
      payableAmountCents: bigint;
      sourceType?: string | null;
      sourceTakeoverId?: string | null;
      updatedAt: Date;
    }>,
    settlementArchiveFiles: Array<{
      settlementId: string;
      status: string;
      confirmedAt: Date | null;
    }>,
    paymentRequests: Array<{
      id: string;
      settlementId: string | null;
      sourceType?: string | null;
      paymentTermsStageId?: string | null;
      code: string;
      status: string;
      requestedAmountCents: bigint;
      approvedAmountCents: bigint | null;
      paidAmountCents: bigint;
      remainingWithdrawnCents?: bigint | null;
      updatedAt: Date;
    }>,
    paymentExecutions: Array<{
      id?: string;
      paymentRequestId: string;
      amountCents: bigint;
      paidAt: Date;
      voucherFileId: string | null;
    }>,
    projectProxyPayments: Array<{
      settlementId: string | null;
      amountCents: bigint;
    }>,
    historicalBalance?: HistoricalContractPaymentBalance,
    effectiveAmount?: Prisma.Decimal | null,
    convertedTempAdvances: readonly ConvertedTemporaryAdvanceContractRecord[] = [],
    detailContext?: {
      projectId?: string;
      contractCode?: string;
      signedSettlements?: ReadonlyArray<{
        id: string;
        number: string | null;
        amountYuan: Prisma.Decimal | null;
        settlementCategory?: string | null;
        grossAmountYuan?: Prisma.Decimal | null;
        deductionAmountYuan?: Prisma.Decimal | null;
        retentionWithheldYuan?: Prisma.Decimal | null;
        retentionReleasedYuan?: Prisma.Decimal | null;
        payableAmountYuan?: Prisma.Decimal | null;
        confirmationNo: bigint | null;
        reviewedAt: Date | null;
        createdAt: Date;
        updatedAt: Date;
      }>;
      paymentExecutionRefunds?: ReadonlyArray<{
        paymentExecutionId: string | null;
        paymentRequestId: string | null;
        amountCents: bigint;
      }>;
      paymentExecutionCorrections?: ReadonlyArray<{
        paymentExecutionId: string;
        paymentRequestId: string;
        amountDeltaCents: bigint;
      }>;
      invoicedTotalCents?: bigint;
      legacyAdvanceDeductedBySettlementId?: ReadonlyMap<string, bigint>;
      legacyAdvanceDeductedTotalCents?: bigint;
      contractProxyExecutionPaidCents?: bigint;
    }
  ): ContractSettlementPaymentReadModel {
    const historicalSettledCents = this.toBigIntCents(historicalBalance?.settledCents ?? 0n);
    const historicalApprovalPendingCents = this.toBigIntCents(
      historicalBalance?.approvalPendingPaymentCents ?? 0n
    );
    const historicalApprovedPendingCents = this.toBigIntCents(
      historicalBalance?.approvedPendingPaymentCents ?? 0n
    );
    const historicalPaidCents = this.toBigIntCents(historicalBalance?.paidCents ?? 0n);
    const historicalProxyPaidCents = this.toBigIntCents(historicalBalance?.proxyPaidCents ?? 0n);
    const historicalAdvancePaidCents = this.toBigIntCents(
      historicalBalance?.advancePaidCents ?? 0n
    );
    const historicalAdvanceDeductedCents = this.toBigIntCents(
      historicalBalance?.advanceDeductedCents ?? 0n
    );
    const historicalOtherConfirmedOccupancyCents = this.toBigIntCents(
      historicalBalance?.otherConfirmedOccupancyCents ?? 0n
    );
    const hasHistoricalBalance =
      historicalSettledCents +
        historicalApprovalPendingCents +
        historicalApprovedPendingCents +
        historicalPaidCents +
        historicalProxyPaidCents +
        historicalAdvancePaidCents +
        historicalAdvanceDeductedCents +
        historicalOtherConfirmedOccupancyCents >
      0n;
    const archiveFileBySettlementId = new Map<string, (typeof settlementArchiveFiles)[number]>();
    for (const archiveFile of settlementArchiveFiles) {
      if (!archiveFileBySettlementId.has(archiveFile.settlementId)) {
        archiveFileBySettlementId.set(archiveFile.settlementId, archiveFile);
      }
    }
    const refundByExecutionId = new Map<string, bigint>();
    for (const refund of detailContext?.paymentExecutionRefunds ?? []) {
      if (!refund.paymentExecutionId) continue;
      refundByExecutionId.set(
        refund.paymentExecutionId,
        (refundByExecutionId.get(refund.paymentExecutionId) ?? 0n) +
          dbMoneyToBigInt(refund.amountCents, "付款退款金额")
      );
    }
    const correctionDeltaByExecutionId = new Map<string, bigint>();
    for (const correction of detailContext?.paymentExecutionCorrections ?? []) {
      correctionDeltaByExecutionId.set(
        correction.paymentExecutionId,
        (correctionDeltaByExecutionId.get(correction.paymentExecutionId) ?? 0n) +
          dbMoneyToBigInt(correction.amountDeltaCents, "付款更正差额")
      );
    }
    const paidByPaymentId = new Map<
      string,
      { amountCents: bigint; paidAt: Date | null; hasVoucher: boolean }
    >();
    for (const execution of paymentExecutions) {
      const current = paidByPaymentId.get(execution.paymentRequestId) ?? {
        amountCents: 0n,
        paidAt: null,
        hasVoucher: false
      };
      const rawExecCents = dbMoneyToBigInt(execution.amountCents, "付款执行金额");
      const correctionDelta = execution.id ? (correctionDeltaByExecutionId.get(execution.id) ?? 0n) : 0n;
      const refundCents = execution.id ? (refundByExecutionId.get(execution.id) ?? 0n) : 0n;
      const netExecCents = rawExecCents + correctionDelta - refundCents;
      paidByPaymentId.set(execution.paymentRequestId, {
        amountCents: current.amountCents + (netExecCents > 0n ? netExecCents : 0n),
        paidAt:
          !current.paidAt || execution.paidAt.getTime() > current.paidAt.getTime()
            ? execution.paidAt
            : current.paidAt,
        hasVoucher: current.hasVoucher || !!execution.voucherFileId
      });
    }

    let cumulativeEffectiveSettlementCents = 0n;
    let cumulativeEffectivePayableCents = 0n;
    let cumulativeSystemRetentionCents = 0n;
    let cumulativeSignedSettlementCents = 0n;
    let cumulativeSignedPayableCents = 0n;
    let cumulativeSignedRetentionCents = 0n;
    let cumulativeSignedDeductionCents = 0n;
    let runningCumulativeSettlementCents = 0n;
    const systemSettlements = settlements.filter(
      (settlement) =>
        settlement.sourceType !== "historical_takeover" &&
        !settlement.sourceTakeoverId
    );
    const settlementRows: ContractSettlementPaymentReadModel["settlementRows"] = [];
    // 仅用于跨表去重（旧 Settlement 与 SignedContractSettlement 双轨镜像）；
    // 严禁写入 SignedContractSettlement 内部手填编号，以免吞掉同号负向红冲结算（P0-6）。
    const legacySettlementCodes = new Set<string>();
    const historicalTakeoverPath =
      detailContext?.projectId && historicalBalance?.takeoverId
        ? `/历史合同接管?projectId=${encodeURIComponent(detailContext.projectId)}&takeoverId=${encodeURIComponent(historicalBalance.takeoverId)}`
        : undefined;

    if (historicalSettledCents > 0n) {
      const before = runningCumulativeSettlementCents;
      runningCumulativeSettlementCents += historicalSettledCents;
      const openingNo = detailContext?.contractCode
        ? `${detailContext.contractCode} · 历史期初`
        : "历史接管期初";
      settlementRows.push({
        id: historicalBalance?.takeoverId
          ? `historical-opening-${historicalBalance.takeoverId}`
          : "historical-opening-settlement",
        settlementNo: openingNo,
        period: "历史接管期初",
        settlementDate: historicalBalance?.balanceConfirmedAt
          ? this.date(historicalBalance.balanceConfirmedAt)
          : "-",
        settlementMethod: "历史接管期初",
        currentAmount: this.formatMoney(historicalSettledCents),
        cumulativeBeforeAmount: this.formatMoney(before),
        cumulativeAfterAmount: this.formatMoney(runningCumulativeSettlementCents),
        approvalStatus: "历史接管已确认",
        archiveStatus: "已归档确认",
        ...(historicalTakeoverPath ? { detailPath: historicalTakeoverPath } : {})
      });
    }

    let appliedRowAdvanceDeductionsCents = 0n;
    for (const settlement of systemSettlements) {
      const archiveFile = archiveFileBySettlementId.get(settlement.id);
      const before = runningCumulativeSettlementCents;
      let rowRetentionCents = 0n;
      let rowPayableCents: bigint | null = null;
      if (this.isEffectiveSettlementStatus(settlement.status)) {
        const amount = dbMoneyToBigInt(settlement.amountCents, "结算金额");
        const storedPayable = legacySettlementStoredPayableCents({
          id: settlement.id,
          amountCents: amount,
          payableAmountCents: dbMoneyToBigInt(settlement.payableAmountCents, "结算应付金额")
        });
        const rowAdvanceDeducted =
          detailContext?.legacyAdvanceDeductedBySettlementId?.get(settlement.id) ?? 0n;
        appliedRowAdvanceDeductionsCents += rowAdvanceDeducted;
        // 还原「仅扣质保金、未扣历史预付抵扣」的旧结算应付净额，与已付侧全额历史预付精确闭合（P0-5）。
        const payableBeforeAdvance = storedPayable + rowAdvanceDeducted;
        rowPayableCents = payableBeforeAdvance;
        rowRetentionCents = amount > payableBeforeAdvance ? amount - payableBeforeAdvance : 0n;
        cumulativeEffectiveSettlementCents += amount;
        cumulativeEffectivePayableCents += payableBeforeAdvance;
        cumulativeSystemRetentionCents += rowRetentionCents;
        runningCumulativeSettlementCents += amount;
        const normalizedLegacyCode = settlement.code?.trim();
        if (normalizedLegacyCode) legacySettlementCodes.add(normalizedLegacyCode);
      }
      settlementRows.push({
        id: settlement.code,
        settlementNo: settlement.code,
        period: settlement.periodLabel,
        settlementDate: this.date(settlement.updatedAt),
        settlementMethod: "待补充",
        currentAmount: this.formatMoney(settlement.amountCents),
        ...(rowRetentionCents > 0n
          ? {
              retentionWithheldAmount: this.formatMoney(rowRetentionCents),
              payableAmount: this.formatMoney(rowPayableCents ?? settlement.payableAmountCents)
            }
          : {}),
        cumulativeBeforeAmount: this.formatMoney(before),
        cumulativeAfterAmount: this.formatMoney(runningCumulativeSettlementCents),
        approvalStatus: this.settlementApprovalStatusLabel(settlement.status),
        archiveStatus: archiveFile
          ? this.settlementArchiveFileStatusLabel(archiveFile)
          : this.settlementArchiveStatusLabel(settlement.status),
        detailPath: `/结算管理/${encodeURIComponent(settlement.code)}`
      });
    }
    const residualLegacyAdvanceDeducted =
      (detailContext?.legacyAdvanceDeductedTotalCents ?? 0n) - appliedRowAdvanceDeductionsCents;
    if (residualLegacyAdvanceDeducted > 0n) {
      cumulativeEffectivePayableCents += residualLegacyAdvanceDeducted;
      cumulativeSystemRetentionCents =
        cumulativeSystemRetentionCents > residualLegacyAdvanceDeducted
          ? cumulativeSystemRetentionCents - residualLegacyAdvanceDeducted
          : 0n;
    }

    const seenSignedSettlementIds = new Set<string>();
    for (const signed of detailContext?.signedSettlements ?? []) {
      if (signed.id) {
        if (seenSignedSettlementIds.has(signed.id)) continue;
        seenSignedSettlementIds.add(signed.id);
      }
      const code =
        signed.number?.trim() ||
        `YSJS-${signed.confirmationNo?.toString() ?? signed.id.slice(0, 6)}`;
      if (legacySettlementCodes.has(code)) continue;
      const signedCents = this.decimalYuanToCents(signed.amountYuan);
      const signedPayableCents =
        signed.payableAmountYuan !== null && signed.payableAmountYuan !== undefined
          ? this.decimalYuanToCents(signed.payableAmountYuan)
          : this.decimalYuanToCents(
              new Prisma.Decimal(signed.amountYuan ?? 0)
                .sub(new Prisma.Decimal(signed.retentionWithheldYuan ?? 0))
                .add(new Prisma.Decimal(signed.retentionReleasedYuan ?? 0))
            );
      const signedRetentionCents =
        signedCents > signedPayableCents ? signedCents - signedPayableCents : 0n;
      const signedDeductionCents = this.decimalYuanToCents(signed.deductionAmountYuan);
      const before = runningCumulativeSettlementCents;
      cumulativeSignedSettlementCents += signedCents;
      cumulativeSignedPayableCents += signedPayableCents;
      cumulativeSignedRetentionCents += signedRetentionCents;
      cumulativeSignedDeductionCents += signedDeductionCents;
      runningCumulativeSettlementCents += signedCents;
      const refDate = signed.reviewedAt ?? signed.updatedAt ?? signed.createdAt;
      const periodLabel =
        signed.settlementCategory === "final"
          ? "已签最终结算"
          : signed.settlementCategory === "progress"
            ? "已签进度结算"
            : "已签结算登记";
      settlementRows.push({
        id: signed.id,
        settlementNo: code,
        period: periodLabel,
        settlementDate: this.date(refDate),
        settlementMethod: "已签结算登记",
        currentAmount: signed.amountYuan === null ? "待确定" : this.formatMoney(signedCents),
        ...(signedDeductionCents > 0n
          ? { deductionAmount: this.formatMoney(signedDeductionCents) }
          : {}),
        ...(signedRetentionCents > 0n
          ? { retentionWithheldAmount: this.formatMoney(signedRetentionCents) }
          : {}),
        ...(signed.amountYuan !== null
          ? { payableAmount: this.formatMoney(signedPayableCents) }
          : {}),
        cumulativeBeforeAmount: this.formatMoney(before),
        cumulativeAfterAmount: this.formatMoney(runningCumulativeSettlementCents),
        approvalStatus: "主管已复核",
        archiveStatus: "已签原件归档",
        ...(detailContext?.projectId
          ? {
              detailPath: `/结算工作台/已签登记?projectId=${encodeURIComponent(detailContext.projectId)}&settlementId=${encodeURIComponent(signed.id)}`
            }
          : {})
      });
    }
    const openingSettlementDisplayNo = detailContext?.contractCode
      ? `${detailContext.contractCode} · 历史期初`
      : "历史接管期初";
    const settlementNoById = new Map(
      settlements.map((settlement) => [
        settlement.id,
        settlement.sourceType === "historical_takeover" ||
        settlement.sourceTakeoverId ||
        settlement.code.startsWith("HT-OPEN-")
          ? openingSettlementDisplayNo
          : settlement.code
      ])
    );
    let actualPaidCents = 0n;
    let proxyPaidCents = detailContext?.contractProxyExecutionPaidCents ?? 0n;
    for (const proxyPayment of projectProxyPayments) {
      proxyPaidCents += this.toBigIntCents(proxyPayment.amountCents);
    }
    let approvalPendingCents = 0n;
    let approvedPendingCents = 0n;
    const paymentRows: ContractSettlementPaymentReadModel["paymentRows"] = paymentRequests.map((payment) => {
      const execution = paidByPaymentId.get(payment.id);
      const paidCents =
        execution?.amountCents ?? dbMoneyToBigInt(payment.paidAmountCents, "付款实付金额");
      const approved = this.isApprovedPaymentStatus(payment.status);
      const approvedCents = approved
        ? dbMoneyToBigInt(
            payment.approvedAmountCents ?? payment.requestedAmountCents,
            "付款批准金额"
          )
        : 0n;
      const withdrawnCents = dbMoneyToBigInt(payment.remainingWithdrawnCents ?? 0n, "撤回余款金额");
      // 余款已撤回/短结清（remainingWithdrawnCents != null）后该付款单不再继续付款；
      // 即使后续发生退款压低净已付，也不应重新虚增「已批待付」或「审批中占用」。
      const isShortClosed = payment.remainingWithdrawnCents != null;
      const remainingApprovedCents = isShortClosed
        ? 0n
        : approvedCents - paidCents - withdrawnCents;
      actualPaidCents += paidCents;
      if (["approval_pending", "in_approval"].includes(payment.status)) {
        const pendingBalance = isShortClosed
          ? 0n
          : payment.requestedAmountCents - paidCents - withdrawnCents;
        approvalPendingCents += pendingBalance > 0n ? pendingBalance : 0n;
      }
      if (["approved_pending_payment", "partially_paid"].includes(payment.status)) {
        approvedPendingCents += remainingApprovedCents > 0n ? remainingApprovedCents : 0n;
      }

      return {
        id: payment.code,
        paymentNo: payment.code,
        settlementNo: payment.settlementId
          ? (settlementNoById.get(payment.settlementId) ?? payment.settlementId)
          : payment.sourceType === "contract_due" && payment.paymentTermsStageId
            ? "合同冻结阶段直接付款"
            : this.paymentSourceLabel(payment.sourceType),
        requestedAmount: this.formatMoney(payment.requestedAmountCents),
        approvedAmount: approved ? this.formatMoney(approvedCents) : "待审批",
        paidAmount: this.formatMoney(paidCents),
        paymentDate: execution?.paidAt ? this.date(execution.paidAt) : "-",
        approvalStatus: this.paymentApprovalStatusLabel(payment.status),
        paymentStatus: this.paymentExecutionStatusLabel(payment.status, paidCents, approvedCents),
        voucherStatus: execution?.hasVoucher ? "已上传" : paidCents > 0n ? "待上传" : "未上传",
        detailPath: `/付款管理/${encodeURIComponent(payment.code)}`
      };
    });
    const historicalAdvanceOutsidePaidCents = historicalAdvancePaymentBasis({
      takeoverLevel: historicalBalance?.takeoverLevel,
      historicalAdvancePaidCents,
      historicalAdvanceDeductedCents
    }).paidAdvanceOutsideHistoricalPaidCents;
    const historicalDisplayedPaidCents =
      historicalPaidCents +
      historicalAdvanceOutsidePaidCents +
      historicalProxyPaidCents;
    if (historicalDisplayedPaidCents > 0n) {
      paymentRows.unshift({
        id: historicalBalance?.takeoverId
          ? `historical-opening-paid-${historicalBalance.takeoverId}`
          : "historical-opening-paid",
        paymentNo: detailContext?.contractCode
          ? `${detailContext.contractCode} · 历史期初已付`
          : "历史接管期初已付",
        settlementNo:
          historicalSettledCents > 0n
            ? (detailContext?.contractCode ? `${detailContext.contractCode} · 历史期初` : "历史接管期初")
            : "合同期初直接实付",
        requestedAmount: this.formatMoney(historicalDisplayedPaidCents),
        approvedAmount: this.formatMoney(historicalDisplayedPaidCents),
        paidAmount: this.formatMoney(historicalDisplayedPaidCents),
        paymentDate: historicalBalance?.balanceConfirmedAt
          ? this.date(historicalBalance.balanceConfirmedAt)
          : "-",
        approvalStatus: "历史接管已确认",
        paymentStatus: "已付款",
        voucherStatus: "历史接管归档",
        ...(historicalTakeoverPath ? { detailPath: historicalTakeoverPath } : {})
      });
    }
    for (const converted of convertedTempAdvances) {
      actualPaidCents += converted.amountCents;
      paymentRows.push({
        id: converted.temporaryAdvanceCode,
        paymentNo: converted.temporaryAdvanceCode,
        settlementNo: "待补合同暂付转挂（预付款）",
        requestedAmount: this.formatMoney(converted.amountCents),
        approvedAmount: this.formatMoney(converted.amountCents),
        paidAmount: this.formatMoney(converted.amountCents),
        paymentDate: converted.originalPaidAt ? this.date(converted.originalPaidAt) : "-",
        approvalStatus: "已特批转挂",
        paymentStatus: "已实付",
        voucherStatus: converted.voucherFileId ? "已上传" : "未上传"
      });
    }
    const systemAndSignedEffectiveSettlementCents =
      cumulativeEffectiveSettlementCents + cumulativeSignedSettlementCents;
    const totalEffectiveSettlementCents =
      systemAndSignedEffectiveSettlementCents + historicalSettledCents;
    const totalEffectivePayableCents =
      cumulativeEffectivePayableCents +
      cumulativeSignedPayableCents +
      historicalSettledCents;
    const totalApprovalPendingCents = approvalPendingCents + historicalApprovalPendingCents;
    const totalApprovedPendingCents = approvedPendingCents + historicalApprovedPendingCents;
    const totalActualPaidCents = actualPaidCents + historicalPaidCents;
    const totalProxyPaidCents = proxyPaidCents + historicalProxyPaidCents;
    const cumulativePaidCents =
      totalActualPaidCents + totalProxyPaidCents + historicalAdvanceOutsidePaidCents;
    const historicalRetentionWithheldCents = this.toBigIntCents(
      historicalBalance?.retentionWithheldCents ?? 0n
    );
    const historicalRetentionReleasedCents = this.toBigIntCents(
      historicalBalance?.retentionReleasedCents ?? 0n
    );
    const historicalRetentionUnreleasedCents =
      historicalRetentionWithheldCents > historicalRetentionReleasedCents
        ? historicalRetentionWithheldCents - historicalRetentionReleasedCents
        : 0n;
    const totalRetentionWithheldCents =
      cumulativeSystemRetentionCents +
      cumulativeSignedRetentionCents +
      historicalRetentionUnreleasedCents;
    const netEffectivePayableCents =
      totalEffectivePayableCents - historicalRetentionUnreleasedCents;
    const conservativeAvailableCents =
      totalEffectivePayableCents -
      cumulativePaidCents -
      totalApprovalPendingCents -
      totalApprovedPendingCents -
      historicalRetentionUnreleasedCents -
      historicalOtherConfirmedOccupancyCents;
    const remainingContractCents =
      contractAmountCents === null
        ? null
        : dbMoneyToBigInt(contractAmountCents, "合同金额") - totalEffectiveSettlementCents;
    const summary: ContractSettlementPaymentReadModel["summary"] = [
      { label: "累计生效结算", value: this.formatMoney(totalEffectiveSettlementCents), tone: "success" },
      ...(totalRetentionWithheldCents > 0n
        ? [
            {
              label: "质保金扣留",
              value: this.formatMoney(totalRetentionWithheldCents),
              tone: "warning" as const
            },
            {
              label: "应付款总额",
              value: this.formatMoney(netEffectivePayableCents),
              tone: "default" as const
            }
          ]
        : []),
      ...(cumulativeSignedDeductionCents > 0n
        ? [
            {
              label: "结算扣款",
              value: this.formatMoney(cumulativeSignedDeductionCents),
              tone: "default" as const
            }
          ]
        : []),
      ...(detailContext?.invoicedTotalCents !== undefined && detailContext.invoicedTotalCents > 0n
        ? [
            {
              label: "累计已收票",
              value: this.formatMoney(detailContext.invoicedTotalCents),
              tone: "default" as const
            }
          ]
        : []),
      ...(hasHistoricalBalance
        ? [
            {
              label: "系统内累计生效结算",
              value: this.formatMoney(systemAndSignedEffectiveSettlementCents),
              tone: "default" as const
            },
            {
              label: "历史累计生效结算",
              value: this.formatMoney(historicalSettledCents),
              tone: "success" as const
            }
          ]
        : []),
      {
        label: "保守可申请余额",
        value: this.formatMoney(conservativeAvailableCents > 0n ? conservativeAvailableCents : 0n),
        tone: "warning"
      },
      ...(hasHistoricalBalance
        ? [
            {
              label: "系统内审批中占用",
              value: this.formatMoney(approvalPendingCents),
              tone: "warning" as const
            },
            {
              label: "历史审批中占用",
              value: this.formatMoney(historicalApprovalPendingCents),
              tone: "warning" as const
            },
            {
              label: "系统内已批待付",
              value: this.formatMoney(approvedPendingCents),
              tone: "warning" as const
            },
            {
              label: "历史已批待付",
              value: this.formatMoney(historicalApprovedPendingCents),
              tone: "warning" as const
            },
            {
              label: "系统内已实付",
              value: this.formatMoney(actualPaidCents),
              tone: "success" as const
            },
            {
              label: "历史已实付",
              value: this.formatMoney(historicalPaidCents),
              tone: "success" as const
            }
          ]
        : [
            { label: "审批中占用", value: this.formatMoney(approvalPendingCents), tone: "warning" as const },
            { label: "已批待付", value: this.formatMoney(approvedPendingCents), tone: "warning" as const },
            { label: "已实付", value: this.formatMoney(actualPaidCents), tone: "success" as const }
          ])
    ];

    if (hasHistoricalBalance || proxyPaidCents > 0n) {
      if (hasHistoricalBalance) {
        summary.push(
          { label: "系统内总包代付", value: this.formatMoney(proxyPaidCents), tone: "success" },
          { label: "历史总包代付", value: this.formatMoney(historicalProxyPaidCents), tone: "success" }
        );
      } else {
        summary.push({ label: "总包代付", value: this.formatMoney(proxyPaidCents), tone: "success" });
      }
      summary.push({ label: "累计已支付", value: this.formatMoney(cumulativePaidCents), tone: "success" });
    }
    if (hasHistoricalBalance) {
      summary.push(
        { label: "历史其他确认占用", value: this.formatMoney(historicalOtherConfirmedOccupancyCents), tone: "warning" },
        { label: "历史预付款已付", value: this.formatMoney(historicalAdvancePaidCents), tone: "success" },
        { label: "历史预付款已扣回", value: this.formatMoney(historicalAdvanceDeductedCents), tone: "default" }
      );
    }

    if (effectiveAmount === undefined) {
      if (remainingContractCents !== null) {
        summary.push({
          label: "最新合同剩余额度",
          value: this.formatMoney(remainingContractCents > 0n ? remainingContractCents : 0n),
          tone: "primary"
        });
      }
    } else if (effectiveAmount !== null) {
      const effectiveYuan = effectiveAmount.toFixed(4);
      const effectiveTenThousandths = BigInt(effectiveYuan.replace(".", ""));
      const belowSettled = effectiveTenThousandths < totalEffectiveSettlementCents * 100n;
      const belowPaid = effectiveTenThousandths < cumulativePaidCents * 100n;
      const remaining = belowSettled ? "0.0000"
        : sumBusinessAmounts([effectiveYuan, businessAmountFromLegacyCents(-totalEffectiveSettlementCents)]);
      summary.push({
        label: "最新合同剩余额度",
        value: `¥${remaining}`,
        tone: "primary"
      });
      const below = [
        ...(belowSettled ? ["累计生效结算"] : []),
        ...(belowPaid ? ["累计实付"] : [])
      ];
      if (below.length) {
        summary.push({ label: "合同金额提示", value: `变更后合同金额低于${below.join("、")}`, tone: "warning" });
      }
    }

    return {
      summary,
      settlementRows,
      paymentRows,
      paidTotalCents: cumulativePaidCents.toString(),
      settledTotalCents: totalEffectiveSettlementCents.toString(),
      ...(detailContext?.invoicedTotalCents !== undefined
        ? { invoicedTotalCents: detailContext.invoicedTotalCents.toString() }
        : {}),
      calculationNote:
        "合同详情为金额摘要，系统内金额与历史接管余额分列；精确可申请额以付款申请预览的到账期、质保金扣留、预付款扣回、总包代付和历史余额硬扣减口径为准。"
    };
  }

  private decimalYuanToCents(value: Prisma.Decimal | null | undefined): bigint {
    if (value === null || value === undefined) return 0n;
    const raw = value.toFixed(4);
    const negative = raw.startsWith("-");
    const unsigned = negative ? raw.slice(1) : raw;
    const [yuanPart = "0", fracPart = "0000"] = unsigned.split(".");
    const tenThousandths = BigInt(yuanPart) * 10_000n + BigInt(fracPart.padEnd(4, "0").slice(0, 4));
    const roundedCents = (tenThousandths + 50n) / 100n;
    return negative ? -roundedCents : roundedCents;
  }

  private async contractReadRolesByProject(actorId: string, projectIds: string[]): Promise<Map<string, RoleKey[]>> {
    const roles = await this.projectVisibility?.effectiveRoleKeysByProject(actorId, projectIds) ?? new Map<string, RoleKey[]>();
    if (projectIds.length && this.projectVisibility?.effectiveRoleScopes) {
      const scopes = await this.projectVisibility.effectiveRoleScopes(actorId, projectIds[0]);
      if (scopes.globalRoleKeys.includes("super_admin")) for (const id of projectIds) roles.set(id, [...new Set([...(roles.get(id) ?? []), "super_admin" as const])]);
    }
    return roles;
  }

  private async actorRoles(actorUserId: string | undefined, projectId: string, readClient?: Prisma.TransactionClient): Promise<{
    roleKeys: RoleKey[];
    roleScopes?: ApprovalActorRoleScopes;
  }> {
    if (!actorUserId || !this.projectVisibility) {
      return { roleKeys: [] };
    }
    const scopedVisibility = this.projectVisibility as ProjectVisibilityService & {
      effectiveRoleScopes?: (
        userId: string,
        scopedProjectId: string
      ) => Promise<ApprovalActorRoleScopes>;
    };
    if (scopedVisibility.effectiveRoleScopes) {
      const roleScopes = readClient
        ? await this.projectVisibility.effectiveRoleScopesInTransaction(readClient, actorUserId, projectId)
        : await scopedVisibility.effectiveRoleScopes(actorUserId, projectId);
      return {
        roleKeys: [...resolveEffectiveRoleKeys(roleScopes.globalRoleKeys, roleScopes.projectRoleKeys),
          ...(roleScopes.globalRoleKeys.includes("super_admin") ? ["super_admin" as const] : [])],
        roleScopes
      };
    }
    return { roleKeys: await this.projectVisibility.effectiveRoleKeys(actorUserId, projectId) };
  }

  private canReadContractVersionDraft(
    version: { status: string; firstSubmittedAt?: Date | null },
    ownerUserId: string | null,
    actorUserId: string | undefined,
    projectRoleKeys: readonly RoleKey[]
  ) {
    if (!actorUserId || version.status !== "draft") {
      return true;
    }
    return ownerUserId === actorUserId || canReadContractDraftAsDirector(projectRoleKeys);
  }

  private async canReviewCurrentApproval(
    businessType: string,
    businessId: string,
    projectId: string,
    roleKeys: RoleKey[],
    actorUserId?: string,
    actorRoleScopes?: ApprovalActorRoleScopes,
    readClient: PrismaService | Prisma.TransactionClient = this.prisma,
    version?: Parameters<typeof contractParallelApprovalEpoch>[0]
  ): Promise<CurrentContractApprovalReview> {
    if (!actorUserId) {
      return emptyCurrentContractApprovalReview();
    }

    const approvalClient = (readClient as unknown as {
      approvalInstance?: {
        findMany(args: {
          where: {
            businessType: string;
            businessId: string;
            flowType: "contract.approve";
            status: "in_progress";
          };
          orderBy: Array<{ createdAt: "desc" } | { id: "desc" }>;
          take: 2;
          select: {
            id: true;
            applicantUserId: true;
            frozenNodes: true;
            currentNodeIndex: true;
            updatedAt: true;
          };
        }): Promise<Array<{
          id: string;
          applicantUserId: string;
          frozenNodes: unknown;
          currentNodeIndex: number;
          updatedAt: Date;
        }>>;
      };
    }).approvalInstance;
    if (!approvalClient?.findMany) {
      return emptyCurrentContractApprovalReview();
    }

    const instances = await approvalClient.findMany({
      where: {
        businessType,
        businessId,
        flowType: "contract.approve",
        status: "in_progress"
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 2,
      select: {
        id: true,
        applicantUserId: true,
        frozenNodes: true,
        currentNodeIndex: true,
        updatedAt: true
      }
    });

    if (instances.length !== 1) {
      return emptyCurrentContractApprovalReview();
    }
    const instance = instances[0];
    const epoch = version && contractParallelApprovalEpoch(version, {
      ...instance, businessType, businessId, flowType: "contract.approve", status: "in_progress"
    });
    const approvalCoordinates = {
      id: instance.id,
      updatedAt: instance.updatedAt,
      ...(epoch ? { expectedParallelApprovalEpoch: epoch } : {})
    };
    const legacyParallel = version?.numericProtocolVersion === 1 && isLegacyContractParallelRound(instance.frozenNodes);
    let selfReviewApplicantUserId = instance.applicantUserId;
    if (legacyParallel || actorUserId !== instance.applicantUserId) {
      try {
        const originators = await resolveContractOriginators(readClient as never, businessId, instance.frozenNodes);
        if (originators.includes(actorUserId)) selfReviewApplicantUserId = actorUserId;
      } catch {
        // Unknown historical provenance restricts this write capability, never historical reads.
        return emptyCurrentContractApprovalReview();
      }
    }

    if (legacyParallel) {
      if (actorRoleScopes?.globalRoleKeys.includes("super_admin")) return emptyCurrentContractApprovalReview();
      const review = resolveApprovalReviewOnFrozenNode(instance.frozenNodes, instance.currentNodeIndex,
        roleKeys, actorUserId, selfReviewApplicantUserId, false, true, actorRoleScopes, true);
      return { access: review.access, approval: review.access.canAct
        ? { ...approvalCoordinates, currentNodeIndex: review.currentNodeIndex } : null };
    }

    if (isParallelApprovalRound(instance.frozenNodes) || isSerialApprovalRound(instance.frozenNodes)) {
      const round = { ...instance, status: "in_progress" };
      let delegated: CurrentContractApprovalReview | undefined;
      for (const nodeIndex of activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex)) {
        // The frozen route supplies the duty. Current role holders and scoped
        // delegates use the same eligibility test as the locked POST.
        const identity = await contractParallelDutyIdentity(readClient, round, projectId, actorUserId, nodeIndex, false);
        if (!identity) continue;
        const direct = identity.representedUserId === actorUserId;
        const requiresSelfReviewConfirmation = direct && requiresApprovalSelfReviewConfirmation({
          applicantUserId: selfReviewApplicantUserId, actorUserId, actorRoleKeys: [identity.approvedRoleKey],
          nodeRoleKeys: [identity.approvedRoleKey], allowContractDirectorSelfReview: true
        });
        const review = {
          access: { canAct: true, canReview: selfReviewApplicantUserId !== actorUserId || requiresSelfReviewConfirmation,
            requiresSelfReviewConfirmation },
          approval: { ...approvalCoordinates, currentNodeIndex: nodeIndex }
        };
        if (direct) return review;
        delegated ??= review;
      }
      return delegated ?? emptyCurrentContractApprovalReview();
    }

    const direct = resolveApprovalReviewOnFrozenNode(
      instance.frozenNodes,
      instance.currentNodeIndex,
      roleKeys,
      actorUserId,
      selfReviewApplicantUserId,
      false,
      true,
      actorRoleScopes,
      true
    );
    if (direct.access.canAct) {
      return {
        access: direct.access,
        approval: { ...approvalCoordinates, currentNodeIndex: direct.currentNodeIndex }
      };
    }

    const activeDelegators = await this.activeDelegatedApprovalIdentities(
      actorUserId,
      projectId,
      readClient
    );
    const delegated = resolveApprovalReviewOnFrozenNode(
      instance.frozenNodes,
      instance.currentNodeIndex,
      roleKeys,
      actorUserId,
      selfReviewApplicantUserId,
      activeDelegators,
      true,
      actorRoleScopes,
      true
    );
    return {
      access: delegated.access,
      approval: delegated.access.canAct
        ? { ...approvalCoordinates, currentNodeIndex: delegated.currentNodeIndex }
        : null
    };
  }

  private async currentApprovalWithdrawal(
    businessType: string,
    businessId: string,
    actorUserId?: string
  ): Promise<CurrentContractApprovalWithdrawal | null> {
    if (!actorUserId) return null;

    const approvalClient = (this.prisma as unknown as {
      approvalInstance?: {
        findMany(args: {
          where: {
            businessType: string;
            businessId: string;
            flowType: "contract.approve";
            status: "in_progress";
          };
          orderBy: Array<{ createdAt: "desc" } | { id: "desc" }>;
          take: 2;
          select: {
            id: true;
            applicantUserId: true;
            currentNodeIndex: true;
            frozenNodes: true;
            updatedAt: true;
          };
        }): Promise<Array<{
          id: string;
          applicantUserId: string;
          currentNodeIndex: number;
          frozenNodes?: unknown;
          updatedAt: Date;
        }>>;
      };
    }).approvalInstance;
    if (!approvalClient?.findMany) return null;

    const instances = await approvalClient.findMany({
      where: {
        businessType,
        businessId,
        flowType: "contract.approve",
        status: "in_progress"
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 2,
      select: {
        id: true,
        applicantUserId: true,
        currentNodeIndex: true,
        frozenNodes: true,
        updatedAt: true
      }
    });
    if (instances.length !== 1 || instances[0]?.applicantUserId !== actorUserId) {
      return null;
    }

    const canWithdraw = await canWithdrawApprovalInstanceBeforeFirstApproval(
      this.prisma,
      instances[0]
    );
    if (!canWithdraw) {
      return null;
    }

    return instances[0];
  }

  private async activeDelegatedApprovalIdentities(
    actorUserId: string,
    projectId: string,
    readClient: PrismaService | Prisma.TransactionClient = this.prisma
  ): Promise<Array<{
    userId: string;
    roleKeys: RoleKey[];
    roleScopes?: ApprovalActorRoleScopes;
  }>> {
    if (!this.projectVisibility) return [];

    const delegatorIds = await activeApprovalDelegatorIds(readClient, actorUserId, new Date());
    const identities: Array<{
      userId: string;
      roleKeys: RoleKey[];
      roleScopes?: ApprovalActorRoleScopes;
    }> = [];
    for (const delegatorId of delegatorIds) {
      const roles = await this.actorRoles(delegatorId, projectId, readClient === this.prisma ? undefined : readClient);
      identities.push({
        userId: delegatorId,
        roleKeys: roles.roleKeys,
        roleScopes: roles.roleScopes
      });
    }
    return identities;
  }

  private contractActions(
    status: string,
    roleKeys: RoleKey[],
    approvalReviewAccess: ApprovalReviewAccess,
    archiveFiles: ContractDetailReadModel["archiveFiles"],
    context?: {
      actorUserId?: string;
      ownerUserId: string | null;
      contractTypeKey?: string | null;
      governed: boolean;
      sealTask: ContractDetailReadModel["sealTask"];
      activeFinal: NonNullable<ContractDetailReadModel["formalFiles"]>[number] | null;
      approvalFormAvailable: boolean;
      pendingApprovalForm?: boolean;
      approvalParticipant: boolean;
      canUploadGovernedFinal: boolean;
      canConfirmGovernedFinal: boolean;
      canSelfConfirmGovernedFinal: boolean;
      canReportSigningMaterialChange: boolean;
      genericDraftActionsAllowed: boolean;
      numericProtocolVersion?: number;
      legacyParallelCutover?: boolean;
      withdrawApprovalContext: ContractDetailReadModel["withdrawApprovalContext"];
    }
  ): DetailActionReadModel[] {
    const materialChangeStatus = status as ContractSigningMaterialChangeStatus;
    const expectedMaterialChangeTaskStatus =
      MATERIAL_CHANGE_TASK_STATUS_BY_VERSION_STATUS[materialChangeStatus];
    const signingMaterialChangeActions =
      context?.governed &&
      context.canReportSigningMaterialChange &&
      context.sealTask?.status === expectedMaterialChangeTaskStatus
        ? [detailAction({
            key: "report_signing_material_change",
            label: "申报签署内容实质变化（退回重审）",
            kind: "danger",
            roleKeys,
            skipRoleCheck: true,
            enabled: true,
            requiresComment: true
          })]
        : [];
    const workflowActions = [
      detailAction({
        key: "download_approval_form",
        label: "下载审批单",
        kind: "normal",
        roleKeys,
        enabled: Boolean(context?.approvalFormAvailable && (
          context.approvalParticipant ||
          context.actorUserId === context.ownerUserId ||
          !context.pendingApprovalForm && contractApprovalFormHasReaderRole(roleKeys)
        )),
        disabledReason: "审批单尚未生成或当前账号无下载权限"
      }),
      ...(context?.withdrawApprovalContext
        ? [detailAction({
            key: "withdraw_approval",
            label: "撤回审批",
            kind: "normal",
            roleKeys,
            skipRoleCheck: true,
            enabled: true
          })]
        : []),
      ...(!context?.legacyParallelCutover ? [detailAction({
        key: "transfer_approval",
        label: "转审",
        kind: "normal",
        roleKeys,
        skipRoleCheck: true,
        enabled: approvalReviewAccess.canAct,
        disabledReason: "当前用户不是当前审批节点处理人"
      }),
      detailAction({
        key: "delegate_approval",
        label: "委托",
        kind: "normal",
        roleKeys,
        skipRoleCheck: true,
        enabled: approvalReviewAccess.canAct,
        disabledReason: "当前用户不是当前审批节点处理人"
      })] : []),
      ...(!context?.governed || status === "effective" ? [detailAction({
        key: "generate_pdf_archive",
        label: "生成 PDF 归档",
        kind: "normal",
        roleKeys,
        requiredAction: "contract.archive.upload",
        enabled: Boolean(status)
      })] : [])
    ];

    if (status === "draft") {
      if (context?.genericDraftActionsAllowed === false) {
        return [];
      }
      return [
        detailAction({
          key: "submit_approval",
          label: "提交合同审批",
          kind: "primary",
          roleKeys,
          requiredAction: "contract.submit",
          enabled: false,
          disabledReason: context?.numericProtocolVersion === 2
            ? "请在合同工作台生成当前正文后提交审批"
            : "旧版草稿提交已停止，请联系合同部核对原记录"
        }),
        ...workflowActions
      ];
    }

    if (status === "in_approval" || status === "approval_pending") {
      return [
        detailAction({
          key: "review_approval",
          label: "处理合同审批",
          kind: "primary",
          roleKeys,
          requiredAction: "contract.approve",
          skipRoleCheck: true,
          enabled: approvalReviewAccess.canReview,
          requiresSelfReviewConfirmation:
            approvalReviewAccess.requiresSelfReviewConfirmation,
          disabledReason: approvalReviewAccess.canAct
            ? "申请人不能审批自己发起的业务"
            : "当前用户不是当前审批节点处理人"
        }),
        ...workflowActions
      ];
    }

    if (status === "approved_pending_seal" || status === "approved") {
      return [
        detailAction({
          key: "approve_seal",
          label: context?.governed ? "同意用章" : "确认用章通过",
          kind: "primary",
          roleKeys,
          requiredAction: "contract.seal",
          enabled: false,
          disabledReason: "旧用章办理已停止，请联系合同部核对原记录"
        }),
        ...signingMaterialChangeActions,
        ...workflowActions
      ];
    }

    if (status === "in_seal") {
      return [
        detailAction({
          key: "complete_seal",
          label: "确认我方签署盖章完成",
          kind: "primary",
          roleKeys,
          skipRoleCheck: true,
          enabled: false,
          disabledReason: "旧用章办理已停止，请联系合同部核对原记录"
        }),
        ...signingMaterialChangeActions,
        ...workflowActions
      ];
    }

    if (status === "seal_approved_pending_archive") {
      return [
        detailAction({
          key: context?.governed ? "upload_final_contract" : "upload_archive",
          label: context?.governed ? "上传双方最终版" : "上传盖章合同",
          kind: "primary",
          roleKeys,
          requiredAction: context?.governed ? undefined : "contract.archive.upload",
          skipRoleCheck: Boolean(context?.governed),
          enabled: context?.governed
            ? Boolean(context.canUploadGovernedFinal)
            : true,
          disabledReason: "仅冻结经办人或符合条件的替代上传人可上传",
          requiresFile: true
        }),
        ...signingMaterialChangeActions,
        ...workflowActions
      ];
    }

    if (status === "pending_archive_confirm" || status === "sealed_pending_archive") {
      return [
        ...(context?.governed ? [detailAction({
          key: "return_final_contract",
          label: "退回补正",
          kind: "danger",
          roleKeys,
          requiredAction: "contract.archive.confirm",
          enabled: Boolean(context.activeFinal && context.canConfirmGovernedFinal),
          disabledReason: context.canConfirmGovernedFinal
            ? "暂无可退回补正的双方最终版"
            : "仅当前全局合同部主管可退回补正双方最终版",
          requiresComment: true
        })] : []),
        detailAction({
          key: context?.governed ? "confirm_final_contract" : "confirm_archive",
          label: context?.governed ? "确认双方最终版并归档" : "确认合同归档",
          kind: "primary",
          roleKeys,
          requiredAction: "contract.archive.confirm",
          enabled: context?.governed
            ? Boolean(
              context.activeFinal &&
              context.canConfirmGovernedFinal &&
              (context.activeFinal.uploadedByUserId !== context.actorUserId ||
                context.canSelfConfirmGovernedFinal)
            )
            : true,
          requiresPassword: context?.governed ? false : true
        }),
        ...signingMaterialChangeActions,
        ...workflowActions
      ];
    }

    if (status === "effective") {
      const settlementTypeBlockReason = settlementContractTypeBlockReason(
        context?.contractTypeKey
      );
      return [
        ...(!settlementTypeBlockReason ? [detailAction({
          key: "create_settlement",
          label: "发起结算",
          kind: "primary",
          roleKeys,
          requiredAction: "settlement.create",
          enabled: true
        })] : []),
        detailAction({
          key: "download_archive",
          label: "下载合同归档件",
          kind: "normal",
          roleKeys,
          enabled: archiveFiles.some((file) => file.status === "confirmed"),
          disabledReason: "暂无已确认归档件",
          requiresPassword: true
        }),
        ...workflowActions
      ];
    }

    return workflowActions;
  }

  private async governedFinalAccess(
    actorUserId: string | undefined,
    projectId: string,
    sealTask: ContractDetailReadModel["sealTask"],
    activeFinal: NonNullable<ContractDetailReadModel["formalFiles"]>[number] | null
  ) {
    if (!actorUserId || !sealTask) {
      return { canUpload: false, canConfirm: false, canSelfConfirm: false };
    }
    const access = await resolveGovernedFinalArchiveAccess(this.prisma, {
      actorUserId,
      projectId,
      handlerUserId: sealTask.handlerUserId,
      uploadedByUserId: activeFinal?.uploadedByUserId
    });
    return {
      canUpload: access.canUpload,
      canConfirm: access.canConfirm,
      canSelfConfirm: access.canSelfConfirm
    };
  }

  private async canReportSigningMaterialChange(
    actorUserId: string | undefined,
    sealTask: ContractDetailReadModel["sealTask"]
  ) {
    if (!actorUserId || !sealTask) return false;
    if (sealTask.handlerUserId === actorUserId) return true;
    const [position, user] = await Promise.all([
      this.prisma.position.findUnique({
        where: { key: "contract_director" },
        select: { id: true }
      }),
      this.prisma.user.findUnique({
        where: { id: actorUserId },
        select: { isActive: true }
      })
    ]);
    if (!position || !user?.isActive) return false;
    return Boolean(await this.prisma.userPosition.findFirst({
      where: {
        userId: actorUserId,
        projectId: null,
        positionId: position.id
      },
      select: { id: true }
    }));
  }

  private statusView(status: string): { label: string; tone: CoreFlowTone } {
    const views: Record<string, { label: string; tone: CoreFlowTone }> = {
      draft: { label: "草拟中", tone: "default" },
      in_approval: { label: "审批中", tone: "primary" },
      approval_pending: { label: "审批中", tone: "primary" },
      approval_rejected: { label: "最终驳回", tone: "danger" },
      approved_pending_seal: { label: "待用章", tone: "warning" },
      approved: { label: "待用章", tone: "warning" },
      in_seal: { label: "用章中", tone: "warning" },
      seal_approved_pending_archive: { label: "待归档上传", tone: "primary" },
      pending_archive_confirm: { label: "待归档确认", tone: "primary" },
      sealed_pending_archive: { label: "待归档确认", tone: "primary" },
      effective: { label: "已生效", tone: "success" },
      abandoned: { label: "已放弃", tone: "default" },
      deleting: { label: "删除处理中", tone: "warning" },
      superseded: { label: "已被新版本替代", tone: "default" },
      voided: { label: "已作废", tone: "danger" }
    };

    return views[status] ?? { label: "合同状态未读取", tone: "default" };
  }

  private takeoverStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      draft: "草稿",
      pending_cashier: "待出纳填报",
      pending_finance_review: "待财务主管复核",
      pending_finance: "待财务核对",
      pending_review: "待复核",
      confirmed: "已接管",
      needs_supplement: "待补充",
      voided: "已作废",
      abandoned: "已放弃"
    };

    return labels[status] ?? "接管状态未读取";
  }

  private isContractPaymentReady(
    contract: {
      source?: string | null;
      voidedAt?: Date | null;
      contractTypeKey?: string | null;
    },
    version: {
      id: string;
      status: string;
      draftData?: unknown;
      signingSubjectType?: string | null;
      numericProtocolVersion?: number;
      effectiveAt?: Date | null;
      settlementMode?: string | null;
      settlementModeConfirmedAt?: Date | null;
      settlementModeConfirmedByUserId?: string | null;
    },
    takeover?: {
      takeoverStatus: string;
      historicalBalanceConfirmedAt?: Date | null;
    }
  ): boolean {
    if (contract.voidedAt) return false;
    if (version.status !== "effective") return false;
    if (hasDirectSigningInput(version.draftData)) return false;
    if (isHistoricalUpwardDraft((version.draftData ?? null) as Prisma.JsonValue)) return false;
    if (
      version.signingSubjectType !== undefined &&
      version.signingSubjectType !== null &&
      !["our_company", "affiliate"].includes(version.signingSubjectType)
    ) {
      return false;
    }
    const source = contract.source === "historical_takeover" ? "historical_takeover" : "system";
    const paymentUnavailableReason = this.contractPaymentUnavailableReason(
      source,
      version.status,
      version.id,
      takeover
        ? {
            takeoverStatus: takeover.takeoverStatus,
            historicalBalanceConfirmedAt: takeover.historicalBalanceConfirmedAt ?? null
          }
        : undefined
    );
    if (paymentUnavailableReason) return false;
    const settlementTypeBlockReason = settlementContractTypeBlockReason(
      contract.contractTypeKey,
      version.settlementMode
    );
    const canApplyContractDirectPayment = isConfirmedTextAgreementContract(
      { contractTypeKey: contract.contractTypeKey ?? null, voidedAt: contract.voidedAt },
      {
        numericProtocolVersion: version.numericProtocolVersion ?? 1,
        status: version.status,
        effectiveAt: version.effectiveAt ?? null,
        settlementMode: version.settlementMode ?? null,
        settlementModeConfirmedAt: version.settlementModeConfirmedAt ?? null,
        settlementModeConfirmedByUserId: version.settlementModeConfirmedByUserId ?? null
      }
    );
    return (
      contract.contractTypeKey === "generic_contract" ||
      isDirectPaymentContract(contract.contractTypeKey, version.settlementMode) ||
      canApplyContractDirectPayment ||
      !settlementTypeBlockReason
    );
  }

  private contractPaymentUnavailableReason(
    source: "system" | "historical_takeover",
    latestStatus: string,
    effectiveVersionId: string | null,
    takeover:
      | {
          takeoverStatus: string;
          historicalBalanceConfirmedAt: Date | null;
        }
      | undefined
  ): string | null {
    if (!effectiveVersionId) {
      return `合同状态为${this.statusView(latestStatus).label}，不能发起付款`;
    }
    if (source !== "historical_takeover") {
      return null;
    }
    if (!takeover) {
      return "历史合同尚未完成接管确认";
    }
    if (takeover.takeoverStatus !== "confirmed") {
      return `历史合同接管状态为${this.takeoverStatusLabel(takeover.takeoverStatus)}，确认后才能付款`;
    }
    if (!takeover.historicalBalanceConfirmedAt) {
      return "历史余额尚未确认，不能发起付款";
    }

    return null;
  }

  private termsStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      draft: "草拟中",
      effective: "已生效",
      archived: "已归档"
    };

    return labels[status] ?? "付款条款状态未读取";
  }

  private currentOwnerLabel(status: string): string {
    const labels: Record<string, string> = {
      draft: "合同部成员",
      in_approval: "审批节点处理人",
      approval_pending: "审批节点处理人",
      approval_rejected: "保留历史（只读）",
      approved_pending_seal: "综合部主管",
      approved: "合同部成员",
      in_seal: "冻结经办人",
      seal_approved_pending_archive: "项目/公司合同员",
      pending_archive_confirm: "合同部主管",
      sealed_pending_archive: "合同部主管",
      effective: "系统归档",
      deleting: "系统清理",
      voided: "系统归档"
    };

    return labels[status] ?? "合同部";
  }

  private directPendingDisplay(status: string): {
    label: string;
    nextAction: string;
    steps: ContractDetailReadModel["effectivenessSteps"];
  } | null {
    if (status === "abandoned") return {
      label: "已结束，保留资料",
      nextAction: "查看保留资料",
      steps: [{ label: "已签合同资料", status: "已结束，保留资料", tone: "default" }]
    };
    if (status === "draft") return {
      label: "已签合同资料待登记",
      nextAction: "登记功能尚未开放",
      steps: [
        { label: "已签合同资料", status: "待登记", tone: "default" },
        { label: "登记", status: "尚未开放", tone: "default" }
      ]
    };
    return null;
  }

  private nextActionLabel(status: string): string {
    const labels: Record<string, string> = {
      draft: "提交合同审批",
      in_approval: "等待审批",
      approval_pending: "等待审批",
      approval_rejected: "查看保留历史",
      approved_pending_seal: "综合部主管同意用章",
      approved: "发起用章",
      in_seal: "经办人完成线下签署盖章",
      seal_approved_pending_archive: "上传双方最终版",
      pending_archive_confirm: "合同部主管确认双方最终版",
      sealed_pending_archive: "主管确认归档",
      effective: "可发起结算",
      deleting: "无",
      voided: "无"
    };

    return labels[status] ?? "待处理";
  }

  private returnReason(status: string): string {
    return status === "approval_rejected" ? "最终驳回，查看保留历史" : "-";
  }

  private stalledFor(value: Date): string {
    const days = Math.max(0, Math.floor((Date.now() - value.getTime()) / 86_400_000));
    return days === 0 ? "今天" : `${days}天`;
  }

  private effectivenessSteps(status: string): ContractDetailReadModel["effectivenessSteps"] {
    if (status === "effective") {
      return [
        { label: "合同审批", status: "已通过", tone: "success" },
        { label: "用章", status: "已完成", tone: "success" },
        { label: "归档上传", status: "已上传", tone: "success" },
        { label: "主管确认", status: "已确认", tone: "success" },
        { label: "合同生效", status: "已生效", tone: "success" }
      ];
    }

    if (status === "approved" || status === "approved_pending_seal" || status === "in_seal") {
      return [
        { label: "合同审批", status: "已通过", tone: "success" },
        {
          label: "用章",
          status: status === "in_seal" ? "已同意，线下办理中" : "待综合部主管同意",
          tone: "warning"
        },
        { label: "归档上传", status: "未开始", tone: "default" },
        { label: "主管确认", status: "未开始", tone: "default" },
        { label: "合同生效", status: "阻塞", tone: "danger" }
      ];
    }

    if (status === "seal_approved_pending_archive" || status === "pending_archive_confirm") {
      return [
        { label: "合同审批", status: "已通过", tone: "success" },
        { label: "用章", status: "已完成", tone: "success" },
        {
          label: "归档上传",
          status: status === "pending_archive_confirm" ? "已上传" : "待上传",
          tone: status === "pending_archive_confirm" ? "success" : "primary"
        },
        {
          label: "主管确认",
          status: status === "pending_archive_confirm" ? "待确认" : "未开始",
          tone: status === "pending_archive_confirm" ? "primary" : "default"
        },
        { label: "合同生效", status: "阻塞", tone: "danger" }
      ];
    }

    return [
      {
        label: "合同审批",
        status: status === "approval_pending" || status === "in_approval" ? "处理中" : "未提交",
        tone: "primary"
      },
      { label: "用章", status: "未开始", tone: "default" },
      { label: "归档上传", status: "未开始", tone: "default" },
      { label: "主管确认", status: "未开始", tone: "default" },
      { label: "合同生效", status: "阻塞", tone: "danger" }
    ];
  }

  private settlementBlockMessage(
    status: string,
    contractTypeKey?: string | null,
    settlementMode?: string | null
  ): string {
    if (status === "effective") {
      const typeBlockReason = settlementContractTypeBlockReason(
        contractTypeKey,
        settlementMode
      );
      if (typeBlockReason) return typeBlockReason;
      return "合同版本已生效，可基于当前合同版本创建结算；付款条款版本将随结算一并绑定。";
    }

    return "合同尚未生效，暂不可发起结算；结算未生效前不可创建付款申请。";
  }

  private async canRegisterWorkCompletionForContract(
    actorUserId: string | undefined,
    contract: { projectId: string; voidedAt?: Date | null; contractTypeKey?: string | null },
    version: { status: string; settlementMode?: string | null },
    projectIsActive: boolean | null,
    roleKeys: readonly RoleKey[],
    roleScopes?: ApprovalActorRoleScopes
  ): Promise<boolean> {
    if (!actorUserId) return false;
    if (projectIsActive === false) return false;
    if (
      contract.voidedAt != null ||
      version.status !== "effective" ||
      version.settlementMode !== "direct_payment" ||
      !["generic_contract", "other", "general_direct_payment"].includes(
        contract.contractTypeKey ?? ""
      )
    ) {
      return false;
    }
    const client = this.prisma as unknown as {
      user?: { findUnique?: unknown };
      position?: { findUnique?: unknown };
      userPosition?: { findFirst?: unknown };
      projectMember?: { findFirst?: unknown };
    };
    if (
      typeof client.user?.findUnique === "function" &&
      typeof client.position?.findUnique === "function" &&
      typeof client.userPosition?.findFirst === "function" &&
      typeof client.projectMember?.findFirst === "function"
    ) {
      const access = await resolveGovernedFinalArchiveAccess(this.prisma, {
        actorUserId,
        projectId: contract.projectId,
        handlerUserId: actorUserId
      });
      return access.canUpload;
    }
    if (roleKeys.includes("super_admin") || roleScopes?.globalRoleKeys.includes("super_admin")) {
      return false;
    }
    if (roleScopes) {
      return (
        roleScopes.globalRoleKeys.includes("contract_director") ||
        roleScopes.projectRoleKeys.includes("contract_staff")
      );
    }
    return roleKeys.includes("contract_director") || roleKeys.includes("contract_staff");
  }

  private settlementApprovalStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      draft: "草稿",
      in_approval: "审批中",
      approval_pending: "审批中",
      approval_rejected: "审批退回",
      withdrawn: "已撤回",
      approved_pending_archive: "审批通过",
      archive_pending: "审批通过",
      pending_archive_confirm: "审批通过",
      effective: "审批通过",
      partially_paid: "审批通过",
      paid: "审批通过",
      rejected: "审批退回",
      voided: "已作废"
    };

    return labels[status] ?? "结算审批状态未读取";
  }

  private settlementArchiveStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      draft: "未归档",
      in_approval: "未归档",
      approval_pending: "未归档",
      approval_rejected: "未归档",
      withdrawn: "未归档",
      approved_pending_archive: "待上传盖章件",
      archive_pending: "待上传盖章件",
      pending_archive_confirm: "待确认归档",
      effective: "已归档确认",
      partially_paid: "已归档确认",
      paid: "已归档确认",
      rejected: "未归档",
      voided: "已作废"
    };

    return labels[status] ?? "未归档";
  }

  private isEffectiveSettlementStatus(status: string): boolean {
    return ["effective", "partially_paid", "paid"].includes(status);
  }

  private contractArchiveFileStatusLabel(archiveFile: {
    status: string;
    confirmedAt: Date | null;
  }): string {
    if (archiveFile.confirmedAt || archiveFile.status === "confirmed") return "已归档确认";
    if (archiveFile.status === "pending_confirm") return "待确认归档";
    if (archiveFile.status === "rejected" || archiveFile.status === "returned") return "已退回";
    return "合同归档状态待核对";
  }

  private settlementArchiveFileStatusLabel(archiveFile: {
    status: string;
    confirmedAt: Date | null;
  }): string {
    if (archiveFile.confirmedAt || archiveFile.status === "confirmed") return "已归档确认";
    if (archiveFile.status === "pending_confirm") return "待确认归档";
    return "结算归档状态待核对";
  }

  private paymentApprovalStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      draft: "草稿",
      in_approval: "审批中",
      approval_pending: "审批中",
      approval_rejected: "审批退回",
      approved_pending_payment: "审批通过",
      partially_paid: "审批通过",
      paid: "审批通过",
      completed: "审批通过",
      rejected: "审批退回",
      voided: "已作废"
    };

    return labels[status] ?? "付款审批状态未读取";
  }

  private paymentExecutionStatusLabel(
    status: string,
    paidAmountCents: bigint,
    payableAmountCents: bigint
  ): string {
    if (paidAmountCents >= payableAmountCents && payableAmountCents > 0n) return "已付款";
    if (paidAmountCents > 0n) return "部分付款";
    if (status === "approved_pending_payment") return "已批待付";
    return "未付款";
  }

  private isApprovedPaymentStatus(status: string): boolean {
    return ["approved_pending_payment", "partially_paid", "paid", "completed"].includes(status);
  }

  private paymentSourceLabel(sourceType?: string | null): string {
    if (sourceType === "contract_advance") {
      return "合同预付款";
    }

    return "未关联结算";
  }

  private basisLabel(basis: string): string {
    const labels: Record<string, string> = {
      contract_amount: "合同金额",
      current_settlement: "当期结算",
      cumulative_settlement: "累计结算",
      fixed_amount: "固定金额",
      manual_amount: "人工确认金额"
    };

    return labels[basis] ?? "按合同约定";
  }

  private ratioLabel(ratioBps: number | null): string {
    if (ratioBps === null) {
      return "-";
    }

    return `${ratioBps / 100}%`;
  }

  private formatMoney(amountCents: bigint): string {
    return `¥${formatMoneyCentsAsYuan(dbMoneyToBigInt(amountCents, "合同金额"))}`;
  }

  private formatContractAmount(version: {
    amountCents: bigint;
    amountLimitType?: string | null;
    pricingNature?: string | null;
    numericProtocolVersion?: number;
    amountYuan?: { toFixed(scale: number): string } | null;
    draftData?: unknown;
  }, numericProtocol?: string, effectiveChangeAmount?: { effectiveAmountYuan: { toFixed(scale: number): string } | null }): string {
    assertContractDraftNumericProtocol(version, numericProtocol);
    if (
      version.amountLimitType === "unlimited" ||
      version.amountLimitType === "uncapped"
    ) {
      return "无固定总价";
    }
    const fallbackAmountYuan =
      version.numericProtocolVersion === 2 && version.amountYuan == null
        ? this.readSimpleFormAmountYuan(version.draftData)
        : null;
    const amount = effectiveChangeAmount !== undefined
      ? effectiveChangeAmount.effectiveAmountYuan == null
        ? "待确定"
        : `¥${effectiveChangeAmount.effectiveAmountYuan.toFixed(4)}`
      : version.numericProtocolVersion === 2
        ? version.amountYuan != null
          ? `¥${version.amountYuan.toFixed(4)}`
          : fallbackAmountYuan !== null
            ? `¥${fallbackAmountYuan}`
            : version.amountCents > 0n
              ? this.formatMoney(version.amountCents)
              : "待确定"
        : this.formatMoney(version.amountCents);
    return ["provisional_total", "unit_price"].includes(version.pricingNature ?? "")
      ? `控制金额 ${amount}`
      : amount;
  }

  private contractTypePricingLabel(
    contractTypeKey: string | null | undefined,
    pricingNature?: string | null,
    settlementMode?: string | null,
    relationship?: "inside" | "outside" | "upward" | null
  ) {
    const type = canonicalContractTypeLabel(contractTypeKey, settlementMode, {
      relationship,
      fallback: "未明确类型"
    });
    const pricing = {
      fixed_total: "固定总价",
      provisional_total: "暂定金额",
      unit_price: "单价合同",
      framework: "框架合同"
    }[pricingNature ?? ""] ?? "未明确计价";
    return `${type} · ${pricing}`;
  }

  private formatContractInvoiceType(value?: string | null): string {
    if (value === "none") return "无票";
    return value && CONTRACT_INVOICE_TYPES.some((item) => item === value)
      ? contractInvoiceTypeLabel(value as "vat_general" | "vat_special")
      : "未明确";
  }

  private async loadInitiatorNames(
    ownerUserIds: readonly (string | null | undefined)[]
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        ownerUserIds.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0
        )
      )
    ];
    if (!ids.length || typeof this.prisma.user?.findMany !== "function") {
      return new Map();
    }
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true }
    });
    return new Map(
      users
        .filter((user) => Boolean(user.name?.trim()))
        .map((user) => [user.id, user.name.trim()])
    );
  }

  private toBigIntCents(amountCents: bigint): bigint {
    return dbMoneyToBigInt(amountCents, "合同金额");
  }

  private async contractTakeoverLedgerRows(
    contractVersionIds: string[],
    includeBalanceConfirmed = false
  ): Promise<Array<{
    id: string;
    contractVersionId: string;
    contractId: string;
    projectId: string;
    takeoverStatus: string;
    historicalBalanceConfirmedAt?: Date | null;
  }>> {
    if (!contractVersionIds.length) return [];
    const client = (this.prisma as unknown as {
      contractTakeover?: {
        findMany(args: {
          where: {
            contractVersionId: { in: string[] };
          };
          select: {
            id: true;
            contractVersionId: true;
            contractId: true;
            projectId: true;
            takeoverStatus: true;
            historicalBalanceConfirmedAt?: true;
          };
        }): Promise<Array<{
          id: string;
          contractVersionId: string;
          contractId: string;
          projectId: string;
          takeoverStatus: string;
          historicalBalanceConfirmedAt?: Date | null;
        }>>;
      };
    }).contractTakeover;
    if (!client) return [];
    return client.findMany({
      where: {
        contractVersionId: { in: contractVersionIds }
      },
      select: {
        id: true,
        contractVersionId: true,
        contractId: true,
        projectId: true,
        takeoverStatus: true,
        ...(includeBalanceConfirmed ? { historicalBalanceConfirmedAt: true } : {})
      }
    });
  }

  private async historicalTakeoverReadableProjectIds(
    actorUserId: string,
    visibleProjectIds: string[]
  ): Promise<Set<string>> {
    if (!this.projectVisibility || !visibleProjectIds.length) return new Set();
    const roleKeysByProject = await this.projectVisibility.effectiveRoleKeysByProject(
      actorUserId,
      visibleProjectIds
    );
    return new Set(visibleProjectIds.filter((projectId) =>
      (roleKeysByProject.get(projectId) ?? []).some((roleKey) =>
        HISTORICAL_TAKEOVER_READ_ROLES.has(roleKey)
      )
    ));
  }

  private contractTakeoverLedgerProjection(
    contract: { id: string; projectId: string; source?: string | null },
    version: { id: string; contractId: string; changeType?: string | null },
    takeover: {
      id: string;
      contractVersionId: string;
      contractId: string;
      projectId: string;
      takeoverStatus: string;
    } | undefined,
    canReadTakeover: boolean
  ): Record<string, unknown> {
    const hasTakeoverRelation = Boolean(takeover);
    const hasExactTakeoverRelation = Boolean(
      takeover &&
      takeover.contractVersionId === version.id &&
      takeover.contractId === version.contractId &&
      takeover.contractId === contract.id &&
      takeover.projectId === contract.projectId
    );
    const hasHistoricalMarker =
      version.changeType === "historical_takeover" ||
      (contract.source === "historical_takeover" &&
        (hasExactTakeoverRelation || version.changeType === "original"));
    const historicalTakeoverFlow = hasHistoricalMarker || hasTakeoverRelation;
    const takeoverRelationMismatch =
      hasHistoricalMarker !== hasExactTakeoverRelation ||
      (hasTakeoverRelation && !hasExactTakeoverRelation);
    const base = {
      projectId: contract.projectId,
      source: contract.source === "historical_takeover" ? "historical_takeover" : "system",
      changeType: version.changeType ?? null,
      historicalTakeoverFlow
    };
    if (!historicalTakeoverFlow) {
      return {
        ...base,
        takeoverId: null,
        takeoverStatus: null,
        takeoverReadable: false
      };
    }
    const historicalBase = {
      ...base,
      copyAvailable: false
    };
    if (!canReadTakeover) {
      return {
        ...historicalBase,
        currentNode: "历史合同接管",
        nodeTone: "default",
        pendingOwner: "专用工作台",
        ownerDepartment: "专用工作台",
        nextAction: "查看详情",
        takeoverReadable: false,
        workbenchEditable: false
      };
    }

    if (takeoverRelationMismatch) {
      return {
        ...historicalBase,
        takeoverReadable: true,
        takeoverRelationMismatch: true,
        currentNode: "接管关联异常",
        nodeTone: "danger",
        pendingOwner: "历史接管工作台",
        ownerDepartment: "历史接管工作台",
        nextAction: "检查接管关联",
        workbenchEditable: false
      };
    }

    const view = ({
      draft: {
        currentNode: "接管准备",
        nodeTone: "warning",
        pendingOwner: "接管责任人",
        nextAction: "继续接管"
      },
      needs_supplement: {
        currentNode: "待补充",
        nodeTone: "warning",
        pendingOwner: "接管责任人",
        nextAction: "补充接管资料"
      },
      pending_cashier: {
        currentNode: "待出纳填报",
        nodeTone: "primary",
        pendingOwner: "出纳",
        nextAction: "出纳填报"
      },
      pending_finance_review: {
        currentNode: "待财务主管复核",
        nodeTone: "primary",
        pendingOwner: "财务主管",
        nextAction: "财务复核"
      },
      pending_finance: {
        currentNode: "待财务核对",
        nodeTone: "primary",
        pendingOwner: "财务部",
        nextAction: "财务核对"
      },
      pending_review: {
        currentNode: "复核确认",
        nodeTone: "primary",
        pendingOwner: "合同部/财务部主管",
        nextAction: "继续复核"
      },
      confirmed: {
        currentNode: "已接管",
        nodeTone: "success",
        pendingOwner: "系统归档",
        nextAction: "查看接管台账"
      },
      voided: {
        currentNode: "已作废",
        nodeTone: "danger",
        pendingOwner: "系统归档",
        nextAction: "查看历史记录"
      },
      abandoned: {
        currentNode: "已放弃",
        nodeTone: "default",
        pendingOwner: "系统归档",
        nextAction: "查看合同详情"
      }
    } as const)[takeover?.takeoverStatus as "draft" | "needs_supplement" |
      "pending_cashier" | "pending_finance_review" |
      "pending_finance" | "pending_review" | "confirmed" | "voided" | "abandoned"] ?? {
      currentNode: "接管关联异常",
      nodeTone: "danger",
      pendingOwner: "历史接管工作台",
      nextAction: "检查接管关联"
    };
    return {
      ...historicalBase,
      takeoverId: takeover?.id ?? null,
      takeoverStatus: takeover?.takeoverStatus ?? null,
      takeoverReadable: true,
      takeoverRelationMismatch: false,
      ...view,
      ownerDepartment: view.pendingOwner,
      workbenchEditable: false
    };
  }

  /**
   * True only when the project-visibility service can actually resolve per
   * project role keys. Legacy callers without the service (or without the
   * resolver) keep the previous behavior instead of collapsing to `none`.
   */
  private ledgerRoleResolutionAvailable(): boolean {
    return Boolean(
      this.projectVisibility &&
      typeof this.projectVisibility.effectiveRoleKeysByProject === "function"
    );
  }

  /**
   * Resolves a user's contract read visibility from their role keys.
   *
   * IAM03 narrows sensitive reads to explicit contract duties. Other known
   * positions receive only the seven-field public summary unless this exact
   * contract has ownership, participation or a currently authorized review.
   */
  private async contractParticipantIds(
    contracts: Array<{id: string; projectId: string; ownerUserId?: string | null; contractTypeKey?: string | null}>,
    versions: Array<{id: string; contractId: string; status: string}>,
    roles: ReadonlyMap<string, readonly RoleKey[]>,
    actorId?: string,
    readClient: PrismaService | Prisma.TransactionClient = this.prisma
  ): Promise<Set<string>> {
    const result = new Set<string>();
    if (!actorId) return result;
    const restricted = contracts.filter(contract => this.getContractVisibilityLevel(roles.get(contract.projectId) ?? []) !== "full");
    if (!restricted.length) return result;
    if (typeof readClient.$queryRaw === "function") {
      const rows = await readClient.$queryRaw<Array<{contractId: string}>>(Prisma.sql`
        SELECT DISTINCT v."contractId" FROM "ContractVersion" v
        WHERE v."contractId" IN (${Prisma.join(restricted.map(contract => contract.id))}) AND (
          EXISTS (SELECT 1 FROM "AuditLog" a WHERE a."actorUserId" = ${actorId} AND
            ((a."businessType" = 'contract' AND a."businessId" = v."contractId" AND a."action" IN ('contract.draft.create','contract.draft.copy')) OR
             (a."businessType" = 'contract_version' AND a."businessId" = v."id" AND a."action" = 'contract.change_draft.create'))) OR
          EXISTS (SELECT 1 FROM "ApprovalInstance" i WHERE i."businessType" = 'contract_version' AND i."businessId" = v."id" AND
            (i."applicantUserId" = ${actorId}
              OR jsonb_path_exists(i."frozenNodes", '$.** ? (@ == $uid)', jsonb_build_object('uid', CAST(${actorId} AS text)))
              OR EXISTS (SELECT 1 FROM "ApprovalActionLog" a WHERE a."approvalInstanceId" = i."id"
              AND a."action" IN ('approve','reject','reject_previous','return_to_previous','return_to_applicant','transfer','delegate')
              AND (a."actorUserId" = ${actorId} OR a."representedUserId" = ${actorId})))) OR
          EXISTS (SELECT 1 FROM "ApprovalInstance" i2
            JOIN "ContractWorkCompletion" cw ON cw."id" = i2."businessId"
            WHERE i2."businessType" = 'contract_work_completion' AND cw."contractVersionId" = v."id" AND
              (cw."createdByUserId" = ${actorId} OR i2."applicantUserId" = ${actorId} OR
                EXISTS (SELECT 1 FROM "ApprovalActionLog" a2 WHERE a2."approvalInstanceId" = i2."id"
                  AND a2."action" IN ('approve','reject')
                  AND (a2."actorUserId" = ${actorId} OR a2."representedUserId" = ${actorId}))))
        )
      `);
      for (const row of rows ?? []) result.add(row.contractId);
    }
    for (const contract of restricted) {
      if (contract.ownerUserId === actorId) { result.add(contract.id); continue; }
      if (result.has(contract.id)) continue;
      const current = versions.find(version => version.contractId === contract.id && version.status === "in_approval");
      if (current && (await this.canReviewCurrentApproval("contract_version", current.id, contract.projectId, [...(roles.get(contract.projectId) ?? [])], actorId, undefined, readClient)).access.canAct) result.add(contract.id);
    }
    return result;
  }

  private getContractVisibilityLevel(
    roleKeys: readonly RoleKey[]
  ): ContractVisibilityLevel {
    const fullRoles: readonly RoleKey[] = [
      ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS.filter((role) => role !== "super_admin"),
      ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS
    ];
    if (roleKeys.some(role => fullRoles.includes(role))) return "full";
    return "none";
  }

  /**
   * Role-aware ledger visibility with a safe fallback for callers that cannot
   * resolve roles: when role resolution is unavailable the pre-Spec-9 full
   * rows behavior is kept instead of hiding every row.
   */
  private resolveLedgerVisibility(
    projectRoleKeys: readonly RoleKey[],
    contract?: {id: string; ownerUserId?: string | null; contractTypeKey?: string | null},
    actorId?: string,
    participantIds: ReadonlySet<string> = new Set()
  ): ContractVisibilityLevel {
    if (contract && actorId && (contract.ownerUserId === actorId || participantIds.has(contract.id))) return "full";
    if (contract && projectRoleKeys.includes("material_director") && ["material_purchase", "equipment_rental"].includes(contract.contractTypeKey ?? "")) return "full";
    if (actorId || this.ledgerRoleResolutionAvailable()) {
      return this.getContractVisibilityLevel(projectRoleKeys);
    }
    this.warnRoleResolutionFallback();
    return "full";
  }

  private roleResolutionFallbackWarned = false;

  private warnRoleResolutionFallback() {
    if (this.roleResolutionFallbackWarned) return;
    this.roleResolutionFallbackWarned = true;
    Logger.warn(
      "合同台账角色可见性解析不可用（projectVisibility 未配置），已回退为 full 全量可见；Spec-9 角色边界未生效。",
      ContractReadService.name
    );
  }

  /**
   * The employee public summary row. Exactly the seven spec-9 fields:
   * contract number, name, type, project, counterparty, effective date and
   * status. Amounts, payment terms, bills, body text, files, versions and
   * approval history are never projected for this role.
   */
  private async projectDirectPendingRows(
    rows: Record<string, unknown>[],
    versions: Array<{ id: string; contractId: string; draftData?: unknown }>,
    includeOriginalNumberState = false
  ) {
    const rowIds = new Set(rows.map(row => row.contractVersionId));
    const visible = versions.filter(version => rowIds.has(version.id));
    const numbers = await directPendingNumbers(this.prisma, visible);
    for (const row of rows) if (typeof row.contractVersionId === "string" && numbers.has(row.contractVersionId)) {
      const originalSignedNumber = numbers.get(row.contractVersionId);
      row.contractNo = directPendingNumberLabel(originalSignedNumber);
      const directDisplay = typeof row.status === "string" ? this.directPendingDisplay(row.status) : null;
      if (directDisplay) {
        row.currentNode = directDisplay.label;
        row.nextAction = directDisplay.nextAction;
      }
      if (includeOriginalNumberState) {
        row.originalSignedNumber = originalSignedNumber ?? null;
        row.originalSignedNumberState = originalSignedNumber === undefined ? "unavailable" : "available";
      }
      row.copyAvailable = false;
      const capabilities = row.contractLifecycleCapabilities;
      if (capabilities && typeof capabilities === "object" && !Array.isArray(capabilities)) row.contractLifecycleCapabilities = { ...capabilities, canSubmit: false, canPhysicallyDelete: false };
    }
  }

  private contractEmployeeSummaryRow(
    contract: {
      id: string; code: string | null; temporaryCode: string | null; name: string;
      projectId: string; counterparty: string; contractTypeKey?: string | null;
      createdAt?: Date; updatedAt?: Date;
    },
    version: { status: string; effectiveAt?: Date | null },
    project?: { name: string } | null
  ) {
    const createdTimestamp = contract.createdAt ?? contract.updatedAt;
    return {
      id: contract.code ?? contract.id,
      contractId: contract.id,
      contractNo: contract.code ?? contract.temporaryCode ?? contract.id,
      name: contract.name,
      project: project?.name ?? contract.projectId,
      counterparty: contract.counterparty,
      type: contract.contractTypeKey ?? "-",
      status: version.status,
      ...(createdTimestamp ? { createdAt: createdTimestamp.toISOString() } : {}),
      effectiveDate: version.effectiveAt
        ? version.effectiveAt.toLocaleDateString("zh-CN", {
            timeZone: "Asia/Shanghai"
          })
        : null,
      visibility: "summary" as const
    };
  }

  private async effectiveChangeAmountsByVersion(
    contracts: ReadonlyArray<{ id: string; projectId: string; voidedAt?: Date | null }>,
    versions: ReadonlyArray<{ id: string; contractId: string; versionNo?: number | null; status: string }>
  ): Promise<Map<string, { effectiveAmountYuan: Prisma.Decimal | null }>> {
    const latestEffectiveByContract = new Map<string, { id: string; versionNo: number }>();
    for (const version of versions) {
      if (version.status !== "effective") continue;
      const versionNo = version.versionNo ?? 1;
      const current = latestEffectiveByContract.get(version.contractId);
      if (!current || versionNo > current.versionNo) {
        latestEffectiveByContract.set(version.contractId, { id: version.id, versionNo });
      }
    }
    const targets: Array<{ versionId: string; projectId: string; contractId: string }> = [];
    for (const contract of contracts) {
      if (contract.voidedAt) continue;
      const latest = latestEffectiveByContract.get(contract.id);
      if (!latest) continue;
      targets.push({ versionId: latest.id, projectId: contract.projectId, contractId: contract.id });
    }
    if (!targets.length) return new Map();

    if (typeof this.effectiveFacts?.readEffectiveContractChangeAmounts === "function") {
      return this.effectiveFacts.readEffectiveContractChangeAmounts(targets);
    }

    const signedChangeClient = (this.prisma as unknown as {
      contractSignedChange?: {
        findMany?: (args: {
          where: {
            baseVersionId: { in: string[] };
            status: "approved";
          };
          orderBy: Array<{ baseVersionId: "asc" } | { sequenceNo: "desc" }>;
          select: {
            contractId: true;
            baseVersionId: true;
            status: true;
            sequenceNo: true;
            effectiveAmountYuan: true;
          };
        }) => Promise<Array<{
          contractId?: string;
          baseVersionId: string;
          status?: string;
          sequenceNo?: number;
          effectiveAmountYuan: Prisma.Decimal | string | number | null;
        }>>;
      };
    }).contractSignedChange;

    if (typeof signedChangeClient?.findMany !== "function") {
      return new Map();
    }

    const targetByVersionId = new Map(targets.map((target) => [target.versionId, target]));
    const rows = await signedChangeClient.findMany({
      where: {
        baseVersionId: { in: targets.map((target) => target.versionId) },
        status: "approved"
      },
      orderBy: [{ baseVersionId: "asc" }, { sequenceNo: "desc" }],
      select: {
        contractId: true,
        baseVersionId: true,
        status: true,
        sequenceNo: true,
        effectiveAmountYuan: true
      }
    });

    const latestByVersionId = new Map<string, { sequenceNo: number; effectiveAmountYuan: Prisma.Decimal | null }>();
    for (const row of rows ?? []) {
      const target = targetByVersionId.get(row.baseVersionId);
      if (!target) continue;
      if (row.contractId !== undefined && row.contractId !== target.contractId) continue;
      if (row.status !== undefined && row.status !== "approved") continue;
      const sequenceNo = row.sequenceNo ?? 0;
      const existing = latestByVersionId.get(row.baseVersionId);
      if (existing && existing.sequenceNo >= sequenceNo) continue;
      const effectiveAmountYuan = row.effectiveAmountYuan == null
        ? null
        : row.effectiveAmountYuan instanceof Prisma.Decimal
          ? row.effectiveAmountYuan
          : new Prisma.Decimal(row.effectiveAmountYuan);
      latestByVersionId.set(row.baseVersionId, { sequenceNo, effectiveAmountYuan });
    }

    return new Map(
      [...latestByVersionId.entries()].map(([versionId, value]) => [
        versionId,
        { effectiveAmountYuan: value.effectiveAmountYuan }
      ])
    );
  }

  private readHistoricalUpwardAffiliateName(draftData: unknown): string | null {
    const authority = recordValue(recordValue(draftData).historicalUpwardAuthority);
    const affiliate = recordValue(authority.affiliate);
    return typeof affiliate.name === "string" && affiliate.name.trim()
      ? affiliate.name.trim()
      : null;
  }

  private readSimpleFormPartyAName(draftData: unknown): string | null {
    const simpleForm = recordValue(recordValue(draftData)[SIMPLE_FORM_KEY]);
    const partyA = recordValue(simpleForm.partyA);
    return typeof partyA.name === "string" && partyA.name.trim()
      ? partyA.name.trim()
      : null;
  }

  private readSimpleFormAmountYuan(draftData: unknown): string | null {
    const simpleForm = recordValue(recordValue(draftData)[SIMPLE_FORM_KEY]);
    const raw = simpleForm.amountYuan;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return new Prisma.Decimal(raw).toFixed(4);
    }
    if (typeof raw === "string" && raw.trim() && Number.isFinite(Number(raw.trim()))) {
      return new Prisma.Decimal(raw.trim()).toFixed(4);
    }
    return null;
  }

  private async pendingV2ArchiveReviewVersionIds(
    versions: ReadonlyArray<{ id: string; status: string; numericProtocolVersion?: number | null }>
  ): Promise<Set<string>> {
    const candidateIds = [
      ...new Set(
        versions
          .filter(
            (item) =>
              item.numericProtocolVersion === 2 &&
              item.status === "seal_approved_pending_archive"
          )
          .map((item) => item.id)
      )
    ];
    if (!candidateIds.length) return new Set();
    const reviewClient = (this.prisma as unknown as {
      contractV2ArchiveReview?: {
        findMany?: Prisma.TransactionClient["contractV2ArchiveReview"]["findMany"];
      };
    }).contractV2ArchiveReview;
    if (typeof reviewClient?.findMany !== "function") return new Set();
    const rows = await reviewClient.findMany({
      where: { contractVersionId: { in: candidateIds }, status: "pending_confirm" },
      select: { contractVersionId: true }
    });
    return new Set(rows.map((row) => row.contractVersionId));
  }

  private contractLedgerRow(
    contract: {
      id: string; code: string | null; temporaryCode: string | null; name: string;
      projectId: string; counterparty: string; contractTypeKey?: string | null;
      companyEntityName?: string | null;
      createdAt?: Date; updatedAt: Date;
    },
    version: {
      id: string; status: string; versionNo: number; amountCents: bigint;
      amountLimitType?: string | null; pricingNature?: string | null;
      settlementMode?: string | null;
      numericProtocolVersion?: number; amountYuan?: { toFixed(scale: number): string } | null;
      companyEntityNameSnapshot?: string | null; affiliateNameSnapshot?: string | null;
      draftData?: unknown;
    } & ContractSigningIdentity,
    termsVersion?: { versionNo: number } | null,
    project?: { name: string } | null,
    lifecycle: Record<string, unknown> = {},
    numericProtocol?: string,
    effectiveChangeAmount?: { effectiveAmountYuan: { toFixed(scale: number): string } | null }
  ) {
    const status = this.statusView(version.status);
    const nextAction = this.nextActionLabel(version.status);
    const pendingOwner = this.currentOwnerLabel(version.status);
    const isUpward =
      version.signingSubjectType === "upward" ||
      isHistoricalUpwardDraft((version.draftData ?? null) as Prisma.JsonValue);
    const signingParty = version.signingSubjectType === "affiliate" || isUpward
      ? (version.affiliateNameSnapshot?.trim() ||
          this.readHistoricalUpwardAffiliateName(version.draftData) ||
          this.readSimpleFormPartyAName(version.draftData))
      : (version.companyEntityNameSnapshot?.trim() ||
          contract.companyEntityName?.trim() ||
          this.readSimpleFormPartyAName(version.draftData));
    const createdAt = (contract.createdAt ?? contract.updatedAt).toISOString();
    return {
      id: contract.code ?? contract.id,
      contractId: contract.id,
      projectId: contract.projectId,
      contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(version)],
      contractNo: contract.code ?? contract.temporaryCode ?? contract.id,
      name: contract.name,
      project: project?.name ?? contract.projectId,
      signingParty: signingParty?.trim() || "待确定",
      counterparty: contract.counterparty,
      typePricing: this.contractTypePricingLabel(
        contract.contractTypeKey,
        version.pricingNature,
        version.settlementMode,
        downstreamContractRelationship(version) === "upward"
          ? "upward"
          : downstreamContractRelationship(version) === "outside"
            ? "outside"
            : "inside"
      ),
      amount: this.formatContractAmount(version, numericProtocol, effectiveChangeAmount),
      amountYuan: this.contractAmountYuan(version, numericProtocol, effectiveChangeAmount),
      occurredAt: contract.updatedAt.toISOString(),
      createdAt,
      version: `v${version.versionNo}`,
      status: version.status,
      currentNode: nextAction,
      nodeTone: status.tone,
      ownerDepartment: pendingOwner,
      pendingOwner,
      stalledFor: this.stalledFor(contract.updatedAt),
      returnReason: this.returnReason(version.status),
      nextAction,
      updatedAt: this.date(contract.updatedAt),
      paymentTermsVersion: termsVersion ? `v${termsVersion.versionNo}` : "-",
      ...lifecycle
    };
  }

  /**
   * 合同金额的原始数值（元，四位小数）。
   *
   * 框架不设总价或新数值协议下金额未确定时返回 `null`，由导出保持空白
   * 或业务文案，绝不写成 `0`（A01/NUM-05）。
   */
  private contractAmountYuan(version: {
    amountCents: bigint;
    amountLimitType?: string | null;
    pricingNature?: string | null;
    numericProtocolVersion?: number;
    amountYuan?: { toFixed(scale: number): string } | null;
    draftData?: unknown;
  }, numericProtocol?: string, effectiveChangeAmount?: { effectiveAmountYuan: { toFixed(scale: number): string } | null }): string | null {
    assertContractDraftNumericProtocol(version, numericProtocol);
    if (
      version.amountLimitType === "unlimited" ||
      version.amountLimitType === "uncapped"
    ) {
      return null;
    }
    if (effectiveChangeAmount !== undefined) {
      return effectiveChangeAmount.effectiveAmountYuan == null
        ? null
        : effectiveChangeAmount.effectiveAmountYuan.toFixed(4);
    }
    if (version.numericProtocolVersion === 2) {
      if (version.amountYuan != null) {
        return version.amountYuan.toFixed(4);
      }
      const fallbackAmountYuan = this.readSimpleFormAmountYuan(version.draftData);
      if (fallbackAmountYuan !== null) {
        return fallbackAmountYuan;
      }
      return version.amountCents > 0n
        ? formatMoneyCentsAsPlainYuan(dbMoneyToBigInt(version.amountCents, "合同金额"))
        : null;
    }
    return formatMoneyCentsAsPlainYuan(dbMoneyToBigInt(version.amountCents, "合同金额"));
  }


  private lifecycleCount(
    contracts: Array<{
      id: string;
      projectId: string;
      ownerUserId: string | null;
      voidedAt: Date | null;
      contractTypeKey?: string | null;
    }>,
    versionsByContract: Map<string, Array<{ id: string; status: string }>>,
    lifecycleByVersion: ReadonlyMap<
      string,
      ContractDraftLifecycleClassification
    >,
    actorUserId: string,
    view: DraftLedgerView,
    roleKeysByProject: ReadonlyMap<string, readonly RoleKey[]>,
    participantIds: ReadonlySet<string> = new Set()
  ) {
    return contracts.filter((contract) => {
      const projectRoleKeys = roleKeysByProject.get(contract.projectId) ?? [];
      const visibility = this.resolveLedgerVisibility(projectRoleKeys, contract, actorUserId, participantIds);
      if (visibility === "none") return false;
      const views = projectContractDraftLifecycleViews(
        contract,
        versionsByContract.get(contract.id) ?? [],
        lifecycleByVersion,
        actorUserId,
        projectRoleKeys
      );
      if (!views.matches[view]) return false;
      const matchedVersion = views.versionByView[view];
      if (view === "formal_ledger" && matchedVersion && isBridgedChangeSupplementCarrier(contract, matchedVersion)) {
        return false;
      }
      if (visibility === "summary") {
        const rowVersion = views.versionByView[view];
        return Boolean(
          rowVersion &&
          contract.voidedAt == null &&
          lifecycleByVersion.get(rowVersion.id)?.contractLifecycleStage ===
            "protected_formal"
        );
      }
      return true;
    }).length;
  }

  private currentWorkbenchVersion<V extends { id: string; status: string }>(
    versions: V[],
    view: ContractWorkbenchView,
    lifecycleByVersion: ReadonlyMap<string, ContractDraftLifecycleClassification>,
    pendingVersionIds: ReadonlySet<string>
  ): V | undefined {
    const candidates = versions.filter((version) =>
      !["deleting", "ended_retained"].includes(
        lifecycleByVersion.get(version.id)?.contractLifecycleStage ?? ""
      )
    );
    if (view === "all") return candidates[0];
    if (view === "my_drafts") {
      return candidates.find((version) =>
        lifecycleByVersion.get(version.id)?.contractLifecycleStage === "unsubmitted_draft"
      );
    }
    if (view === "pending_action") {
      return candidates.find((version) => pendingVersionIds.has(version.id)) ??
        candidates.find((version) =>
          lifecycleByVersion.get(version.id)?.contractLifecycleStage === "returned_editable"
        );
    }
    if (view === "in_approval") {
      return candidates.find((version) => ["in_approval", "approval_pending"].includes(version.status));
    }
    if (view === "pending_seal") {
      return candidates.find((version) => ["approved", "approved_pending_seal", "in_seal"].includes(version.status));
    }
    if (view === "pending_archive") {
      return candidates.find((version) => [
        "seal_approved_pending_archive",
        "pending_archive_confirm",
        "sealed_pending_archive"
      ].includes(version.status));
    }
    return candidates.find((version) => version.status === "effective");
  }

  private matchesWorkbenchView(
    view: ContractWorkbenchView,
    version: { id: string; status: string },
    draftLifecycle: ContractDraftLifecycleClassification,
    ownerUserId: string | null,
    actorUserId: string,
    pendingVersionIds: ReadonlySet<string>,
    projectRoleKeys: readonly RoleKey[]
  ) {
    const { status } = version;
    if (!draftLifecycle.capabilities.canView) return false;
    if (draftLifecycle.contractLifecycleStage === "ended_retained") return false;
    if (
      (draftLifecycle.contractLifecycleStage === "unsubmitted_draft" ||
        draftLifecycle.contractLifecycleStage === "returned_editable") &&
      ownerUserId !== actorUserId &&
      !canReadContractDraftAsDirector(projectRoleKeys)
    ) {
      return false;
    }
    if (view === "all") return true;
    if (view === "pending_action") {
      return pendingVersionIds.has(version.id) ||
        (draftLifecycle.contractLifecycleStage === "returned_editable" && ownerUserId === actorUserId);
    }
    if (view === "my_drafts") {
      return status === "draft" &&
        draftLifecycle.contractLifecycleStage === "unsubmitted_draft" &&
        ownerUserId === actorUserId;
    }
    if (view === "in_approval") return ["in_approval", "approval_pending"].includes(status);
    if (view === "pending_seal") return ["approved", "approved_pending_seal", "in_seal"].includes(status);
    if (view === "pending_archive") {
      return ["seal_approved_pending_archive", "pending_archive_confirm", "sealed_pending_archive"].includes(status);
    }
    return status === "effective";
  }

  private page(raw?: string | number) {
    const parsed = typeof raw === "number" ? raw : Number(raw ?? 1);
    return Number.isFinite(parsed) ? Math.max(1, Math.trunc(parsed)) : 1;
  }

  private pageSize(raw?: string | number) {
    const parsed = typeof raw === "number" ? raw : Number(raw ?? 20);
    return Number.isFinite(parsed) ? Math.min(100, Math.max(1, Math.trunc(parsed))) : 20;
  }

  private limit(rawLimit?: string | number) {
    const parsed = typeof rawLimit === "number" ? rawLimit : Number(rawLimit ?? 100);
    if (!Number.isFinite(parsed)) return 100;
    return Math.min(Math.max(Math.trunc(parsed), 1), 200);
  }

  private centsValue(amountCents: bigint): string {
    return moneyCentsToApi(dbMoneyToBigInt(amountCents, "合同金额"));
  }

  private date(value: Date) {
    return value.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
  }
}

/**
 * 导出金额值：已知金额用原始数值，未知金额保留「待确定/无固定总价/不设合同总价」
 * 业务文案或空白，绝不补 0（A01/NUM-05）。
 */
function contractExportAmountValue(
  amountYuan: unknown,
  amountDisplay: unknown
): string | null {
  if (typeof amountYuan === "string" && amountYuan.trim().length > 0) {
    return amountYuan;
  }
  if (amountYuan === null) {
    return typeof amountDisplay === "string" &&
      /待确定|不设合同总价|无固定总价/u.test(amountDisplay)
      ? amountDisplay
      : null;
  }
  return typeof amountDisplay === "string" && amountDisplay.trim().length > 0
    ? amountDisplay
    : null;
}
