import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma, type Contract, type ContractTakeover, type ContractVersion } from "@prisma/client";
import { open, rm } from "node:fs/promises";
import {
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  isSettlementRequiredContract,
  type RoleKey
} from "@jiangkong/shared-domain";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { recordValue } from "../contract-html-document/contract-html-document.types";
import { contractProxyPaidForContract } from "../contract-ledger/contract-proxy-capacity";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { isContractCounterpartyScan } from "../file/contract-rich-body-file";
import { assertCanBindPrivateFileInTransaction } from "../file/file-business-binding";
import { FileService } from "../file/file.service";
import { normalizeUploadedOriginalName, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan } from "../money/decimal-money";
import { isWithinPostgresBigIntRange } from "../money/money-storage-range";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import { resolveContractAdvanceLimitCents } from "../payment/contract-advance-capacity";
import { settlementStatusForNetPaid } from "../payment/payment-financial-facts";
import { SETTLEMENT_CAPACITY_PAYMENT_STATUSES } from "../payment/settlement-payment-capacity";
import { paymentRequestOutstandingCents } from "../payment/signed-settlement-payment-capacity";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { loadConvertedTemporaryAdvanceForContract } from "../temporary-contract-advance/temporary-contract-advance-capacity";
import {
  SIMPLE_TAKEOVER_KEY,
  normalizeSimpleTakeoverMetadata,
  simpleText,
  type SimpleTakeoverMetadata
} from "./contract-simple-takeover.types";
import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  ContractTakeoverHistoricalPaymentOperatingSourceAdapter,
  SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
  simpleTakeoverOpeningPaidCorrectionSourceBusinessId,
  simpleTakeoverOpeningPaidSourceBusinessId
} from "./contract-takeover-operating-source.adapter";
import { isHistoricalUpwardDraft } from "./historical-upward-authority";
import type {
  ReviewSimpleTakeoverOpeningPaidCorrectionDto,
  SubmitSimpleTakeoverOpeningPaidCorrectionDto
} from "./dto/simple-takeover-opening-paid-correction.dto";

type Tx = Prisma.TransactionClient;
type TakeoverScope = {
  takeover: ContractTakeover;
  contract: Contract;
  version: ContractVersion;
  contractRelationship: "in_ledger" | "affiliate" | "upward";
  isSettlementContract: boolean;
};

type OpeningPaidOperatingMode =
  | "settlement_payable_offset"
  | "advance_opening_paid"
  | "generic_historical_cost"
  | "upward_receivable_offset"
  | "none";

const SETTLEMENT_CONTRACT_TYPE_KEYS = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement"
]);

const SUBMIT_ROLE_KEYS = new Set<string>(["finance_staff", "finance_director"]);
const REVIEW_ROLE_KEYS = new Set<string>(["finance_director"]);

export interface SimpleOpeningPaidCorrectionView {
  id: string;
  takeoverId: string;
  projectId: string;
  status: "submitted" | "confirmed" | "rejected";
  targetRevision: number;
  beforeTotalPaidCents: string;
  beforeNormalPaidCents: string;
  beforeAdvancePaidCents: string;
  afterTotalPaidCents: string;
  afterNormalPaidCents: string;
  afterAdvancePaidCents: string;
  deltaTotalCents: string;
  deltaNormalCents: string;
  deltaAdvanceCents: string;
  reason: string;
  attachmentFileId: string;
  attachmentFileName: string | null;
  createdByUserId: string;
  createdByName: string;
  submittedAt: string | null;
  reviewedByUserId: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  appliedAt: string | null;
  requiresSelfReview: boolean;
  canReview: boolean;
  createdAt: string;
}

export interface SimpleOpeningPaidCorrectionListResult {
  takeoverId: string;
  contractId: string;
  projectId: string;
  contractRelationship: "in_ledger" | "affiliate" | "upward";
  isSettlementContract: boolean;
  currentHistoricalSettledCents: string;
  currentHistoricalPaidCents: string;
  currentHistoricalAdvancePaidCents: string;
  currentHistoricalAdvanceDeductedCents: string;
  currentHistoricalPaidTotalCents: string;
  currentHistoricalPaidYuan: number;
  contractAmountCents: string | null;
  systemOccupiedCents: string;
  maxAllowedHistoricalPaidCents: string | null;
  minAllowedHistoricalPaidCents: string;
  canSubmit: boolean;
  canReview: boolean;
  hasPendingCorrection: boolean;
  items: SimpleOpeningPaidCorrectionView[];
}

function parseNonNegativeCents(raw: string | undefined, label: string): bigint {
  const clean = raw?.trim() ?? "";
  if (!/^(?:0|[1-9]\d*)$/u.test(clean)) {
    throw new BadRequestException(`${label}格式不正确，请填写非负金额（元）`);
  }
  const amount = BigInt(clean);
  if (!isWithinPostgresBigIntRange(amount) || amount < 0n) {
    throw new BadRequestException(`${label}超出系统可保存范围`);
  }
  return amount;
}

function resolveContractRelationship(
  version: Pick<ContractVersion, "signingSubjectType" | "draftData">
): "in_ledger" | "affiliate" | "upward" {
  const draft = recordValue(version.draftData);
  const simpleForm = recordValue(draft.simpleForm);
  if (
    isHistoricalUpwardDraft(version.draftData) ||
    version.signingSubjectType === "upward" ||
    draft.relationship === "upward" ||
    simpleForm.contractRelationship === "upward"
  ) {
    return "upward";
  }
  if (
    version.signingSubjectType === "affiliate" ||
    draft.relationship === "outside" ||
    simpleForm.contractRelationship === "affiliate"
  ) {
    return "affiliate";
  }
  return "in_ledger";
}

function splitOpeningPaid(
  totalPaidCents: bigint,
  historicalSettledCents: bigint,
  isSettlementContract: boolean
) {
  if (!isSettlementContract) {
    return { normalPaidCents: totalPaidCents, advancePaidCents: 0n };
  }
  const normalPaidCents =
    totalPaidCents < historicalSettledCents ? totalPaidCents : historicalSettledCents;
  const advancePaidCents = totalPaidCents - normalPaidCents;
  return { normalPaidCents, advancePaidCents };
}

function resolveOperatingMode(
  contractRelationship: "in_ledger" | "affiliate" | "upward",
  isSettlementContract: boolean,
  historicalInitialSettlementId: string | null
): OpeningPaidOperatingMode {
  if (contractRelationship === "upward") {
    return isSettlementContract && historicalInitialSettlementId
      ? "upward_receivable_offset"
      : "none";
  }
  if (isSettlementContract) {
    return historicalInitialSettlementId
      ? "settlement_payable_offset"
      : "advance_opening_paid";
  }
  return "generic_historical_cost";
}

function jsonStringField(value: Prisma.JsonValue | null, key: string, fallback = "0"): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fallback;
  const raw = (value as Record<string, unknown>)[key];
  return typeof raw === "string" && /^-?(?:0|[1-9]\d*)$/u.test(raw) ? raw : fallback;
}

function absoluteBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

@Injectable()
export class ContractSimpleTakeoverCorrectionService {
  private readonly operatingAdapter =
    new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();

  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly files: FileService,
    private readonly audit: AuditService,
    private readonly freeze: OperationalWriteFreezeService,
    @Optional() private readonly auth?: AuthService,
    @Optional()
    @Inject(OperatingLedgerService)
    private readonly operatingLedger?: OperatingLedgerService,
    @Optional()
    private readonly independentNotices?: IndependentRejectionNotificationService,
    @Optional()
    private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  async list(
    takeoverId: string,
    actorUserId: string
  ): Promise<SimpleOpeningPaidCorrectionListResult> {
    return this.prisma.$transaction(
      async (tx) => {
        const scope = await this.loadConfirmedSimpleScope(tx, takeoverId);
        const { roles, isSuperAdmin } = await this.assertCanRead(
          tx,
          scope.takeover.projectId,
          actorUserId
        );
        const bounds = await this.evaluateBounds(tx, scope, false);
        const rows = await tx.contractTakeoverCorrection.findMany({
          where: {
            takeoverId: scope.takeover.id,
            schemaVersion: 1,
            correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        });
        const hasPendingCorrection = rows.some((row) => row.status === "submitted");
        const canSubmit =
          !isSuperAdmin &&
          !hasPendingCorrection &&
          roles.some((role) => SUBMIT_ROLE_KEYS.has(role));
        const canReview =
          !isSuperAdmin && roles.some((role) => REVIEW_ROLE_KEYS.has(role));

        const items = await this.hydrateViews(tx, rows, actorUserId, canReview);
        const currentTotal =
          dbMoneyToBigInt(scope.takeover.historicalPaidCents, "历史已付金额") +
          dbMoneyToBigInt(scope.takeover.historicalAdvancePaidCents ?? 0n, "历史预付金额");

        return {
          takeoverId: scope.takeover.id,
          contractId: scope.contract.id,
          projectId: scope.takeover.projectId,
          contractRelationship: scope.contractRelationship,
          isSettlementContract: scope.isSettlementContract,
          currentHistoricalSettledCents: scope.takeover.historicalSettledCents.toString(),
          currentHistoricalPaidCents: scope.takeover.historicalPaidCents.toString(),
          currentHistoricalAdvancePaidCents: (
            scope.takeover.historicalAdvancePaidCents ?? 0n
          ).toString(),
          currentHistoricalAdvanceDeductedCents: (
            scope.takeover.historicalAdvanceDeductedCents ?? 0n
          ).toString(),
          currentHistoricalPaidTotalCents: currentTotal.toString(),
          currentHistoricalPaidYuan: Number(currentTotal) / 100,
          contractAmountCents:
            bounds.contractAmountCents !== null
              ? bounds.contractAmountCents.toString()
              : null,
          systemOccupiedCents: bounds.systemOccupiedCents.toString(),
          maxAllowedHistoricalPaidCents:
            bounds.maxAllowedHistoricalPaidCents !== null
              ? bounds.maxAllowedHistoricalPaidCents.toString()
              : null,
          minAllowedHistoricalPaidCents: bounds.minAllowedHistoricalPaidCents.toString(),
          canSubmit,
          canReview,
          hasPendingCorrection,
          items
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  async uploadAttachment(
    takeoverId: string,
    actorUserId: string,
    upload: DiskOrMemoryUploadedFile | undefined
  ) {
    const invalidFileError = () =>
      new BadRequestException("请上传有效的 PDF、JPG、PNG 或 WebP 更正依据附件");
    if (!upload) throw invalidFileError();

    const cleanupTempUpload = async () => {
      if (upload.path) {
        await rm(upload.path, { force: true }).catch(() => undefined);
      }
    };

    const assertCanUpload = async () => {
      await this.prisma.$transaction(async (tx) => {
        const scope = await this.loadConfirmedSimpleScope(tx, takeoverId);
        await this.assertSubmitRole(tx, scope.takeover.projectId, actorUserId);
      });
    };

    if (upload.path) {
      let validFile = false;
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(upload.path, "r");
        const stat = await handle.stat();
        const header = Buffer.alloc(512);
        const { bytesRead } = await handle.read(header, 0, 512, 0);
        validFile =
          stat.isFile() &&
          stat.size === upload.size &&
          isContractCounterpartyScan(upload.mimetype, header.subarray(0, bytesRead));
      } catch {
        validFile = false;
      } finally {
        await handle?.close().catch(() => undefined);
      }
      if (!validFile) {
        await cleanupTempUpload();
        throw invalidFileError();
      }
      try {
        this.freeze.assertCanWrite("files");
        await assertCanUpload();
      } catch (error) {
        await cleanupTempUpload();
        throw error;
      }
      const uploaded = await this.files.uploadPrivateFileFromTempFile({
        originalName: normalizeUploadedOriginalName(upload.originalname),
        mimeType: upload.mimetype,
        sizeBytes: upload.size,
        uploadedByUserId: actorUserId,
        tempFilePath: upload.path
      });
      return {
        fileId: uploaded.id,
        originalName: uploaded.originalName,
        mimeType: uploaded.mimeType,
        sizeBytes: uploaded.sizeBytes,
        createdAt: uploaded.createdAt.toISOString()
      };
    }

    if (
      !upload.buffer ||
      upload.size !== upload.buffer.length ||
      !isContractCounterpartyScan(upload.mimetype, upload.buffer)
    ) {
      throw invalidFileError();
    }
    this.freeze.assertCanWrite("files");
    await assertCanUpload();
    const uploaded = await this.files.uploadPrivateFile({
      originalName: normalizeUploadedOriginalName(upload.originalname),
      mimeType: upload.mimetype,
      sizeBytes: upload.size,
      uploadedByUserId: actorUserId,
      buffer: upload.buffer
    });
    return {
      fileId: uploaded.id,
      originalName: uploaded.originalName,
      mimeType: uploaded.mimeType,
      sizeBytes: uploaded.sizeBytes,
      createdAt: uploaded.createdAt.toISOString()
    };
  }

  async readAttachment(
    takeoverId: string,
    correctionId: string,
    actorUserId: string
  ) {
    const result = await this.prisma.$transaction(
      async (tx) => {
        const scope = await this.loadConfirmedSimpleScope(tx, takeoverId);
        await this.assertCanRead(tx, scope.takeover.projectId, actorUserId);
        const correction = await tx.contractTakeoverCorrection.findUnique({
          where: { id: correctionId }
        });
        if (
          !correction ||
          correction.takeoverId !== scope.takeover.id ||
          correction.schemaVersion !== 1 ||
          correction.correctionType !== SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE ||
          !correction.attachmentFileId
        ) {
          throw new NotFoundException("未找到该历史已付更正的依据附件");
        }
        const fileObj = await tx.fileObject.findUnique({
          where: { id: correction.attachmentFileId }
        });
        if (!fileObj) throw new NotFoundException("更正依据附件不存在或已清理");
        const { buffer } = await this.files.getFileBuffer(fileObj.id, tx);
        await this.audit.record(tx, {
          actorUserId,
          action: "contract_takeover.simple_opening_paid_correction.attachment.read",
          businessType: "contract_takeover",
          businessId: scope.takeover.id,
          metadata: {
            correctionId: correction.id,
            fileId: fileObj.id,
            originalName: fileObj.originalName,
            sizeBytes: fileObj.sizeBytes
          }
        });
        return {
          buffer,
          fileName: fileObj.originalName,
          mimeType: fileObj.mimeType,
          sizeBytes: fileObj.sizeBytes
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
    if (this.downloadAnomalyMonitor) {
      void this.downloadAnomalyMonitor
        .recordDownloadAndInspect({
          actorUserId,
          fileCount: 1,
          totalBytes: result.sizeBytes ?? result.buffer.length,
          source: "file_download",
          targetLabel: result.fileName
        })
        .catch(() => undefined);
    }
    return {
      buffer: result.buffer,
      fileName: result.fileName,
      mimeType: result.mimeType
    };
  }

  async submit(
    takeoverId: string,
    actorUserId: string,
    input: SubmitSimpleTakeoverOpeningPaidCorrectionDto
  ) {
    const correctedTotalCents = parseNonNegativeCents(
      input.correctedHistoricalPaidCents,
      "更正后的历史已付/已收金额"
    );
    const reason = simpleText(input.reason);
    if (!reason) throw new BadRequestException("请填写更正原因");
    const attachmentFileId = simpleText(input.attachmentFileId);
    if (!attachmentFileId) throw new BadRequestException("请上传独占的更正依据附件");
    const applicationIdempotencyKey = simpleText(input.applicationIdempotencyKey);
    if (!applicationIdempotencyKey || applicationIdempotencyKey.length < 8) {
      throw new BadRequestException("更正申请幂等键长度不能少于 8 位");
    }

    const txResult = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        const scope = await this.lockConfirmedSimpleScope(tx, takeoverId);
        const roles = await this.assertSubmitRole(
          tx,
          scope.takeover.projectId,
          actorUserId
        );

        const existing = await tx.contractTakeoverCorrection.findUnique({
          where: { applicationIdempotencyKey }
        });
        if (existing) {
          if (
            existing.takeoverId !== scope.takeover.id ||
            existing.schemaVersion !== 1 ||
            existing.correctionType !== SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE
          ) {
            throw new ConflictException("更正申请幂等键已用于其他历史更正");
          }
          if (existing.createdByUserId !== actorUserId) {
            throw new ConflictException("更正申请幂等键已由其他发起人使用，请重新发起更正");
          }
          const existingAfterTotal = jsonStringField(existing.afterSnapshot, "totalPaidCents", "-1");
          if (
            existingAfterTotal !== correctedTotalCents.toString() ||
            existing.reason !== reason ||
            existing.attachmentFileId !== attachmentFileId
          ) {
            throw new ConflictException("更正申请幂等键已用于不同更正内容，请刷新后重试");
          }
          const canReview = roles.some((role) => REVIEW_ROLE_KEYS.has(role));
          const [view] = await this.hydrateViews(tx, [existing], actorUserId, canReview);
          return { view, repeated: true as const, notifyDirectors: false };
        }

        const open = await tx.contractTakeoverCorrection.findFirst({
          where: {
            takeoverId: scope.takeover.id,
            schemaVersion: 1,
            correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
            status: "submitted"
          },
          select: { id: true }
        });
        if (open) {
          throw new ConflictException(
            "该历史合同已有待财务主管复核的已付金额更正申请，请等待处理或由财务主管先驳回"
          );
        }

        await assertCanBindPrivateFileInTransaction(tx, {
          fileId: attachmentFileId,
          actorUserId,
          notFoundError: () =>
            new BadRequestException("更正依据附件不存在或当前不可用，请重新上传"),
          inactiveError: () =>
            new BadRequestException("更正依据附件不存在或当前不可用，请重新上传"),
          forbiddenError: () =>
            new ForbiddenException("更正依据附件必须由当前发起人本人上传"),
          alreadyBoundError: () =>
            new BadRequestException("该文件已用于其他业务，请重新上传专用的更正依据附件")
        });

        const transition = await this.validateAndComputeTransition(
          tx,
          scope,
          correctedTotalCents
        );

        const confirmedCount = await tx.contractTakeoverCorrection.count({
          where: {
            takeoverId: scope.takeover.id,
            schemaVersion: 1,
            correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
            status: "confirmed"
          }
        });
        const now = new Date();
        const correction = await tx.contractTakeoverCorrection.create({
          data: {
            projectId: scope.takeover.projectId,
            takeoverId: scope.takeover.id,
            schemaVersion: 1,
            correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
            correctionScope: "historical_payment",
            correctionOperation: "correction",
            status: "submitted",
            targetRevision: confirmedCount + 1,
            beforeSnapshot: {
              totalPaidCents: transition.beforeTotalCents.toString(),
              normalPaidCents: transition.beforeNormalCents.toString(),
              advancePaidCents: transition.beforeAdvanceCents.toString(),
              historicalSettledCents: transition.historicalSettledCents.toString(),
              contractRelationship: scope.contractRelationship,
              isSettlementContract: scope.isSettlementContract,
              mode: transition.operatingMode
            },
            deltaSnapshot: {
              amountCents: transition.totalDeltaCents.toString(),
              totalDeltaCents: transition.totalDeltaCents.toString(),
              normalDeltaCents: transition.normalDeltaCents.toString(),
              advanceDeltaCents: transition.advanceDeltaCents.toString(),
              bookingDeltaCents: transition.bookingDeltaCents.toString(),
              mode: transition.operatingMode
            },
            afterSnapshot: {
              totalPaidCents: transition.afterTotalCents.toString(),
              normalPaidCents: transition.afterNormalCents.toString(),
              advancePaidCents: transition.afterAdvanceCents.toString()
            },
            reason,
            responsibleUserId: actorUserId,
            attachmentFileId,
            createdByUserId: actorUserId,
            submittedByUserId: actorUserId,
            submittedAt: now,
            applicationIdempotencyKey
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "contract_takeover.simple_opening_paid_correction.submit",
          businessType: "contract_takeover",
          businessId: scope.takeover.id,
          metadata: {
            correctionId: correction.id,
            projectId: scope.takeover.projectId,
            contractId: scope.contract.id,
            beforeTotalPaidCents: transition.beforeTotalCents.toString(),
            afterTotalPaidCents: transition.afterTotalCents.toString(),
            deltaTotalCents: transition.totalDeltaCents.toString(),
            attachmentFileId,
            applicationIdempotencyKey,
            reason
          }
        });

        const directors = await this.loadFinanceDirectors(tx, scope.takeover.projectId);
        if (this.independentNotices && directors.length > 0) {
          await this.independentNotices.queueDuty(tx, {
            domain: "fund_ledger",
            reviewKind: "takeover_correction",
            businessId: correction.id,
            recipientUserIds: directors.map((director) => director.id),
            actorUserId,
            eventKey: `submit:${now.toISOString()}`
          });
        }

        const canReview = roles.some((role) => REVIEW_ROLE_KEYS.has(role));
        const [view] = await this.hydrateViews(tx, [correction], actorUserId, canReview);
        return {
          view,
          repeated: false as const,
          notifyDirectors: directors.length > 0
        };
      },
      { timeout: 15_000 }
    );

    if (this.independentNotices && txResult.notifyDirectors) {
      void this.independentNotices.afterCommit();
    }
    return { ...txResult.view, repeated: txResult.repeated };
  }

  async review(
    takeoverId: string,
    correctionId: string,
    actorUserId: string,
    input: ReviewSimpleTakeoverOpeningPaidCorrectionDto
  ) {
    const decision = input.decision;
    if (decision !== "approve" && decision !== "reject") {
      throw new BadRequestException("复核决定仅支持通过或驳回");
    }
    const reviewComment = simpleText(input.reviewComment);
    if (decision === "reject" && !reviewComment) {
      throw new BadRequestException("驳回历史已付更正时请填写驳回原因");
    }

    let assertPasswordInTx: ((tx: Tx) => Promise<void>) | null = null;
    if (decision === "approve") {
      const confirmationPassword =
        typeof input.confirmationPassword === "string"
          ? input.confirmationPassword
          : "";
      const existingPrecheck =
        typeof this.prisma.contractTakeoverCorrection?.findUnique === "function"
          ? await this.prisma.contractTakeoverCorrection.findUnique({
              where: { id: correctionId },
              select: {
                id: true,
                takeoverId: true,
                projectId: true,
                schemaVersion: true,
                correctionType: true,
                status: true,
                createdByUserId: true,
                reviewedByUserId: true
              }
            })
          : null;
      if (existingPrecheck) {
        if (
          existingPrecheck.takeoverId !== takeoverId ||
          existingPrecheck.schemaVersion !== 1 ||
          existingPrecheck.correctionType !==
            SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE
        ) {
          throw new NotFoundException("未找到待复核的历史已付更正申请");
        }
        await this.assertReviewRole(
          this.prisma as unknown as Tx,
          existingPrecheck.projectId,
          actorUserId
        );
      }
      const isAlreadyApprovedReplay =
        existingPrecheck?.status === "confirmed" &&
        existingPrecheck.reviewedByUserId === actorUserId;
      if (!isAlreadyApprovedReplay) {
        if (existingPrecheck && existingPrecheck.status !== "submitted") {
          throw new ConflictException(
            existingPrecheck.status === "confirmed" &&
              existingPrecheck.reviewedByUserId !== actorUserId
              ? "该历史已付更正已由其他复核人处理"
              : "该历史已付更正已被其他复核动作处理"
          );
        }
        if (!confirmationPassword.trim()) {
          throw new BadRequestException("复核通过前请输入当前登录密码完成二次确认");
        }
        if (this.auth) {
          assertPasswordInTx = await prepareDeferredOutOfTxPasswordCheck(
            this.auth,
            actorUserId,
            confirmationPassword
          );
        }
      }
    }

    const txResult = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        const [lockedCorrection] = await tx.$queryRaw<
          Array<
            NonNullable<
              Awaited<ReturnType<typeof tx.contractTakeoverCorrection.findUnique>>
            >
          >
        >(Prisma.sql`
          SELECT *
          FROM "ContractTakeoverCorrection"
          WHERE "id" = ${correctionId}
          FOR UPDATE
        `);
        if (
          !lockedCorrection ||
          lockedCorrection.takeoverId !== takeoverId ||
          lockedCorrection.schemaVersion !== 1 ||
          lockedCorrection.correctionType !==
            SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE
        ) {
          throw new NotFoundException("未找到待复核的历史已付更正申请");
        }
        const roles = await this.assertReviewRole(
          tx,
          lockedCorrection.projectId,
          actorUserId
        );
        if (lockedCorrection.status === "confirmed" && decision === "approve") {
          if (lockedCorrection.reviewedByUserId !== actorUserId) {
            throw new ConflictException("该历史已付更正已由其他复核人处理");
          }
          const [view] = await this.hydrateViews(tx, [lockedCorrection], actorUserId, true);
          return { view, repeated: true as const, notifyRejected: false };
        }
        if (lockedCorrection.status === "rejected" && decision === "reject") {
          if (lockedCorrection.reviewedByUserId !== actorUserId) {
            throw new ConflictException("该历史已付更正已由其他复核人处理");
          }
          const [view] = await this.hydrateViews(tx, [lockedCorrection], actorUserId, true);
          return { view, repeated: true as const, notifyRejected: false };
        }
        if (lockedCorrection.status !== "submitted") {
          throw new ConflictException("该历史已付更正已被其他复核动作处理");
        }

        const scope = await this.lockConfirmedSimpleScope(tx, takeoverId);
        const now = new Date();

        if (decision === "reject") {
          const rejected = await tx.contractTakeoverCorrection.updateMany({
            where: { id: lockedCorrection.id, status: "submitted" },
            data: {
              status: "rejected",
              reviewedByUserId: actorUserId,
              reviewedAt: now,
              reviewComment
            }
          });
          if (rejected.count !== 1) {
            throw new ConflictException("该历史已付更正已被其他复核动作处理");
          }
          await this.audit.record(tx, {
            actorUserId,
            action: "contract_takeover.simple_opening_paid_correction.reject",
            businessType: "contract_takeover",
            businessId: scope.takeover.id,
            metadata: {
              correctionId: lockedCorrection.id,
              reviewComment
            }
          });
          await this.independentNotices?.queueRejection(tx, {
            domain: "fund_ledger",
            reviewKind: "takeover_correction",
            businessId: lockedCorrection.id,
            recipientUserId:
              lockedCorrection.submittedByUserId ?? lockedCorrection.createdByUserId,
            actorUserId,
            eventKey: "reject"
          });
          const updatedRow = await tx.contractTakeoverCorrection.findUniqueOrThrow({
            where: { id: lockedCorrection.id }
          });
          const [view] = await this.hydrateViews(tx, [updatedRow], actorUserId, true);
          return { view, repeated: false as const, notifyRejected: true };
        }

        const reviewAuth = await this.verifyApproveAuth(tx, {
          actorUserId,
          applicantUserId: lockedCorrection.createdByUserId,
          roles,
          confirmationPassword: input.confirmationPassword,
          selfReviewReason: input.selfReviewReason,
          assertPasswordInTx
        });

        const frozenBeforeNormal = BigInt(
          jsonStringField(lockedCorrection.beforeSnapshot, "normalPaidCents", "-1")
        );
        const frozenBeforeAdvance = BigInt(
          jsonStringField(lockedCorrection.beforeSnapshot, "advancePaidCents", "-1")
        );
        const frozenBeforeSettled = BigInt(
          jsonStringField(lockedCorrection.beforeSnapshot, "historicalSettledCents", "-1")
        );
        if (
          dbMoneyToBigInt(scope.takeover.historicalPaidCents, "历史已付") !==
            frozenBeforeNormal ||
          dbMoneyToBigInt(scope.takeover.historicalAdvancePaidCents ?? 0n, "历史预付") !==
            frozenBeforeAdvance ||
          dbMoneyToBigInt(scope.takeover.historicalSettledCents, "历史已结") !==
            frozenBeforeSettled
        ) {
          throw new ConflictException(
            "历史期初金额前态已变化，请驳回后按最新金额重新发起更正"
          );
        }

        const targetTotalCents = BigInt(
          jsonStringField(lockedCorrection.afterSnapshot, "totalPaidCents", "-1")
        );
        if (targetTotalCents < 0n) {
          throw new ConflictException("历史已付更正目标快照无效，请驳回后重新发起");
        }

        const transition = await this.validateAndComputeTransition(
          tx,
          scope,
          targetTotalCents
        );

        // 1. Update ContractTakeover opening paid amounts (never touches RegisteredFundAccount).
        const takeoverUpdated = await tx.contractTakeover.updateMany({
          where: {
            id: scope.takeover.id,
            historicalPaidCents: scope.takeover.historicalPaidCents,
            historicalAdvancePaidCents: scope.takeover.historicalAdvancePaidCents
          },
          data: {
            historicalPaidCents: transition.afterNormalCents,
            historicalAdvancePaidCents: transition.afterAdvanceCents
          }
        });
        if (takeoverUpdated.count !== 1) {
          throw new ConflictException("历史接管期初金额并发变化，请刷新后重试");
        }

        // 2. Keep ContractVersion.draftData.simpleTakeover.historicalPaidYuan synchronized.
        const draft = recordValue(scope.version.draftData);
        const currentMeta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
        const nextMeta: SimpleTakeoverMetadata = {
          ...currentMeta,
          historicalPaidYuan: Number(transition.afterTotalCents) / 100
        };
        await tx.contractVersion.update({
          where: { id: scope.version.id },
          data: {
            draftData: {
              ...draft,
              [SIMPLE_TAKEOVER_KEY]: nextMeta
            } as unknown as Prisma.InputJsonObject
          }
        });

        // 3. Synchronize HT-OPEN opening settlement paidAmountCents and status.
        if (
          scope.isSettlementContract &&
          scope.takeover.historicalInitialSettlementId &&
          transition.normalDeltaCents !== 0n &&
          transition.openingSettlement
        ) {
          const nextSettlementPaid =
            transition.openingSettlement.paidAmountCents + transition.normalDeltaCents;
          const nextSettlementStatus = settlementStatusForNetPaid(
            nextSettlementPaid,
            transition.openingSettlement.payableAmountCents
          );
          const settlementUpdated = await tx.settlement.updateMany({
            where: {
              id: transition.openingSettlement.id,
              paidAmountCents: transition.openingSettlement.paidAmountCents
            },
            data: {
              paidAmountCents: nextSettlementPaid,
              status: nextSettlementStatus
            }
          });
          if (settlementUpdated.count !== 1) {
            throw new ConflictException("历史期初结算已付并发变化，更正复核已中止");
          }
        }

        // 4. Synchronize non-upward historical_advance balance account & append positive entry.
        if (
          scope.contractRelationship !== "upward" &&
          scope.isSettlementContract &&
          transition.advanceDeltaCents !== 0n
        ) {
          const entryAmountCents = absoluteBigInt(transition.advanceDeltaCents);
          if (transition.advanceAccount) {
            const nextBalanceCents =
              transition.advanceAccount.balanceCents + transition.advanceDeltaCents;
            if (nextBalanceCents < 0n) {
              throw new BadRequestException(
                `更正后的历史预付余额不能低于后续结算已抵扣的预付款金额（¥${formatMoneyCentsAsYuan(
                  scope.takeover.historicalAdvanceDeductedCents ?? 0n
                )}）`
              );
            }
            const accountUpdated = await tx.contractTakeoverBalanceAccount.updateMany({
              where: {
                id: transition.advanceAccount.id,
                revision: transition.advanceAccount.revision,
                balanceCents: transition.advanceAccount.balanceCents
              },
              data: {
                balanceCents: nextBalanceCents,
                revision: { increment: 1 }
              }
            });
            if (accountUpdated.count !== 1) {
              throw new ConflictException("历史预付款余额并发变化，更正复核已中止");
            }
            await tx.contractTakeoverBalanceEntry.create({
              data: {
                accountId: transition.advanceAccount.id,
                entryKind: "correction",
                amountCents: entryAmountCents,
                correctionId: lockedCorrection.id,
                idempotencyKey: `simple-opening-paid:${lockedCorrection.id}:balance`,
                createdByUserId: actorUserId
              }
            });
          } else {
            if (transition.advanceDeltaCents <= 0n) {
              throw new ConflictException("历史预付款余额账户缺失，不能扣减历史预付款");
            }
            const createdAccount = await tx.contractTakeoverBalanceAccount.create({
              data: {
                takeoverId: scope.takeover.id,
                balanceType: "historical_advance",
                openingCents: transition.advanceDeltaCents,
                balanceCents: transition.advanceDeltaCents
              },
              select: { id: true }
            });
            await tx.contractTakeoverBalanceEntry.create({
              data: {
                accountId: createdAccount.id,
                entryKind: "correction",
                amountCents: entryAmountCents,
                correctionId: lockedCorrection.id,
                idempotencyKey: `simple-opening-paid:${lockedCorrection.id}:balance`,
                createdByUserId: actorUserId
              }
            });
          }
        }

        // 5. Finalize correction record before operating-ledger projection so replay adapter sees confirmed row.
        const effectiveComment = reviewComment || "财务主管复核通过";
        const confirmed = await tx.contractTakeoverCorrection.updateMany({
          where: { id: lockedCorrection.id, status: "submitted" },
          data: {
            status: "confirmed",
            reviewedByUserId: actorUserId,
            reviewedAt: now,
            reviewComment: effectiveComment,
            appliedByUserId: actorUserId,
            appliedAt: now
          }
        });
        if (confirmed.count !== 1) {
          throw new ConflictException("该历史已付更正已被其他复核动作处理");
        }

        // 6. Append operating ledger fact via the same adapter used by OperatingSourceReplayService.compareProject().
        if (transition.bookingDeltaCents !== 0n) {
          await this.appendOperatingLedgerCorrection(
            tx,
            scope.takeover.projectId,
            scope.takeover.id,
            lockedCorrection.id,
            transition.beforeTotalCents,
            actorUserId
          );
        }

        // 7. Record audit log (aligned with ContractSimpleTakeoverService & PaymentCorrectionService).
        await this.audit.record(tx, {
          actorUserId,
          action: "contract_takeover.simple_opening_paid_correction.approve",
          businessType: "contract_takeover",
          businessId: scope.takeover.id,
          metadata: {
            correctionId: lockedCorrection.id,
            projectId: scope.takeover.projectId,
            contractId: scope.contract.id,
            beforeTotalPaidCents: transition.beforeTotalCents.toString(),
            afterTotalPaidCents: transition.afterTotalCents.toString(),
            deltaTotalCents: transition.totalDeltaCents.toString(),
            deltaNormalCents: transition.normalDeltaCents.toString(),
            deltaAdvanceCents: transition.advanceDeltaCents.toString(),
            bookingDeltaCents: transition.bookingDeltaCents.toString(),
            reviewComment: effectiveComment,
            selfReviewed: reviewAuth.isSelfReview,
            ...(reviewAuth.isSelfReview
              ? { selfReviewReason: reviewAuth.metadata.selfReviewReason }
              : {})
          }
        });

        const updatedRow = await tx.contractTakeoverCorrection.findUniqueOrThrow({
          where: { id: lockedCorrection.id }
        });
        const [view] = await this.hydrateViews(tx, [updatedRow], actorUserId, true);
        return { view, repeated: false as const, notifyRejected: false };
      },
      { timeout: 15_000 }
    );

    if (this.independentNotices && txResult.notifyRejected) {
      void this.independentNotices.afterCommit();
    }
    return { ...txResult.view, repeated: txResult.repeated };
  }

  private async appendOperatingLedgerCorrection(
    tx: Tx,
    projectId: string,
    takeoverId: string,
    correctionId: string,
    beforeTotalCents: bigint,
    actorUserId: string
  ) {
    const project = await tx.project.findUnique({
      where: { id: projectId },
      select: { operatingLedgerEffectiveDate: true }
    });
    if (!project?.operatingLedgerEffectiveDate) return;
    if (!this.operatingLedger) {
      throw new ServiceUnavailableException("经营账写入服务未就绪，已拒绝历史已付更正入账");
    }
    // Pre-Wave-3A zero-settlement pure-advance contracts (e.g. historicalSettledCents=0,
    // historicalAdvancePaidCents>0, has_of=false) had no persisted `simple-opening-paid:<takeoverId>`
    // OperatingFact when confirmed before Wave 3A. Idempotently materialize the missing original
    // fact first via the same replay adapter so the correction links cleanly via adjustsFactId,
    // the read-side fallback yields automatically without double-counting, and Layer 5 replay stays exact.
    if (beforeTotalCents > 0n) {
      const originalSourceBusinessId = simpleTakeoverOpeningPaidSourceBusinessId(takeoverId);
      const existingOriginalFact = await tx.operatingFact.findUnique({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
            sourceBusinessId: originalSourceBusinessId
          }
        },
        select: { id: true }
      });
      if (!existingOriginalFact) {
        const originalSnapshot = await this.operatingAdapter.readSourceSnapshot(tx, {
          projectId,
          sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
          sourceBusinessId: originalSourceBusinessId
        });
        if (originalSnapshot) {
          const mappedOriginal = this.operatingAdapter.toOperatingFactInput(originalSnapshot);
          await this.operatingLedger.appendConfirmedSourceInTransaction(
            tx,
            mappedOriginal.input,
            actorUserId,
            mappedOriginal.entryKind
          );
        }
      }
    }
    const sourceBusinessId =
      simpleTakeoverOpeningPaidCorrectionSourceBusinessId(correctionId);
    const snapshot = await this.operatingAdapter.readSourceSnapshot(tx, {
      projectId,
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId
    });
    if (!snapshot) {
      throw new ConflictException("历史已付更正经营来源构建失败，已中止复核");
    }
    const mapped = this.operatingAdapter.toOperatingFactInput(snapshot);
    await this.operatingLedger.appendConfirmedSourceInTransaction(
      tx,
      mapped.input,
      actorUserId,
      mapped.entryKind
    );
  }

  private async evaluateBounds(tx: Tx, scope: TakeoverScope, lockRows: boolean) {
    const { takeover, contract, version, contractRelationship, isSettlementContract } =
      scope;
    const settledCents = dbMoneyToBigInt(
      takeover.historicalSettledCents,
      "历史已结算金额"
    );
    const currentNormalCents = dbMoneyToBigInt(
      takeover.historicalPaidCents,
      "历史已付金额"
    );
    const currentAdvanceCents = dbMoneyToBigInt(
      takeover.historicalAdvancePaidCents ?? 0n,
      "历史预付金额"
    );
    const advanceDeductedCents = dbMoneyToBigInt(
      takeover.historicalAdvanceDeductedCents ?? 0n,
      "历史预付已抵扣金额"
    );

    if (lockRows && typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${contract.id} FOR UPDATE`
      );
    }

    const contractAmountCents = await resolveContractAdvanceLimitCents(
      tx,
      version,
      takeover.projectId
    );

    const activeRequests = await tx.paymentRequest.findMany({
      where: {
        contractId: contract.id,
        status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] }
      },
      select: {
        id: true,
        settlementId: true,
        status: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        remainingWithdrawnCents: true
      }
    });
    const requestsOccupiedCents = activeRequests.reduce((sum, req) => {
      const paid = req.paidAmountCents > 0n ? req.paidAmountCents : 0n;
      const outstanding = paymentRequestOutstandingCents(req);
      return sum + paid + outstanding;
    }, 0n);

    const [legacyProxyRows, newProxyCents, convertedTempAdvanceCents] =
      await Promise.all([
        typeof tx.projectProxyPayment?.findMany === "function"
          ? tx.projectProxyPayment.findMany({
              where: { contractId: contract.id, voidedAt: null },
              select: { amountCents: true }
            })
          : Promise.resolve([]),
        typeof tx.settlement?.findMany === "function" &&
        typeof tx.contractProxyExecution?.findMany === "function"
          ? contractProxyPaidForContract(tx, contract.id)
          : Promise.resolve(0n),
        loadConvertedTemporaryAdvanceForContract(tx, contract.id)
      ]);
    const legacyProxyCents = legacyProxyRows.reduce(
      (sum, row) => sum + dbMoneyToBigInt(row.amountCents, "代付金额"),
      0n
    );
    const systemOccupiedCents =
      requestsOccupiedCents +
      legacyProxyCents +
      newProxyCents +
      convertedTempAdvanceCents;

    let openingSettlement: {
      id: string;
      payableAmountCents: bigint;
      paidAmountCents: bigint;
    } | null = null;
    let inFlightOnOpeningSettlementCents = 0n;
    if (isSettlementContract && takeover.historicalInitialSettlementId) {
      if (lockRows && typeof tx.$queryRaw === "function") {
        const [lockedSettlement] = await tx.$queryRaw<
          Array<{ id: string; payableAmountCents: bigint; paidAmountCents: bigint }>
        >(Prisma.sql`
          SELECT "id", "payableAmountCents", "paidAmountCents"
          FROM "Settlement"
          WHERE "id" = ${takeover.historicalInitialSettlementId}
          FOR UPDATE
        `);
        openingSettlement = lockedSettlement ?? null;
      } else {
        openingSettlement = await tx.settlement.findUnique({
          where: { id: takeover.historicalInitialSettlementId },
          select: { id: true, payableAmountCents: true, paidAmountCents: true }
        });
      }
      if (openingSettlement) {
        inFlightOnOpeningSettlementCents = activeRequests
          .filter(
            (req) =>
              req.settlementId === openingSettlement!.id &&
              SETTLEMENT_CAPACITY_PAYMENT_STATUSES.includes(
                req.status as (typeof SETTLEMENT_CAPACITY_PAYMENT_STATUSES)[number]
              )
          )
          .reduce((sum, req) => sum + paymentRequestOutstandingCents(req), 0n);
      }
    }

    let advanceAccount: {
      id: string;
      openingCents: bigint;
      balanceCents: bigint;
      revision: number;
    } | null = null;
    if (contractRelationship !== "upward" && isSettlementContract) {
      if (lockRows && typeof tx.$queryRaw === "function") {
        const [lockedAccount] = await tx.$queryRaw<
          Array<{
            id: string;
            openingCents: bigint;
            balanceCents: bigint;
            revision: number;
          }>
        >(Prisma.sql`
          SELECT "id", "openingCents", "balanceCents", "revision"
          FROM "ContractTakeoverBalanceAccount"
          WHERE "takeoverId" = ${takeover.id}
            AND "balanceType" = 'historical_advance'
          FOR UPDATE
        `);
        advanceAccount = lockedAccount ?? null;
      } else if (typeof tx.contractTakeoverBalanceAccount?.findUnique === "function") {
        advanceAccount = await tx.contractTakeoverBalanceAccount.findUnique({
          where: {
            takeoverId_balanceType: {
              takeoverId: takeover.id,
              balanceType: "historical_advance"
            }
          },
          select: { id: true, openingCents: true, balanceCents: true, revision: true }
        });
      }
    }

    // Lower bound: if advance has been deducted by subsequent settlements, newAdvance >= deducted.
    let minAllowedHistoricalPaidCents = 0n;
    if (contractRelationship !== "upward" && isSettlementContract) {
      const deductedByAccount =
        advanceAccount !== null
          ? currentAdvanceCents - dbMoneyToBigInt(advanceAccount.balanceCents, "历史预付余额")
          : 0n;
      const requiredMinAdvance =
        advanceDeductedCents > deductedByAccount
          ? advanceDeductedCents
          : deductedByAccount;
      if (requiredMinAdvance > 0n) {
        minAllowedHistoricalPaidCents = settledCents + requiredMinAdvance;
      }
    }

    // Upper bound for UI guidance:
    // 1. Fixed-total contract: newTotal <= contractAmountCents - systemOccupiedCents.
    // 2. Settlement contract with HT-OPEN system paid/in-flight > 0:
    //    newNormal <= openingSettlement.payableAmountCents - systemPaidOnHtOpen - inFlightOnHtOpen.
    //    Since newNormal = min(newTotal, settledCents), if systemOccupiedOnHtOpen > 0 then
    //    newTotal cannot exceed payable - systemOccupiedOnHtOpen either (otherwise newNormal would exceed).
    let maxAllowedHistoricalPaidCents: bigint | null = null;
    if (contractAmountCents !== null) {
      const remainingContract = contractAmountCents - systemOccupiedCents;
      maxAllowedHistoricalPaidCents = remainingContract > 0n ? remainingContract : 0n;
    }
    if (openingSettlement) {
      const systemPaidOnHtOpen =
        dbMoneyToBigInt(openingSettlement.paidAmountCents, "期初结算已付") -
        currentNormalCents;
      const systemOccupiedOnHtOpen =
        (systemPaidOnHtOpen > 0n ? systemPaidOnHtOpen : 0n) +
        inFlightOnOpeningSettlementCents;
      if (systemOccupiedOnHtOpen > 0n) {
        const htOpenMaxNormal =
          dbMoneyToBigInt(openingSettlement.payableAmountCents, "期初结算应付") -
          systemOccupiedOnHtOpen;
        const safeHtOpenMax = htOpenMaxNormal > 0n ? htOpenMaxNormal : 0n;
        if (
          maxAllowedHistoricalPaidCents === null ||
          safeHtOpenMax < maxAllowedHistoricalPaidCents
        ) {
          maxAllowedHistoricalPaidCents = safeHtOpenMax;
        }
      }
    }

    return {
      contractAmountCents,
      systemOccupiedCents,
      minAllowedHistoricalPaidCents,
      maxAllowedHistoricalPaidCents,
      openingSettlement,
      inFlightOnOpeningSettlementCents,
      advanceAccount
    };
  }

  private async validateAndComputeTransition(
    tx: Tx,
    scope: TakeoverScope,
    afterTotalCents: bigint
  ) {
    const { takeover, contractRelationship, isSettlementContract } = scope;
    const historicalSettledCents = dbMoneyToBigInt(
      takeover.historicalSettledCents,
      "历史已结算金额"
    );
    const beforeNormalCents = dbMoneyToBigInt(
      takeover.historicalPaidCents,
      "历史已付金额"
    );
    const beforeAdvanceCents = dbMoneyToBigInt(
      takeover.historicalAdvancePaidCents ?? 0n,
      "历史预付金额"
    );
    const beforeTotalCents = beforeNormalCents + beforeAdvanceCents;
    const amountLabel =
      contractRelationship === "upward" ? "接管前历史已收金额" : "接管前历史已付金额";

    if (afterTotalCents === beforeTotalCents) {
      throw new BadRequestException(`更正后的${amountLabel}与当前金额相同，无需更正`);
    }

    const bounds = await this.evaluateBounds(tx, scope, true);

    if (bounds.contractAmountCents !== null) {
      if (afterTotalCents > bounds.contractAmountCents) {
        throw new BadRequestException(
          `更正后的${amountLabel}不能超过合同有效总金额（¥${formatMoneyCentsAsYuan(
            bounds.contractAmountCents
          )}）`
        );
      }
      if (afterTotalCents + bounds.systemOccupiedCents > bounds.contractAmountCents) {
        const maxRemaining = bounds.contractAmountCents - bounds.systemOccupiedCents;
        throw new BadRequestException(
          `更正后的${amountLabel}叠加系统内已付及在途付款后超过合同有效总金额（当前最多可更正为 ¥${formatMoneyCentsAsYuan(
            maxRemaining > 0n ? maxRemaining : 0n
          )}），请先核对系统内付款`
        );
      }
    }

    const { normalPaidCents: afterNormalCents, advancePaidCents: afterAdvanceCents } =
      splitOpeningPaid(afterTotalCents, historicalSettledCents, isSettlementContract);
    const totalDeltaCents = afterTotalCents - beforeTotalCents;
    const normalDeltaCents = afterNormalCents - beforeNormalCents;
    const advanceDeltaCents = afterAdvanceCents - beforeAdvanceCents;

    if (isSettlementContract && bounds.openingSettlement) {
      const nextSettlementPaid =
        dbMoneyToBigInt(bounds.openingSettlement.paidAmountCents, "期初结算已付") +
        normalDeltaCents;
      if (nextSettlementPaid < 0n) {
        throw new BadRequestException("更正后历史期初结算已付金额不能小于 0");
      }
      const payableCents = dbMoneyToBigInt(
        bounds.openingSettlement.payableAmountCents,
        "期初结算应付"
      );
      if (nextSettlementPaid + bounds.inFlightOnOpeningSettlementCents > payableCents) {
        throw new BadRequestException(
          "更正后的历史已付金额叠加期初结算已有系统付款及在途申请后超过历史期初结算可付总额，请先核对期初结算关联付款"
        );
      }
    }

    if (contractRelationship !== "upward" && isSettlementContract) {
      const deducted = dbMoneyToBigInt(
        takeover.historicalAdvanceDeductedCents ?? 0n,
        "历史预付已抵扣"
      );
      if (afterAdvanceCents < deducted) {
        throw new BadRequestException(
          `更正后的历史预付余额不能低于后续结算已抵扣的预付款金额（¥${formatMoneyCentsAsYuan(
            deducted
          )}）`
        );
      }
      if (
        bounds.advanceAccount &&
        dbMoneyToBigInt(bounds.advanceAccount.balanceCents, "历史预付余额") +
          advanceDeltaCents <
          0n
      ) {
        throw new BadRequestException(
          `更正后的历史预付余额不能低于后续结算已抵扣的预付款金额（¥${formatMoneyCentsAsYuan(
            deducted
          )}）`
        );
      }
    }

    const operatingMode = resolveOperatingMode(
      contractRelationship,
      isSettlementContract,
      takeover.historicalInitialSettlementId
    );
    const bookingDeltaCents =
      operatingMode === "generic_historical_cost" ||
      operatingMode === "settlement_payable_offset" ||
      operatingMode === "advance_opening_paid"
        ? totalDeltaCents
        : operatingMode === "upward_receivable_offset"
          ? normalDeltaCents
          : 0n;

    return {
      historicalSettledCents,
      beforeTotalCents,
      beforeNormalCents,
      beforeAdvanceCents,
      afterTotalCents,
      afterNormalCents,
      afterAdvanceCents,
      totalDeltaCents,
      normalDeltaCents,
      advanceDeltaCents,
      bookingDeltaCents,
      operatingMode,
      openingSettlement: bounds.openingSettlement,
      advanceAccount: bounds.advanceAccount
    };
  }

  private async lockConfirmedSimpleScope(
    tx: Tx,
    takeoverId: string
  ): Promise<TakeoverScope> {
    await tx.$queryRaw(
      Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`
    );
    return this.loadConfirmedSimpleScope(tx, takeoverId);
  }

  private async loadConfirmedSimpleScope(
    tx: Tx,
    takeoverId: string
  ): Promise<TakeoverScope> {
    const takeover = await tx.contractTakeover.findUnique({ where: { id: takeoverId } });
    if (!takeover) throw new NotFoundException("未找到该历史合同接管记录");
    const [contract, version] = await Promise.all([
      tx.contract.findUnique({ where: { id: takeover.contractId } }),
      tx.contractVersion.findUnique({ where: { id: takeover.contractVersionId } })
    ]);
    if (!contract || !version) {
      throw new NotFoundException("历史合同关联版本不完整，请联系管理员");
    }
    const draft = recordValue(version.draftData);
    const meta = recordValue(draft[SIMPLE_TAKEOVER_KEY]);
    if (meta.entry !== "simple_takeover") {
      throw new NotFoundException("该记录不属于极简历史合同接管流程，请在原历史接管页面办理");
    }
    if (takeover.takeoverStatus !== "confirmed" || !takeover.activatedAt) {
      throw new ConflictException("历史合同接管尚未归档生效，请直接退回或修改期初金额");
    }
    return {
      takeover,
      contract,
      version,
      contractRelationship: resolveContractRelationship(version),
      isSettlementContract:
        version.settlementMode !== undefined && version.settlementMode !== null
          ? isSettlementRequiredContract(contract.contractTypeKey, version.settlementMode)
          : SETTLEMENT_CONTRACT_TYPE_KEYS.has(contract.contractTypeKey ?? "")
    };
  }

  private async readVisibleProjectIds(
    tx: Tx,
    actorUserId: string,
    businessOnly: boolean
  ): Promise<string[]> {
    if (businessOnly && typeof this.visibility.businessProjectIdsInTransaction === "function") {
      return this.visibility.businessProjectIdsInTransaction(tx, actorUserId);
    }
    if (!businessOnly && typeof this.visibility.visibleProjectIdsInTransaction === "function") {
      return this.visibility.visibleProjectIdsInTransaction(tx, actorUserId);
    }
    return this.visibility.visibleProjectIds(actorUserId);
  }

  private async readEffectiveRoleKeys(
    tx: Tx,
    actorUserId: string,
    projectId: string
  ): Promise<RoleKey[]> {
    if (typeof this.visibility.effectiveRoleScopesInTransaction === "function") {
      const scopes = await this.visibility.effectiveRoleScopesInTransaction(
        tx,
        actorUserId,
        projectId
      );
      return Array.from(new Set([...scopes.globalRoleKeys, ...scopes.projectRoleKeys]));
    }
    return this.visibility.effectiveRoleKeys(actorUserId, projectId);
  }

  private async assertCanRead(tx: Tx, projectId: string, actorUserId: string) {
    const [visibleProjectIds, roles, isSuperAdmin] = await Promise.all([
      this.readVisibleProjectIds(tx, actorUserId, false),
      this.readEffectiveRoleKeys(tx, actorUserId, projectId),
      isActiveSuperAdmin(tx, actorUserId)
    ]);
    if (!visibleProjectIds.includes(projectId)) {
      throw new ForbiddenException("当前账号无权查看该项目历史合同接管记录");
    }
    if (
      !isSuperAdmin &&
      !roles.some((role) =>
        (HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS as readonly string[]).includes(role)
      )
    ) {
      throw new ForbiddenException("当前账号无权查看该项目历史合同接管记录");
    }
    return { roles, isSuperAdmin };
  }

  private async assertSubmitRole(tx: Tx, projectId: string, actorUserId: string) {
    if (await isActiveSuperAdmin(tx, actorUserId)) {
      throw new ForbiddenException("技术管理员账号不得办理历史合同期初已付更正");
    }
    const visibleProjectIds = await this.readVisibleProjectIds(tx, actorUserId, true);
    if (!visibleProjectIds.includes(projectId)) {
      throw new ForbiddenException("当前账号无权办理该项目历史合同期初已付更正");
    }
    const roles = await this.readEffectiveRoleKeys(tx, actorUserId, projectId);
    if (!roles.some((role) => SUBMIT_ROLE_KEYS.has(role))) {
      throw new ForbiddenException(
        "只有出纳或财务主管可以发起历史合同期初已付/已收更正（会计岗位仅可只读查看）"
      );
    }
    return roles;
  }

  private async assertReviewRole(tx: Tx, projectId: string, actorUserId: string) {
    if (await isActiveSuperAdmin(tx, actorUserId)) {
      throw new ForbiddenException("技术管理员账号不得复核历史合同期初已付更正");
    }
    const visibleProjectIds = await this.readVisibleProjectIds(tx, actorUserId, true);
    if (!visibleProjectIds.includes(projectId)) {
      throw new ForbiddenException("当前账号无权复核该项目历史合同期初已付更正");
    }
    const roles = await this.readEffectiveRoleKeys(tx, actorUserId, projectId);
    if (!roles.some((role) => REVIEW_ROLE_KEYS.has(role))) {
      throw new ForbiddenException("只有财务主管可以复核历史合同期初已付/已收更正");
    }
    return roles;
  }

  private async verifyApproveAuth(
    tx: Tx,
    input: {
      actorUserId: string;
      applicantUserId: string;
      roles: readonly string[];
      confirmationPassword?: string;
      selfReviewReason?: string;
      assertPasswordInTx: ((tx: Tx) => Promise<void>) | null;
    }
  ) {
    const confirmationPassword =
      typeof input.confirmationPassword === "string" ? input.confirmationPassword : "";
    const selfReviewReason =
      typeof input.selfReviewReason === "string" ? input.selfReviewReason : undefined;
    const confirmPassword = async (password: string) => {
      if (input.assertPasswordInTx) {
        await input.assertPasswordInTx(tx);
        return;
      }
      if (!this.auth || typeof this.auth.confirmPassword !== "function") {
        throw new ServiceUnavailableException("身份确认服务暂不可用，请稍后重试");
      }
      await this.auth.confirmPassword(input.actorUserId, password, tx);
    };

    if (input.applicantUserId === input.actorUserId) {
      return confirmApprovalSelfReview({
        applicantUserId: input.applicantUserId,
        actorUserId: input.actorUserId,
        actorRoleKeys: input.roles as RoleKey[],
        approvedRoleKey: "finance_director",
        representedUserId: input.actorUserId,
        viaAssignment: false,
        selfReviewReason,
        confirmationPassword,
        confirmPassword
      });
    }
    if (!confirmationPassword.trim()) {
      throw new BadRequestException("复核通过前请输入当前登录密码完成二次确认");
    }
    await confirmPassword(confirmationPassword);
    return {
      isSelfReview: false as const,
      metadata: {} as { selfReview?: true; selfReviewReason?: string }
    };
  }

  private async loadFinanceDirectors(tx: Tx, projectId: string) {
    const position = await tx.position.findUnique({
      where: { key: "finance_director" },
      select: { id: true }
    });
    const [assignments, members] = await Promise.all([
      position
        ? tx.userPosition.findMany({
            where: {
              positionId: position.id,
              OR: [{ projectId: null }, { projectId }]
            },
            select: { userId: true }
          })
        : Promise.resolve([]),
      typeof tx.projectMember?.findMany === "function"
        ? tx.projectMember.findMany({
            where: { projectId, positionKey: "finance_director" },
            select: { userId: true }
          })
        : Promise.resolve([])
    ]);
    const userIds = Array.from(
      new Set([...assignments.map((a) => a.userId), ...members.map((m) => m.userId)])
    );
    if (!userIds.length) return [];
    return tx.user.findMany({
      where: { id: { in: userIds }, isActive: true },
      select: { id: true, name: true, phone: true }
    });
  }

  private async hydrateViews(
    tx: Tx,
    rows: Array<
      NonNullable<
        Awaited<ReturnType<typeof tx.contractTakeoverCorrection.findUnique>>
      >
    >,
    actorUserId: string,
    canReview: boolean
  ): Promise<SimpleOpeningPaidCorrectionView[]> {
    if (!rows.length) return [];
    const userIds = Array.from(
      new Set(
        rows
          .flatMap((row) => [row.createdByUserId, row.reviewedByUserId])
          .filter((id): id is string => Boolean(id))
      )
    );
    const fileIds = Array.from(
      new Set(
        rows
          .map((row) => row.attachmentFileId)
          .filter((id): id is string => Boolean(id))
      )
    );
    const [users, files] = await Promise.all([
      userIds.length
        ? tx.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([]),
      fileIds.length
        ? tx.fileObject.findMany({
            where: { id: { in: fileIds } },
            select: { id: true, originalName: true }
          })
        : Promise.resolve([])
    ]);
    const userNameById = new Map(users.map((u) => [u.id, u.name]));
    const fileNameById = new Map(files.map((f) => [f.id, f.originalName]));

    return rows.map((row) => ({
      id: row.id,
      takeoverId: row.takeoverId,
      projectId: row.projectId,
      status:
        row.status === "confirmed" || row.status === "rejected"
          ? row.status
          : "submitted",
      targetRevision: row.targetRevision ?? 1,
      beforeTotalPaidCents: jsonStringField(row.beforeSnapshot, "totalPaidCents"),
      beforeNormalPaidCents: jsonStringField(row.beforeSnapshot, "normalPaidCents"),
      beforeAdvancePaidCents: jsonStringField(row.beforeSnapshot, "advancePaidCents"),
      afterTotalPaidCents: jsonStringField(row.afterSnapshot, "totalPaidCents"),
      afterNormalPaidCents: jsonStringField(row.afterSnapshot, "normalPaidCents"),
      afterAdvancePaidCents: jsonStringField(row.afterSnapshot, "advancePaidCents"),
      deltaTotalCents: jsonStringField(row.deltaSnapshot, "totalDeltaCents"),
      deltaNormalCents: jsonStringField(row.deltaSnapshot, "normalDeltaCents"),
      deltaAdvanceCents: jsonStringField(row.deltaSnapshot, "advanceDeltaCents"),
      reason: row.reason,
      attachmentFileId: row.attachmentFileId,
      attachmentFileName: fileNameById.get(row.attachmentFileId) ?? null,
      createdByUserId: row.createdByUserId,
      createdByName: userNameById.get(row.createdByUserId) ?? "",
      submittedAt: row.submittedAt?.toISOString() ?? null,
      reviewedByUserId: row.reviewedByUserId ?? null,
      reviewedByName: row.reviewedByUserId
        ? (userNameById.get(row.reviewedByUserId) ?? null)
        : null,
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      reviewComment: row.reviewComment ?? null,
      appliedAt: row.appliedAt?.toISOString() ?? null,
      requiresSelfReview: Boolean(
        canReview && row.status === "submitted" && row.createdByUserId === actorUserId
      ),
      canReview: Boolean(canReview && row.status === "submitted"),
      createdAt: row.createdAt.toISOString()
    }));
  }
}
