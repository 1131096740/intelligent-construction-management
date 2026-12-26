import {
  canReadDraftRecord,
  filterVisibleDraftRecords,
  withDraftOwnerOnlyWhere
} from "../common/draft-visibility";
import {
  CLEARED_SIX_STATE_RETURN_FIELDS,
  canSixStateReviewTransition,
  initialSixStateReviewStatus,
  sixStateReviewStateAfterAction
} from "../common/six-state-review-lifecycle";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import {
  BANK_FEE_CATEGORIES,
  BANK_FEE_CATEGORY_LABELS,
  BANK_FEE_COST_ATTRIBUTION_LABEL,
  BANK_FEE_ENTRY_MODE_LABELS,
  BANK_FEE_OPENING_TREATMENT_LABELS,
  BANK_FEE_STATUS_LABELS,
  applyBankFeeDeductionsToReconciledBatches,
  bankFeeCategoryLabel,
  bankFeeCentsToPlainYuan,
  bankFeeCentsToYuan4,
  bankFeeSourceBusinessTypeLabel,
  chinaDateOnly,
  planBankFeeSourceAllocations,
  type BankFeeAllocationAdjustmentInput,
  type BankFeeCategory,
  type BankFeeEntryMode,
  type BankFeeOpeningTreatment,
  type BankFeePrimaryPaymentDeductionInput,
  type BankFeeSourceBusinessType,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import {
  isSerializationConflictError,
  runReadOnlyTransaction
} from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import {
  uploadMultipartPrivateFile,
  type DiskOrMemoryUploadedFile
} from "../file/uploaded-file";
import {
  availableRegisteredBalance,
  RegisteredBalanceDecimal
} from "../payment/registered-payment-funding";
import { nextDailySequentialCode } from "./fund-account-code";
import { assertFundVoucherFileBindable } from "./fund-receipt-opening-policy";
import type {
  ConfirmedRegistrationSnapshot,
  LineageBatchEdge
} from "./fund-source-batch-occupancy";
import {
  BANK_FEE_READ_ROLES,
  BANK_FEE_REVIEW_ROLES,
  BANK_FEE_WRITE_ROLES,
  allowedBankFeeOpeningTreatmentsForActor,
  assertBankFeeReversalAuthority,
  assertCorporateScopeKey,
  buildBankFeePayloadFingerprint,
  canActorReverseBankFee,
  evaluateBankFeeReversalEligibility,
  normalizeAttachedBankFeeInput,
  normalizeStandaloneBankFeeInput,
  parseBankFeeDateRangeQuery,
  planBankFeeReversalBatchRestoration,
  resolveBankFeeCreateGovernance,
  summarizeBankFeeRecords,
  translateBankFeeAllocationError,
  validateBankFeeOpeningDatePolicy
} from "./bank-fee-validation";
import type {
  BankFeeRecordStatus,
  BankFeeSummaryQueryDto,
  CancelBankFeeDto,
  ConfirmBankFeeDto,
  ListBankFeesQueryDto,
  RegisterBankFeeDto,
  ResubmitBankFeeDto,
  ReturnBankFeeDto,
  ReverseBankFeeDto,
  UpdateBankFeeDraftDto,
  WithdrawBankFeeDto
} from "./bank-fee.dto";

type Tx = Prisma.TransactionClient;

const BANK_FEE_DETAIL_INCLUDE = {
  account: {
    select: {
      id: true,
      scopeKey: true,
      kind: true,
      companyEntityId: true,
      company: { select: { id: true, name: true, isActive: true } }
    }
  },
  companyEntity: {
    select: { id: true, name: true, unifiedSocialCreditCode: true, isActive: true }
  },
  evidenceFile: {
    select: {
      id: true,
      originalName: true,
      mimeType: true,
      sizeBytes: true
    }
  },
  registration: {
    select: { id: true, version: true, balanceYuan: true, asOfDate: true }
  },
  reversalRegistration: {
    select: { id: true, version: true, balanceYuan: true, asOfDate: true }
  },
  createdBy: { select: { id: true, name: true, phone: true } },
  confirmedBy: { select: { id: true, name: true, phone: true } },
  returnedBy: { select: { id: true, name: true, phone: true } },
  cancelledBy: { select: { id: true, name: true, phone: true } },
  reversedBy: { select: { id: true, name: true, phone: true } },
  sourceAllocations: {
    include: {
      sourceBatch: {
        select: {
          id: true,
          lineNo: true,
          sourceStatus: true,
          sourceName: true,
          projectStatus: true,
          projectId: true
        }
      }
    },
    orderBy: { sourceBatch: { lineNo: "asc" as const } }
  }
} satisfies Prisma.BankFeeRegistrationInclude;

type BankFeeWithDetail = Prisma.BankFeeRegistrationGetPayload<{
  include: typeof BANK_FEE_DETAIL_INCLUDE;
}>;

type ConfirmedRegistrationWithSources = Prisma.FundAccountBalanceRegistrationGetPayload<{
  include: { sources: true };
}>;

interface AccountBalanceSnapshot {
  current: ConfirmedRegistrationWithSources | null;
  latestVersion: number;
  latestAsOfDate: string | null;
  hasPendingCorrection: boolean;
}

interface AccountReversalContext {
  currentConfirmed: ConfirmedRegistrationSnapshot | null;
  pendingReview: boolean;
  lineageBatches: LineageBatchEdge[];
  maxConfirmedCorrectionVersion: number | null;
  versionByRegistrationId: Map<string, number>;
}

export interface RecordAttachedBankFeeParams {
  actorId: string;
  accountId: string;
  expectedRegistrationId?: string | null;
  sourceBusinessType: BankFeeSourceBusinessType;
  sourceBusinessId: string;
  sourceBusinessCodeSnapshot?: string | null;
  bankFeeCents?: bigint | string | null;
  openingTreatment?: BankFeeOpeningTreatment;
  feeCategory?: BankFeeCategory;
  occurredOn: string;
  evidenceReference?: string | null;
  feeSourceAllocations?: readonly BankFeeAllocationAdjustmentInput[] | null;
  preferredSourceBatchIds?: readonly string[];
  primaryPaymentAllocations?: readonly BankFeePrimaryPaymentDeductionInput[];
  idempotencyKey: string;
  now?: Date;
}

export interface ReverseAttachedBankFeeParams {
  actorId: string;
  sourceBusinessType: BankFeeSourceBusinessType;
  sourceBusinessId: string;
  expectedRegistrationId?: string | null;
  reason: string;
  idempotencyKey: string;
  skipIfAlreadyReversed?: boolean;
  now?: Date;
}

@Injectable()
export class BankFeeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly companyRoles: CompanyRoleResolverService,
    @Optional() private readonly files?: FileService
  ) {}

  async options(actorId: string) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException(
          "当前账号无权办理公司对公银行手续费登记"
        );
      }

      const accounts = await tx.registeredFundAccount.findMany({
        where: {
          kind: "company",
          companyEntityId: { not: null },
          company: { is: { isActive: true } }
        },
        include: {
          company: {
            select: {
              id: true,
              name: true,
              unifiedSocialCreditCode: true,
              isActive: true
            }
          }
        },
        orderBy: { company: { name: "asc" } }
      });

      const today = chinaDateOnly(new Date());
      const accountItems = await Promise.all(
        accounts.map(async (account) => {
          const snapshot = await this.loadAccountSnapshot(tx, account.id);
          const available = snapshot.current
            ? await availableRegisteredBalance(tx, snapshot.current)
            : null;
          const pendingIds = new Set(
            available
              ? available.pendingAllocations.flatMap((p) => p.candidateSourceIds)
              : []
          );
          const hasAmbiguousHold = Boolean(
            available?.heldTransferAllocations.some(
              (h) => h.candidateSourceIds.length !== 1
            )
          );
          const projectIds = [
            ...new Set(
              (available?.sources ?? [])
                .map((s) => s.projectId)
                .filter((id): id is string => Boolean(id))
            )
          ];
          const projects = projectIds.length
            ? await tx.project.findMany({
                where: { id: { in: projectIds } },
                select: { id: true, name: true }
              })
            : [];
          const projectNameById = new Map(projects.map((p) => [p.id, p.name]));

          const currentBalanceKnown = Boolean(
            snapshot.current && snapshot.current.balanceYuan !== null
          );
          const anchorAsOfDate =
            snapshot.current?.asOfDate ?? snapshot.latestAsOfDate ?? today;

          return {
            accountId: account.id,
            scopeKey: account.scopeKey,
            companyEntityId: account.companyEntityId!,
            companyName: account.company?.name ?? account.scopeKey,
            unifiedSocialCreditCode:
              account.company?.unifiedSocialCreditCode ?? null,
            currentRegistrationId: snapshot.current?.id ?? null,
            currentVersion: snapshot.current?.version ?? null,
            anchorAsOfDate,
            currentBalanceKnown,
            currentBalanceYuan:
              snapshot.current?.balanceYuan?.toFixed(4) ?? null,
            availableBalanceYuan:
              available?.balanceYuan?.toFixed(4) ?? null,
            hasPendingCorrection: snapshot.hasPendingCorrection,
            hasAmbiguousTransferHold: hasAmbiguousHold,
            governance: allowedBankFeeOpeningTreatmentsForActor({
              accountKind: "company",
              roles,
              currentBalanceKnown,
              hasPendingCorrection: snapshot.hasPendingCorrection
            }),
            sources: (available?.sources ?? []).map((source) => ({
              id: source.id,
              lineNo: source.lineNo,
              sourceStatus: source.sourceStatus,
              sourceName: source.sourceName,
              projectStatus: source.projectStatus,
              projectId: source.projectId,
              projectName: source.projectId
                ? projectNameById.get(source.projectId) ?? null
                : null,
              availableYuan: source.amountYuan.toFixed(4),
              pendingAllocation: pendingIds.has(source.id)
            }))
          };
        })
      );

      return {
        costAttributionLabel: BANK_FEE_COST_ATTRIBUTION_LABEL,
        feeCategories: BANK_FEE_CATEGORIES.map((value) => ({
          value,
          label: BANK_FEE_CATEGORY_LABELS[value]
        })),
        openingTreatments: [
          {
            value: "post_opening_deduct",
            label: BANK_FEE_OPENING_TREATMENT_LABELS.post_opening_deduct
          },
          {
            value: "included_in_opening",
            label: BANK_FEE_OPENING_TREATMENT_LABELS.included_in_opening
          }
        ],
        accounts: accountItems
      };
    });
  }

  async uploadEvidenceFile(
    actorId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) {
      throw new BadRequestException("请选择要上传的银行手续费凭证文件");
    }
    if (!this.files) {
      throw new BadRequestException("文件服务暂不可用，请稍后重试");
    }
    await runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException(
          "仅出纳或财务主管可以上传公司对公银行手续费凭证"
        );
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async list(actorId: string, query: ListBankFeesQueryDto) {
    const scopeFilter = query.scopeKey?.trim()
      ? assertCorporateScopeKey(query.scopeKey)
      : null;
    const range = parseBankFeeDateRangeQuery({
      year: query.year,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo
    });

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看公司银行手续费台账");
      }

      const where: Prisma.BankFeeRegistrationWhereInput = {
        ...(scopeFilter ? { scopeKey: scopeFilter.scopeKey } : {}),
        ...(query.companyEntityId?.trim()
          ? { companyEntityId: query.companyEntityId.trim() }
          : {}),
        ...(query.status
          ? { status: query.status }
          : query.includeReversed === "false"
            ? { status: { not: "reversed" } }
            : {}),
        ...(query.entryMode ? { entryMode: query.entryMode } : {}),
        ...(query.openingTreatment
          ? { openingTreatment: query.openingTreatment }
          : {}),
        ...(query.feeCategory ? { feeCategory: query.feeCategory } : {}),
        ...(range.dateFrom || range.dateTo
          ? {
              occurredOn: {
                ...(range.dateFrom ? { gte: range.dateFrom } : {}),
                ...(range.dateTo ? { lte: range.dateTo } : {})
              }
            }
          : {})
      };

      const rawRows = await tx.bankFeeRegistration.findMany({
        where: withDraftOwnerOnlyWhere(
          where as Record<string, unknown>,
          actorId,
          { ownerFields: ["createdByUserId"] }
        ) as Prisma.BankFeeRegistrationWhereInput,
        include: BANK_FEE_DETAIL_INCLUDE,
        orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }],
        take: 500
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      });

      const contexts = await this.loadAccountReversalContexts(
        tx,
        rows.map((row) => row.accountId)
      );
      const projectNames = await this.loadProjectNamesForRows(tx, rows);

      return {
        items: rows.map((row) =>
          this.formatRowView(
            row,
            actorId,
            roles,
            contexts.get(row.accountId),
            projectNames
          )
        ),
        summary: summarizeBankFeeRecords(
          rows.map((row) => ({
            status: row.status,
            openingTreatment: row.openingTreatment,
            entryMode: row.entryMode,
            feeCategory: row.feeCategory,
            companyEntityId: row.companyEntityId,
            companyName: row.companyEntity.name,
            amountCents: row.amountCents,
            occurredOn: row.occurredOn
          }))
        )
      };
    });
  }

  async summary(actorId: string, query: BankFeeSummaryQueryDto) {
    const scopeFilter = query.scopeKey?.trim()
      ? assertCorporateScopeKey(query.scopeKey)
      : null;
    const range = parseBankFeeDateRangeQuery({
      year: query.year,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo
    });
    const includeIncludedInOpening = query.includeIncludedInOpening !== "false";

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看公司银行手续费汇总");
      }

      const rows = await tx.bankFeeRegistration.findMany({
        where: {
          status: "confirmed",
          ...(scopeFilter ? { scopeKey: scopeFilter.scopeKey } : {}),
          ...(query.companyEntityId?.trim()
            ? { companyEntityId: query.companyEntityId.trim() }
            : {}),
          ...(query.feeCategory ? { feeCategory: query.feeCategory } : {}),
          ...(range.dateFrom || range.dateTo
            ? {
                occurredOn: {
                  ...(range.dateFrom ? { gte: range.dateFrom } : {}),
                  ...(range.dateTo ? { lte: range.dateTo } : {})
                }
              }
            : {})
        },
        select: {
          status: true,
          openingTreatment: true,
          entryMode: true,
          feeCategory: true,
          companyEntityId: true,
          amountCents: true,
          occurredOn: true,
          companyEntity: { select: { name: true } }
        },
        orderBy: [{ occurredOn: "asc" }, { createdAt: "asc" }]
      });

      return {
        year: query.year?.trim() || null,
        dateFrom: range.dateFrom ?? null,
        dateTo: range.dateTo ?? null,
        includeIncludedInOpening,
        ...summarizeBankFeeRecords(
          rows.map((row) => ({
            status: row.status,
            openingTreatment: row.openingTreatment,
            entryMode: row.entryMode,
            feeCategory: row.feeCategory,
            companyEntityId: row.companyEntityId,
            companyName: row.companyEntity.name,
            amountCents: row.amountCents,
            occurredOn: row.occurredOn
          })),
          { includeIncludedInOpening }
        )
      };
    });
  }

  async detail(actorId: string, recordId: string) {
    const id = recordId?.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的银行手续费单编号");
    }

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看公司银行手续费详情");
      }

      return this.loadFormattedDetail(tx, id, actorId, roles, {
        enforceDraftOwnerOnly: true
      });
    });
  }

  async registerStandalone(actorId: string, input: RegisterBankFeeDto) {
    const now = new Date();
    const normalized = normalizeStandaloneBankFeeInput(input, now);
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;
    const idempotencyKey = input.idempotencyKey.trim();

    const fingerprint = buildBankFeePayloadFingerprint({
      scopeKey: normalized.scopeKey,
      expectedRegistrationId,
      openingTreatment: normalized.openingTreatment,
      feeCategory: normalized.feeCategory,
      amountCents: normalized.amountCents.toString(),
      occurredOn: normalized.occurredOn,
      evidenceReference: normalized.evidenceReference,
      evidenceFileId: normalized.evidenceFileId,
      note: normalized.note,
      manualAllocations: normalized.manualAllocations ?? null
    });

    const existingReplay = await runReadOnlyTransaction(this.prisma, async (tx) => {
      const existing = await tx.bankFeeRegistration.findUnique({
        where: { idempotencyKey },
        select: {
          id: true,
          createdByUserId: true,
          payloadFingerprint: true
        }
      });
      if (!existing) return null;
      if (
        existing.createdByUserId !== actorId ||
        existing.payloadFingerprint !== fingerprint
      ) {
        throw new ConflictException(
          "相同提交凭据已用于其他银行手续费内容，请刷新页面重新操作"
        );
      }
      const roles = await this.activeRoles(tx, actorId);
      return this.loadFormattedDetail(tx, existing.id, actorId, roles);
    });
    if (existingReplay) {
      return existingReplay;
    }

    return this.withSerializableRetry(async (tx) => {
      const replayInTx = await tx.bankFeeRegistration.findUnique({
        where: { idempotencyKey },
        select: {
          id: true,
          createdByUserId: true,
          payloadFingerprint: true
        }
      });
      const roles = await this.activeRoles(tx, actorId);
      if (replayInTx) {
        if (
          replayInTx.createdByUserId !== actorId ||
          replayInTx.payloadFingerprint !== fingerprint
        ) {
          throw new ConflictException(
            "相同提交凭据已用于其他银行手续费内容，请刷新页面重新操作"
          );
        }
        return this.loadFormattedDetail(tx, replayInTx.id, actorId, roles);
      }

      const account = await this.lockActiveCompanyAccountByScope(
        tx,
        normalized.scopeKey
      );

      const governance = resolveBankFeeCreateGovernance({
        accountKind: "company",
        openingTreatment: normalized.openingTreatment,
        roles
      });

      if (governance.requiresPassword) {
        if (!input.confirmationPassword?.trim()) {
          throw new BadRequestException(
            "财务主管直接确认生效银行扣费必须输入本人当前密码二次确认"
          );
        }
        await this.auth.confirmPassword(
          actorId,
          input.confirmationPassword,
          tx
        );
      }

      const snapshot = await this.loadAccountSnapshot(tx, account.id);
      const anchorAsOfDate =
        snapshot.current?.asOfDate ??
        snapshot.latestAsOfDate ??
        chinaDateOnly(now);
      const currentBalanceKnown = Boolean(
        snapshot.current && snapshot.current.balanceYuan !== null
      );

      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: normalized.occurredOn,
        openingTreatment: normalized.openingTreatment,
        anchorAsOfDate,
        currentBalanceKnown,
        hasPendingCorrection: snapshot.hasPendingCorrection
      });

      if (normalized.evidenceFileId) {
        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: normalized.evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "银行手续费"
        });
      }

      const code = await nextDailySequentialCode(
        tx.bankFeeRegistration,
        `SXF${chinaDateOnly(now).replaceAll("-", "")}-`,
        3
      );

      let registrationId: string | null = null;
      let plannedAllocations: Array<{ sourceBatchId: string; amountYuan: string }> =
        [];

      if (normalized.openingTreatment === "post_opening_deduct") {
        if (!expectedRegistrationId) {
          throw new BadRequestException(
            "核对日后实扣银行手续费必须核对最新余额登记版本"
          );
        }
        if (!snapshot.current || snapshot.current.id !== expectedRegistrationId) {
          throw new ConflictException(
            "资金账户余额登记版本已变化，请刷新后重新提交"
          );
        }

        const deduction = await this.applyPostOpeningDeduction(tx, {
          accountId: account.id,
          current: snapshot.current,
          latestVersion: snapshot.latestVersion,
          entryMode: "standalone",
          amountCents: normalized.amountCents,
          evidenceReference: normalized.evidenceReference,
          reason: `公司银行手续费实扣（${bankFeeCategoryLabel(normalized.feeCategory)} · ${code}）`,
          manualAllocations: normalized.manualAllocations,
          actorId,
          now,
          idempotencyKey: `bank-fee-deduct:${idempotencyKey}`
        });
        registrationId = deduction.registrationId;
        plannedAllocations = deduction.allocations;
      }

      const initialStatus = initialSixStateReviewStatus({
        directConfirm: governance.directConfirm
      });
      const bankFeeId = randomUUID();
      await tx.bankFeeRegistration.create({
        data: {
          id: bankFeeId,
          code,
          status: initialStatus,
          revision: 1,
          entryMode: "standalone",
          feeCategory: normalized.feeCategory,
          accountId: account.id,
          scopeKey: account.scopeKey,
          companyEntityId: account.companyEntityId,
          accountNameSnapshot: account.companyName,
          openingTreatment: normalized.openingTreatment,
          anchorAsOfDate,
          amountCents: normalized.amountCents,
          occurredOn: normalized.occurredOn,
          sourceBusinessType: null,
          sourceBusinessId: null,
          sourceBusinessCodeSnapshot: null,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note,
          registrationId,
          reversalRegistrationId: null,
          createdByUserId: actorId,
          confirmedAt: governance.directConfirm ? now : null,
          confirmedByUserId: governance.directConfirm ? actorId : null,
          reviewNote: governance.directConfirm
            ? normalized.openingTreatment === "post_opening_deduct"
              ? "核对日后实扣按规则直接扣减账户余额生效"
              : "财务主管直接确认生效"
            : null,
          idempotencyKey,
          payloadFingerprint: fingerprint
        }
      });

      if (plannedAllocations.length > 0) {
        await tx.bankFeeSourceAllocation.createMany({
          data: plannedAllocations.map((line) => ({
            id: randomUUID(),
            bankFeeId,
            sourceBatchId: line.sourceBatchId,
            amountYuan: line.amountYuan
          }))
        });
        await this.enforcePostOpeningDeductConstraints(tx);
      }

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: governance.directConfirm
          ? "fund_account.bank_fee.confirm"
          : "fund_account.bank_fee.register",
        businessType: "bank_fee_registration",
        businessId: bankFeeId,
        metadata: {
          code,
          scopeKey: account.scopeKey,
          companyName: account.companyName,
          entryMode: "standalone",
          feeCategory: normalized.feeCategory,
          openingTreatment: normalized.openingTreatment,
          amountCents: normalized.amountCents.toString(),
          amountYuan: normalized.amountYuan2,
          occurredOn: normalized.occurredOn,
          status: initialStatus,
          registrationId
        }
      });

      return this.loadFormattedDetail(tx, bankFeeId, actorId, roles);
    });
  }

  async confirm(actorId: string, recordId: string, input: ConfirmBankFeeDto) {
    const id = recordId?.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的银行手续费单编号");
    }
    const reviewNote = input.reviewNote?.trim();
    if (!reviewNote) {
      throw new BadRequestException("请填写财务主管复核意见");
    }
    const now = new Date();

    return this.withSerializableRetry(async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_REVIEW_ROLES.includes(role))) {
        throw new ForbiddenException("仅财务主管可复核生效银行手续费登记");
      }

      const locked = await this.lockBankFeeRow(tx, id);
      if (
        locked.status === "confirmed" &&
        locked.revision === input.expectedRevision &&
        locked.confirmedByUserId === actorId &&
        locked.reviewNote === reviewNote
      ) {
        return this.loadFormattedDetail(tx, id, actorId, roles);
      }

      const nextStatus = sixStateReviewStateAfterAction(
        locked.status,
        "confirm",
        "仅待财务主管复核状态的银行手续费单可确认生效"
      );
      if (locked.revision !== input.expectedRevision) {
        throw new ConflictException("该银行手续费单已被修改，请刷新后重试");
      }

      if (locked.openingTreatment !== "included_in_opening") {
        throw new ConflictException(
          "核对日后实扣的独立银行手续费仅支持直接登记生效，不支持从待复核单确认"
        );
      }

      await tx.bankFeeRegistration.update({
        where: { id: locked.id },
        data: {
          status: nextStatus,
          confirmedAt: now,
          confirmedByUserId: actorId,
          reviewNote
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.bank_fee.confirm",
        businessType: "bank_fee_registration",
        businessId: locked.id,
        metadata: {
          code: locked.code,
          revision: locked.revision,
          openingTreatment: locked.openingTreatment,
          reviewNote
        }
      });

      return this.loadFormattedDetail(tx, locked.id, actorId, roles);
    });
  }

  async returnRecord(actorId: string, recordId: string, input: ReturnBankFeeDto) {
    const id = recordId?.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的银行手续费单编号");
    }
    const returnReason = input.returnReason?.trim();
    if (!returnReason) {
      throw new BadRequestException("请填写退回原因");
    }
    const now = new Date();

    return this.withSerializableRetry(async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_REVIEW_ROLES.includes(role))) {
        throw new ForbiddenException("仅财务主管可退回待复核的银行手续费单");
      }

      const locked = await this.lockBankFeeRow(tx, id);
      const nextStatus = sixStateReviewStateAfterAction(
        locked.status,
        "return",
        "仅待财务主管复核状态的银行手续费单可以退回"
      );
      if (locked.revision !== input.expectedRevision) {
        throw new ConflictException("该银行手续费单已被修改，请刷新后重试");
      }

      await tx.bankFeeRegistration.update({
        where: { id: locked.id },
        data: {
          status: nextStatus,
          returnedAt: now,
          returnedByUserId: actorId,
          returnReason
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.bank_fee.return",
        businessType: "bank_fee_registration",
        businessId: locked.id,
        metadata: {
          code: locked.code,
          revision: locked.revision,
          returnReason
        }
      });

      return this.loadFormattedDetail(tx, locked.id, actorId, roles);
    });
  }

  async withdraw(
    actorId: string,
    recordId: string,
    input: WithdrawBankFeeDto = {}
  ) {
    const id = recordId?.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的银行手续费单编号");
    }
    const withdrawReason = input.reason?.trim() || input.note?.trim() || null;

    return this.withSerializableRetry(async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      const locked = await this.lockBankFeeRow(tx, id);
      if (locked.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可撤回待复核的银行手续费单");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        locked.status,
        "withdraw",
        "仅待财务主管复核状态的银行手续费单可以撤回"
      );
      if (
        input.expectedRevision !== undefined &&
        locked.revision !== input.expectedRevision
      ) {
        throw new ConflictException("该银行手续费单已被修改，请刷新后重试");
      }

      await tx.bankFeeRegistration.update({
        where: { id: locked.id },
        data: {
          status: nextStatus
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.bank_fee.withdraw",
        businessType: "bank_fee_registration",
        businessId: locked.id,
        metadata: {
          code: locked.code,
          revision: locked.revision,
          reason: withdrawReason
        }
      });

      return this.loadFormattedDetail(tx, locked.id, actorId, roles);
    });
  }

  async updateDraft(
    actorId: string,
    recordId: string,
    input: UpdateBankFeeDraftDto
  ) {
    const id = recordId?.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的银行手续费单编号");
    }
    const now = new Date();

    return this.withSerializableRetry(async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权编辑银行手续费草稿单");
      }

      const locked = await this.lockBankFeeRow(tx, id);
      if (locked.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可编辑草稿状态的银行手续费单");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        locked.status,
        "edit_draft",
        "仅草稿状态的银行手续费单可以保存草稿修改"
      );
      if (
        input.expectedRevision !== undefined &&
        locked.revision !== input.expectedRevision
      ) {
        throw new ConflictException("该银行手续费单已被修改，请刷新后重试");
      }

      const openingTreatment = (input.openingTreatment ??
        locked.openingTreatment) as BankFeeOpeningTreatment;
      if (openingTreatment !== locked.openingTreatment) {
        throw new BadRequestException(
          "草稿编辑不可变更余额口径；如需更换口径，请先放弃草稿后重新登记"
        );
      }

      const normalized = normalizeStandaloneBankFeeInput(
        {
          scopeKey: input.scopeKey,
          openingTreatment,
          feeCategory: input.feeCategory,
          amountYuan: input.amountYuan,
          occurredOn: input.occurredOn,
          evidenceReference: input.evidenceReference,
          evidenceFileId: input.evidenceFileId,
          note: input.note,
          feeSourceAllocations: input.feeSourceAllocations
        },
        now
      );

      const account = await this.lockActiveCompanyAccountByScope(
        tx,
        normalized.scopeKey,
        false
      );
      const snapshot = await this.loadAccountSnapshot(tx, account.id);
      const anchorAsOfDate =
        snapshot.current?.asOfDate ??
        snapshot.latestAsOfDate ??
        chinaDateOnly(now);

      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: normalized.occurredOn,
        openingTreatment: normalized.openingTreatment,
        anchorAsOfDate,
        currentBalanceKnown: Boolean(
          snapshot.current && snapshot.current.balanceYuan !== null
        ),
        hasPendingCorrection: snapshot.hasPendingCorrection,
        isResubmit: openingTreatment === "included_in_opening"
      });

      if (normalized.evidenceFileId) {
        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: normalized.evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "银行手续费",
          keepExistingFileId: locked.evidenceFileId,
          excludeSelf: { table: "BankFeeRegistration", id: locked.id }
        });
      }

      if (input.feeSourceAllocations !== undefined) {
        await this.rebuildDraftSourceAllocations(tx, {
          bankFeeId: locked.id,
          snapshot,
          allocations: normalized.manualAllocations ?? []
        });
      }

      const fingerprint = buildBankFeePayloadFingerprint({
        scopeKey: normalized.scopeKey,
        openingTreatment: locked.openingTreatment,
        feeCategory: normalized.feeCategory,
        amountCents: normalized.amountCents.toString(),
        occurredOn: normalized.occurredOn,
        evidenceReference: normalized.evidenceReference,
        evidenceFileId: normalized.evidenceFileId,
        note: normalized.note,
        manualAllocations: normalized.manualAllocations ?? null,
        revision: locked.revision
      });

      await tx.bankFeeRegistration.update({
        where: { id: locked.id },
        data: {
          status: nextStatus,
          feeCategory: normalized.feeCategory,
          accountId: account.id,
          scopeKey: account.scopeKey,
          companyEntityId: account.companyEntityId,
          accountNameSnapshot: account.companyName,
          anchorAsOfDate,
          amountCents: normalized.amountCents,
          occurredOn: normalized.occurredOn,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note,
          payloadFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.bank_fee.update_draft",
        businessType: "bank_fee_registration",
        businessId: locked.id,
        metadata: {
          code: locked.code,
          revision: locked.revision,
          scopeKey: account.scopeKey,
          amountCents: normalized.amountCents.toString(),
          occurredOn: normalized.occurredOn,
          rebuiltAllocations: input.feeSourceAllocations !== undefined
        }
      });

      return this.loadFormattedDetail(tx, locked.id, actorId, roles);
    });
  }

  async resubmit(actorId: string, recordId: string, input: ResubmitBankFeeDto) {
    const id = recordId?.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的银行手续费单编号");
    }
    const now = new Date();

    return this.withSerializableRetry(async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权重提银行手续费单");
      }

      const locked = await this.lockBankFeeRow(tx, id);
      if (locked.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可修改重提银行手续费单");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        locked.status,
        "resubmit",
        "仅草稿或已退回待修改状态的银行手续费单可以重提"
      );
      if (
        input.expectedRevision !== undefined &&
        locked.revision !== input.expectedRevision
      ) {
        throw new ConflictException("该银行手续费单已被修改，请刷新后重试");
      }

      const openingTreatment = (input.openingTreatment ??
        locked.openingTreatment) as BankFeeOpeningTreatment;
      if (openingTreatment !== locked.openingTreatment) {
        throw new BadRequestException(
          "重提银行手续费单不可变更余额口径；如需更换口径，请先作废放弃后重新登记"
        );
      }

      const normalized = normalizeStandaloneBankFeeInput(
        {
          scopeKey: input.scopeKey,
          openingTreatment,
          feeCategory: input.feeCategory,
          amountYuan: input.amountYuan,
          occurredOn: input.occurredOn,
          evidenceReference: input.evidenceReference,
          evidenceFileId: input.evidenceFileId,
          note: input.note,
          feeSourceAllocations: input.feeSourceAllocations
        },
        now
      );

      const account = await this.lockActiveCompanyAccountByScope(
        tx,
        normalized.scopeKey,
        false
      );
      const snapshot = await this.loadAccountSnapshot(tx, account.id);
      const anchorAsOfDate =
        snapshot.current?.asOfDate ??
        snapshot.latestAsOfDate ??
        chinaDateOnly(now);

      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: normalized.occurredOn,
        openingTreatment: normalized.openingTreatment,
        anchorAsOfDate,
        currentBalanceKnown: Boolean(
          snapshot.current && snapshot.current.balanceYuan !== null
        ),
        hasPendingCorrection: snapshot.hasPendingCorrection,
        isResubmit: openingTreatment === "included_in_opening"
      });

      if (normalized.evidenceFileId) {
        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: normalized.evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "银行手续费",
          keepExistingFileId: locked.evidenceFileId,
          excludeSelf: { table: "BankFeeRegistration", id: locked.id }
        });
      }

      if (input.feeSourceAllocations !== undefined) {
        await this.rebuildDraftSourceAllocations(tx, {
          bankFeeId: locked.id,
          snapshot,
          allocations: normalized.manualAllocations ?? []
        });
      }

      const nextRevision = locked.revision + 1;
      const fingerprint = buildBankFeePayloadFingerprint({
        scopeKey: normalized.scopeKey,
        openingTreatment: locked.openingTreatment,
        feeCategory: normalized.feeCategory,
        amountCents: normalized.amountCents.toString(),
        occurredOn: normalized.occurredOn,
        evidenceReference: normalized.evidenceReference,
        evidenceFileId: normalized.evidenceFileId,
        note: normalized.note,
        manualAllocations: normalized.manualAllocations ?? null,
        revision: nextRevision
      });

      await tx.bankFeeRegistration.update({
        where: { id: locked.id },
        data: {
          status: nextStatus,
          revision: nextRevision,
          feeCategory: normalized.feeCategory,
          accountId: account.id,
          scopeKey: account.scopeKey,
          companyEntityId: account.companyEntityId,
          accountNameSnapshot: account.companyName,
          anchorAsOfDate,
          amountCents: normalized.amountCents,
          occurredOn: normalized.occurredOn,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note,
          ...CLEARED_SIX_STATE_RETURN_FIELDS,
          payloadFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.bank_fee.resubmit",
        businessType: "bank_fee_registration",
        businessId: locked.id,
        metadata: {
          code: locked.code,
          fromStatus: locked.status,
          revision: nextRevision,
          scopeKey: account.scopeKey,
          amountCents: normalized.amountCents.toString(),
          occurredOn: normalized.occurredOn,
          rebuiltAllocations: input.feeSourceAllocations !== undefined
        }
      });

      return this.loadFormattedDetail(tx, locked.id, actorId, roles);
    });
  }

  async cancel(
    actorId: string,
    recordId: string,
    input: CancelBankFeeDto = {}
  ) {
    const id = recordId?.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的银行手续费单编号");
    }
    const now = new Date();

    return this.withSerializableRetry(async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => BANK_FEE_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权作废放弃银行手续费单");
      }

      const locked = await this.lockBankFeeRow(tx, id);
      if (locked.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可作废放弃银行手续费单");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        locked.status,
        "cancel",
        "仅草稿或已退回待修改状态的银行手续费单可以作废放弃"
      );
      if (
        input.expectedRevision !== undefined &&
        locked.revision !== input.expectedRevision
      ) {
        throw new ConflictException("该银行手续费单已被修改，请刷新后重试");
      }

      const cancelReason =
        input.cancelReason?.trim() ||
        (locked.status === "draft" ? "发起人放弃草稿" : "发起人作废放弃");

      await tx.bankFeeRegistration.update({
        where: { id: locked.id },
        data: {
          status: nextStatus,
          cancelledAt: now,
          cancelledByUserId: actorId,
          cancelReason
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.bank_fee.cancel",
        businessType: "bank_fee_registration",
        businessId: locked.id,
        metadata: {
          code: locked.code,
          fromStatus: locked.status,
          revision: locked.revision,
          cancelReason
        }
      });

      return this.loadFormattedDetail(tx, locked.id, actorId, roles);
    });
  }

  async reverse(actorId: string, recordId: string, input: ReverseBankFeeDto) {
    const id = recordId?.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的银行手续费单编号");
    }
    const reason = input.reason?.trim();
    if (!reason) {
      throw new BadRequestException("请填写冲销原因");
    }
    const idempotencyKey = input.idempotencyKey.trim();
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;
    const now = new Date();

    return this.withSerializableRetry(async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      assertBankFeeReversalAuthority(roles);

      if (!input.confirmationPassword?.trim()) {
        throw new BadRequestException("冲销作废必须输入本人当前密码二次确认");
      }
      await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);

      const locked = await this.lockBankFeeRow(tx, id);
      await this.executeReversalInTx(tx, {
        locked,
        actorId,
        expectedRegistrationId,
        requireExpectedRegistrationIdOnDeduct: true,
        reason,
        idempotencyKey,
        auditAction: "fund_account.bank_fee.reverse",
        now
      });

      return this.loadFormattedDetail(tx, locked.id, actorId, roles);
    });
  }

  /**
   * Atomically records an attached-to-payment corporate bank fee within an outer
   * Batch 2 payment/transfer transaction. Returns `null` with zero DB overhead
   * when `bankFeeCents` is omitted or `0`.
   *
   * When `openingTreatment === "post_opening_deduct"`, callers MUST supply
   * `expectedRegistrationId` matching the account's current confirmed registration
   * at the moment this method is invoked inside `tx`.
   */
  async recordAttachedInTransaction(
    tx: Tx,
    params: RecordAttachedBankFeeParams
  ): Promise<BankFeeWithDetail | null> {
    const now = params.now ?? new Date();
    const normalized = normalizeAttachedBankFeeInput(
      {
        sourceBusinessType: params.sourceBusinessType,
        sourceBusinessId: params.sourceBusinessId,
        sourceBusinessCodeSnapshot: params.sourceBusinessCodeSnapshot,
        bankFeeCents: params.bankFeeCents,
        openingTreatment: params.openingTreatment,
        feeCategory: params.feeCategory,
        occurredOn: params.occurredOn,
        evidenceReference: params.evidenceReference,
        feeSourceAllocations: params.feeSourceAllocations
      },
      now
    );
    if (!normalized.enabled) {
      return null;
    }

    const idempotencyKey = params.idempotencyKey.trim();
    if (!idempotencyKey) {
      throw new BadRequestException("随单银行手续费缺少幂等凭据");
    }

    const roles = await this.activeRoles(tx, params.actorId);
    if (!roles.some((role) => BANK_FEE_WRITE_ROLES.includes(role))) {
      throw new ForbiddenException(
        "随单扣减公司银行手续费仅限出纳或财务主管操作"
      );
    }

    const existingBySource = await tx.bankFeeRegistration.findUnique({
      where: {
        sourceBusinessType_sourceBusinessId: {
          sourceBusinessType: normalized.sourceBusinessType,
          sourceBusinessId: normalized.sourceBusinessId
        }
      },
      include: BANK_FEE_DETAIL_INCLUDE
    });
    if (existingBySource) {
      if (existingBySource.idempotencyKey === idempotencyKey) {
        return existingBySource;
      }
      throw new ConflictException("该笔业务单据已关联登记银行手续费，请勿重复登记");
    }

    const account = await this.lockActiveCompanyAccountById(
      tx,
      params.accountId,
      normalized.openingTreatment === "post_opening_deduct"
    );

    const snapshot = await this.loadAccountSnapshot(tx, account.id);
    const anchorAsOfDate =
      snapshot.current?.asOfDate ??
      snapshot.latestAsOfDate ??
      chinaDateOnly(now);

    validateBankFeeOpeningDatePolicy({
      accountKind: "company",
      occurredOn: normalized.occurredOn,
      openingTreatment: normalized.openingTreatment,
      anchorAsOfDate,
      currentBalanceKnown: Boolean(
        snapshot.current && snapshot.current.balanceYuan !== null
      ),
      hasPendingCorrection: snapshot.hasPendingCorrection
    });

    const expectedRegistrationId = params.expectedRegistrationId?.trim() || null;
    let registrationId: string | null = null;
    let plannedAllocations: Array<{ sourceBatchId: string; amountYuan: string }> =
      [];

    if (normalized.openingTreatment === "post_opening_deduct") {
      if (!expectedRegistrationId) {
        throw new BadRequestException(
          "核对日后实扣随单银行手续费必须核对最新余额登记版本"
        );
      }
      if (!snapshot.current || snapshot.current.id !== expectedRegistrationId) {
        throw new ConflictException(
          "资金账户余额登记版本已变化，无法完成随单银行手续费扣减"
        );
      }

      const deduction = await this.applyPostOpeningDeduction(tx, {
        accountId: account.id,
        current: snapshot.current,
        latestVersion: snapshot.latestVersion,
        entryMode: "attached_to_payment",
        amountCents: normalized.amountCents,
        evidenceReference: normalized.evidenceReference,
        reason: `随单银行手续费实扣（${bankFeeSourceBusinessTypeLabel(normalized.sourceBusinessType)} · ${normalized.sourceBusinessCodeSnapshot ?? normalized.sourceBusinessId}）`,
        manualAllocations: normalized.manualAllocations,
        preferredSourceBatchIds: params.preferredSourceBatchIds,
        primaryPaymentAllocations: params.primaryPaymentAllocations,
        actorId: params.actorId,
        now,
        idempotencyKey: `bank-fee-attached-deduct:${idempotencyKey}`
      });
      registrationId = deduction.registrationId;
      plannedAllocations = deduction.allocations;
    }

    const code = await nextDailySequentialCode(
      tx.bankFeeRegistration,
      `SXF${chinaDateOnly(now).replaceAll("-", "")}-`,
      3
    );

    const fingerprint = buildBankFeePayloadFingerprint({
      accountId: account.id,
      expectedRegistrationId,
      entryMode: "attached_to_payment",
      sourceBusinessType: normalized.sourceBusinessType,
      sourceBusinessId: normalized.sourceBusinessId,
      openingTreatment: normalized.openingTreatment,
      feeCategory: normalized.feeCategory,
      amountCents: normalized.amountCents.toString(),
      occurredOn: normalized.occurredOn,
      evidenceReference: normalized.evidenceReference,
      manualAllocations: normalized.manualAllocations ?? null
    });

    const bankFeeId = randomUUID();
    await tx.bankFeeRegistration.create({
      data: {
        id: bankFeeId,
        code,
        status: initialSixStateReviewStatus({ directConfirm: true }),
        revision: 1,
        entryMode: "attached_to_payment",
        feeCategory: normalized.feeCategory,
        accountId: account.id,
        scopeKey: account.scopeKey,
        companyEntityId: account.companyEntityId,
        accountNameSnapshot: account.companyName,
        openingTreatment: normalized.openingTreatment,
        anchorAsOfDate,
        amountCents: normalized.amountCents,
        occurredOn: normalized.occurredOn,
        sourceBusinessType: normalized.sourceBusinessType,
        sourceBusinessId: normalized.sourceBusinessId,
        sourceBusinessCodeSnapshot: normalized.sourceBusinessCodeSnapshot,
        evidenceReference: normalized.evidenceReference,
        evidenceFileId: null,
        note: null,
        registrationId,
        reversalRegistrationId: null,
        createdByUserId: params.actorId,
        confirmedAt: now,
        confirmedByUserId: params.actorId,
        reviewNote: "随业务出款单同步登记并生效",
        idempotencyKey,
        payloadFingerprint: fingerprint
      }
    });

    if (plannedAllocations.length > 0) {
      await tx.bankFeeSourceAllocation.createMany({
        data: plannedAllocations.map((line) => ({
          id: randomUUID(),
          bankFeeId,
          sourceBatchId: line.sourceBatchId,
          amountYuan: line.amountYuan
        }))
      });
      await this.enforcePostOpeningDeductConstraints(tx);
    }

    await this.audit.record(tx, {
      actorUserId: params.actorId,
      action: "fund_account.bank_fee.register_attached",
      businessType: "bank_fee_registration",
      businessId: bankFeeId,
      metadata: {
        code,
        scopeKey: account.scopeKey,
        companyName: account.companyName,
        entryMode: "attached_to_payment",
        sourceBusinessType: normalized.sourceBusinessType,
        sourceBusinessId: normalized.sourceBusinessId,
        sourceBusinessCodeSnapshot: normalized.sourceBusinessCodeSnapshot,
        feeCategory: normalized.feeCategory,
        openingTreatment: normalized.openingTreatment,
        amountCents: normalized.amountCents.toString(),
        amountYuan: normalized.amountYuan2,
        occurredOn: normalized.occurredOn,
        registrationId
      }
    });

    return tx.bankFeeRegistration.findUniqueOrThrow({
      where: { id: bankFeeId },
      include: BANK_FEE_DETAIL_INCLUDE
    });
  }

  /**
   * Reverses an attached-to-payment bank fee in the same transaction as the
   * parent payment reversal/correction. No-ops cleanly if the parent had no bank fee.
   */
  async reverseAttachedInTransaction(
    tx: Tx,
    params: ReverseAttachedBankFeeParams
  ): Promise<BankFeeWithDetail | null> {
    const reason = params.reason?.trim();
    if (!reason) {
      throw new BadRequestException("请填写随原单冲销银行手续费的原因");
    }
    const idempotencyKey = params.idempotencyKey.trim();
    if (!idempotencyKey) {
      throw new BadRequestException("随原单冲销银行手续费缺少幂等凭据");
    }

    const roles = await this.activeRoles(tx, params.actorId);
    assertBankFeeReversalAuthority(roles);

    const existing = await tx.bankFeeRegistration.findUnique({
      where: {
        sourceBusinessType_sourceBusinessId: {
          sourceBusinessType: params.sourceBusinessType,
          sourceBusinessId: params.sourceBusinessId
        }
      },
      select: { id: true }
    });
    if (!existing) {
      return null;
    }

    const locked = await this.lockBankFeeRow(tx, existing.id);
    if (
      locked.status === "reversed" &&
      (locked.reversalIdempotencyKey === idempotencyKey ||
        params.skipIfAlreadyReversed === true)
    ) {
      return tx.bankFeeRegistration.findUniqueOrThrow({
        where: { id: locked.id },
        include: BANK_FEE_DETAIL_INCLUDE
      });
    }

    await this.executeReversalInTx(tx, {
      locked,
      actorId: params.actorId,
      expectedRegistrationId: params.expectedRegistrationId?.trim() || null,
      requireExpectedRegistrationIdOnDeduct: true,
      reason,
      idempotencyKey,
      auditAction: "fund_account.bank_fee.reverse_attached",
      now: params.now ?? new Date()
    });

    return tx.bankFeeRegistration.findUniqueOrThrow({
      where: { id: locked.id },
      include: BANK_FEE_DETAIL_INCLUDE
    });
  }

  private async executeReversalInTx(
    tx: Tx,
    params: {
      locked: {
        id: string;
        code: string;
        status: string;
        openingTreatment: string;
        accountId: string;
        amountCents: bigint;
        registrationId: string | null;
        reversalRegistrationId: string | null;
        reversalIdempotencyKey: string | null;
        reversalReason: string | null;
      };
      actorId: string;
      expectedRegistrationId: string | null;
      requireExpectedRegistrationIdOnDeduct: boolean;
      reason: string;
      idempotencyKey: string;
      auditAction: string;
      now: Date;
    }
  ): Promise<void> {
    const { locked, actorId, expectedRegistrationId, reason, idempotencyKey, auditAction, now } =
      params;

    if (
      locked.status === "reversed" &&
      locked.reversalIdempotencyKey === idempotencyKey &&
      locked.reversalReason === reason
    ) {
      return;
    }

    const nextStatus = sixStateReviewStateAfterAction(
      locked.status,
      "reverse",
      (status) =>
        status === "reversed"
          ? "该笔银行手续费已冲销作废，请勿重复操作"
          : "仅已生效状态的银行手续费单允许冲销作废"
    );

    let reversalRegistrationId: string | null = null;
    if (locked.openingTreatment === "post_opening_deduct") {
      await this.lockActiveCompanyAccountById(tx, locked.accountId, true);
      const snapshot = await this.loadAccountSnapshot(tx, locked.accountId);
      if (params.requireExpectedRegistrationIdOnDeduct && !expectedRegistrationId) {
        throw new BadRequestException(
          "冲销核对日后实扣银行手续费必须核对最新余额登记版本"
        );
      }
      if (
        expectedRegistrationId &&
        (!snapshot.current || snapshot.current.id !== expectedRegistrationId)
      ) {
        throw new ConflictException(
          "资金账户余额登记版本已变化，请刷新后重新办理冲销"
        );
      }

      const contexts = await this.loadAccountReversalContexts(tx, [
        locked.accountId
      ]);
      const ctx = contexts.get(locked.accountId);
      const allocations = await tx.bankFeeSourceAllocation.findMany({
        where: { bankFeeId: locked.id },
        select: { sourceBatchId: true, amountYuan: true }
      });

      const evaluation = evaluateBankFeeReversalEligibility({
        status: locked.status,
        openingTreatment: "post_opening_deduct",
        currentConfirmed: ctx?.currentConfirmed ?? null,
        pendingReview: ctx?.pendingReview ?? true,
        lineageBatches: ctx?.lineageBatches ?? [],
        originRegistrationVersion: locked.registrationId
          ? ctx?.versionByRegistrationId.get(locked.registrationId) ?? null
          : null,
        maxConfirmedCorrectionVersion: ctx?.maxConfirmedCorrectionVersion ?? null,
        allocations,
        expectedFeeYuan: bankFeeCentsToYuan4(locked.amountCents)
      });

      if (!evaluation.reversible || !snapshot.current) {
        throw new ConflictException(
          evaluation.blockedReason ?? "当前账户状态不允许冲销该笔银行手续费"
        );
      }

      const restoration = planBankFeeReversalBatchRestoration({
        currentConfirmed: snapshot.current,
        targetRestorations: evaluation.targetRestorations,
        expectedFeeYuan: bankFeeCentsToYuan4(locked.amountCents)
      });

      const regId = randomUUID();
      await tx.fundAccountBalanceRegistration.create({
        data: {
          id: regId,
          accountId: locked.accountId,
          version: snapshot.latestVersion + 1,
          kind: "bank_fee_reversal",
          status: "confirmed",
          previousRegistrationId: snapshot.current.id,
          approvalInstanceId: null,
          balanceYuan: restoration.nextBalanceYuan,
          coveredExecutionIds: snapshot.current.coveredExecutionIds,
          transferId: null,
          asOfDate: snapshot.current.asOfDate,
          evidenceReference: `冲销银行手续费 ${locked.code}`,
          reconciliationNote: snapshot.current.reconciliationNote,
          reason: `银行手续费冲销回补（${locked.code}）：${reason}`,
          idempotencyKey: `bank-fee-reversal:${idempotencyKey}`,
          payloadFingerprint: buildBankFeePayloadFingerprint({
            bankFeeId: locked.id,
            reason,
            restoration
          }),
          createdByUserId: actorId,
          confirmedByUserId: actorId,
          confirmedAt: now,
          reviewNote: "财务主管冲销银行手续费回补原扣减批次余额"
        }
      });

      await tx.fundAccountSourceBatch.createMany({
        data: restoration.clonedSources.map((batch) => ({
          id: randomUUID(),
          registrationId: regId,
          lineNo: batch.lineNo,
          amountYuan: batch.amountYuan,
          sourceStatus: batch.sourceStatus,
          sourceName: batch.sourceName,
          projectStatus: batch.projectStatus,
          projectId: batch.projectId,
          previousSourceBatchId: batch.previousSourceBatchId
        }))
      });
      reversalRegistrationId = regId;
    }

    await tx.bankFeeRegistration.update({
      where: { id: locked.id },
      data: {
        status: nextStatus,
        reversedAt: now,
        reversedByUserId: actorId,
        reversalReason: reason,
        reversalRegistrationId,
        reversalIdempotencyKey: idempotencyKey
      }
    });

    if (reversalRegistrationId) {
      await this.enforcePostOpeningReversalConstraints(tx);
    }

    await this.audit.record(tx, {
      actorUserId: actorId,
      action: auditAction,
      businessType: "bank_fee_registration",
      businessId: locked.id,
      metadata: {
        code: locked.code,
        openingTreatment: locked.openingTreatment,
        amountCents: locked.amountCents.toString(),
        reason,
        reversalRegistrationId
      }
    });
  }

  private async applyPostOpeningDeduction(
    tx: Tx,
    params: {
      accountId: string;
      current: NonNullable<AccountBalanceSnapshot["current"]>;
      latestVersion: number;
      entryMode: BankFeeEntryMode;
      amountCents: bigint;
      evidenceReference: string;
      reason: string;
      manualAllocations?: readonly BankFeeAllocationAdjustmentInput[];
      preferredSourceBatchIds?: readonly string[];
      primaryPaymentAllocations?: readonly BankFeePrimaryPaymentDeductionInput[];
      actorId: string;
      now: Date;
      idempotencyKey: string;
    }
  ): Promise<{
    registrationId: string;
    allocations: Array<{ sourceBatchId: string; amountYuan: string }>;
  }> {
    const available = await availableRegisteredBalance(tx, params.current);
    const pendingAllocationSourceIds = available.pendingAllocations.flatMap(
      (pending) => pending.candidateSourceIds
    );
    const hasAmbiguousTransferHold = available.heldTransferAllocations.some(
      (hold) => hold.candidateSourceIds.length !== 1
    );

    let plan;
    try {
      plan = planBankFeeSourceAllocations({
        entryMode: params.entryMode,
        feeCents: params.amountCents,
        accountKind: "company",
        availableBalanceYuan: available.balanceYuan?.toFixed(4) ?? null,
        sources: available.sources.map((source) => ({
          id: source.id,
          lineNo: source.lineNo,
          amountYuan: source.amountYuan.toFixed(4),
          sourceStatus: source.sourceStatus,
          sourceName: source.sourceName,
          projectStatus: source.projectStatus,
          projectId: source.projectId
        })),
        pendingAllocationSourceIds,
        hasAmbiguousTransferHold,
        preferredSourceBatchIds: params.preferredSourceBatchIds,
        primaryPaymentAllocations: params.primaryPaymentAllocations,
        manualAllocations: params.manualAllocations
      });
    } catch (error) {
      translateBankFeeAllocationError(error);
    }

    if (!params.current.balanceYuan) {
      throw new ConflictException(
        "资金账户余额待核对（未知），暂不可扣减银行手续费"
      );
    }

    let applied;
    try {
      applied = applyBankFeeDeductionsToReconciledBatches({
        reconciledBalanceYuan: params.current.balanceYuan.toFixed(4),
        reconciledSources: params.current.sources.map((source) => ({
          id: source.id,
          lineNo: source.lineNo,
          amountYuan: source.amountYuan.toFixed(4),
          sourceStatus: source.sourceStatus,
          sourceName: source.sourceName,
          projectStatus: source.projectStatus,
          projectId: source.projectId
        })),
        allocations: plan.allocations.map((line) => ({
          sourceBatchId: line.sourceBatchId,
          amountYuan: line.amountYuan
        })),
        expectedFeeYuan: plan.feeYuan
      });
    } catch (error) {
      translateBankFeeAllocationError(error);
    }

    const regId = randomUUID();
    await tx.fundAccountBalanceRegistration.create({
      data: {
        id: regId,
        accountId: params.accountId,
        version: params.latestVersion + 1,
        kind: "bank_fee",
        status: "confirmed",
        previousRegistrationId: params.current.id,
        approvalInstanceId: null,
        balanceYuan: applied.nextBalanceYuan,
        coveredExecutionIds: params.current.coveredExecutionIds,
        transferId: null,
        asOfDate: params.current.asOfDate,
        evidenceReference: params.evidenceReference,
        reconciliationNote: params.current.reconciliationNote,
        reason: params.reason,
        idempotencyKey: params.idempotencyKey,
        payloadFingerprint: buildBankFeePayloadFingerprint({
          previousRegistrationId: params.current.id,
          amountCents: params.amountCents.toString(),
          allocations: plan.allocations
        }),
        createdByUserId: params.actorId,
        confirmedByUserId: params.actorId,
        confirmedAt: params.now,
        reviewNote: "银行手续费按核对日后实扣直接生效"
      }
    });

    await tx.fundAccountSourceBatch.createMany({
      data: applied.clonedSources.map((batch) => ({
        id: randomUUID(),
        registrationId: regId,
        lineNo: batch.lineNo,
        amountYuan: batch.amountYuan,
        sourceStatus: batch.sourceStatus,
        sourceName: batch.sourceName,
        projectStatus: batch.projectStatus,
        projectId: batch.projectId,
        previousSourceBatchId: batch.previousSourceBatchId
      }))
    });

    return {
      registrationId: regId,
      allocations: plan.allocations.map((line) => ({
        sourceBatchId: line.sourceBatchId,
        amountYuan: line.amountYuan
      }))
    };
  }

  private async lockActiveCompanyAccountByScope(
    tx: Tx,
    scopeKey: string,
    bumpWriteRevision = true
  ): Promise<{ id: string; scopeKey: string; companyEntityId: string; companyName: string }> {
    const account = await tx.registeredFundAccount.findUnique({
      where: { scopeKey },
      select: { id: true }
    });
    if (!account) {
      if (scopeKey === "public_cash") {
        throw new BadRequestException("公共现金账户不支持登记银行手续费");
      }
      throw new NotFoundException("所选我方公司对公资金账户不存在");
    }
    return this.lockActiveCompanyAccountById(tx, account.id, bumpWriteRevision);
  }

  private async lockActiveCompanyAccountById(
    tx: Tx,
    accountId: string,
    bumpWriteRevision = true
  ): Promise<{ id: string; scopeKey: string; companyEntityId: string; companyName: string }> {
    const lockedRows = await tx.$queryRaw<
      Array<{
        id: string;
        scopeKey: string;
        kind: string;
        companyEntityId: string | null;
      }>
    >(
      Prisma.sql`SELECT id, "scopeKey", kind, "companyEntityId" FROM public."RegisteredFundAccount" WHERE id = ${accountId} FOR UPDATE`
    );
    const row = lockedRows[0];
    if (!row) {
      throw new NotFoundException("所选我方公司对公资金账户不存在");
    }
    if (
      row.kind !== "company" ||
      row.scopeKey === "public_cash" ||
      !row.companyEntityId ||
      row.scopeKey !== `company:${row.companyEntityId}`
    ) {
      throw new BadRequestException(
        "公共现金或非对公银行账户禁止登记银行手续费"
      );
    }

    const company = await tx.companyEntity.findUnique({
      where: { id: row.companyEntityId },
      select: { id: true, name: true, isActive: true }
    });
    if (!company || !company.isActive) {
      throw new ConflictException("该对公账户所属公司主体已停用，无法办理银行手续费");
    }

    if (bumpWriteRevision) {
      await tx.registeredFundAccount.update({
        where: { id: row.id },
        data: { writeRevision: { increment: 1 } }
      });
    }

    return {
      id: row.id,
      scopeKey: row.scopeKey,
      companyEntityId: company.id,
      companyName: company.name
    };
  }

  private async lockBankFeeRow(tx: Tx, id: string) {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        code: string;
        status: string;
        revision: number;
        entryMode: string;
        openingTreatment: string;
        accountId: string;
        amountCents: bigint;
        createdByUserId: string;
        confirmedByUserId: string | null;
        reviewNote: string | null;
        evidenceFileId: string | null;
        registrationId: string | null;
        reversalRegistrationId: string | null;
        reversalIdempotencyKey: string | null;
        reversalReason: string | null;
      }>
    >(
      Prisma.sql`SELECT id, code, status, revision, "entryMode", "openingTreatment", "accountId", "amountCents", "createdByUserId", "confirmedByUserId", "reviewNote", "evidenceFileId", "registrationId", "reversalRegistrationId", "reversalIdempotencyKey", "reversalReason" FROM public."BankFeeRegistration" WHERE id = ${id} FOR UPDATE`
    );
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException("所选银行手续费记录不存在");
    }
    return locked;
  }

  private async loadAccountSnapshot(
    tx: Tx,
    accountId: string
  ): Promise<AccountBalanceSnapshot> {
    const [confirmed, latest, pending] = await Promise.all([
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId, status: "confirmed" },
        orderBy: { version: "desc" },
        include: {
          sources: { orderBy: { lineNo: "asc" } }
        }
      }),
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId },
        orderBy: { version: "desc" },
        select: { version: true, asOfDate: true }
      }),
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId, status: "pending_review" },
        select: { id: true }
      })
    ]);

    return {
      current: confirmed ?? null,
      latestVersion: latest?.version ?? 0,
      latestAsOfDate: latest?.asOfDate ?? null,
      hasPendingCorrection: Boolean(pending)
    };
  }

  private async loadAccountReversalContexts(
    tx: Tx,
    accountIds: readonly string[]
  ): Promise<Map<string, AccountReversalContext>> {
    const uniqueIds = [...new Set(accountIds.filter(Boolean))];
    const map = new Map<string, AccountReversalContext>();

    for (const accountId of uniqueIds) {
      const [currentConfirmed, pendingRow, maxCorrection, registrations] =
        await Promise.all([
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: { orderBy: { lineNo: "asc" } } }
          }),
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId, status: "pending_review" },
            select: { id: true }
          }),
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId, status: "confirmed", kind: "correction" },
            orderBy: { version: "desc" },
            select: { version: true }
          }),
          tx.fundAccountBalanceRegistration.findMany({
            where: { accountId },
            select: { id: true, version: true }
          })
        ]);

      const regIds = registrations.map((r) => r.id);
      const lineageBatches = regIds.length
        ? await tx.fundAccountSourceBatch.findMany({
            where: { registrationId: { in: regIds } },
            select: { id: true, previousSourceBatchId: true }
          })
        : [];

      map.set(accountId, {
        currentConfirmed: currentConfirmed
          ? {
              id: currentConfirmed.id,
              version: currentConfirmed.version,
              balanceYuan: currentConfirmed.balanceYuan,
              sources: currentConfirmed.sources.map((s) => ({
                id: s.id,
                lineNo: s.lineNo,
                amountYuan: s.amountYuan,
                sourceStatus: s.sourceStatus,
                sourceName: s.sourceName,
                projectStatus: s.projectStatus,
                projectId: s.projectId
              }))
            }
          : null,
        pendingReview: Boolean(pendingRow),
        lineageBatches,
        maxConfirmedCorrectionVersion: maxCorrection?.version ?? null,
        versionByRegistrationId: new Map(
          registrations.map((r) => [r.id, r.version])
        )
      });
    }

    return map;
  }

  private async loadProjectNamesForRows(
    tx: Tx,
    rows: readonly BankFeeWithDetail[]
  ): Promise<Map<string, string>> {
    const projectIds = [
      ...new Set(
        rows.flatMap((row) =>
          row.sourceAllocations
            .map((alloc) => alloc.sourceBatch.projectId)
            .filter((id): id is string => Boolean(id))
        )
      )
    ];
    if (!projectIds.length) return new Map();
    const projects = await tx.project.findMany({
      where: { id: { in: projectIds } },
      select: { id: true, name: true }
    });
    return new Map(projects.map((p) => [p.id, p.name]));
  }

  private async loadFormattedDetail(
    tx: Tx,
    id: string,
    actorId: string,
    roles: readonly RoleKey[],
    options?: { enforceDraftOwnerOnly?: boolean }
  ) {
    const row = await tx.bankFeeRegistration.findUnique({
      where: { id },
      include: BANK_FEE_DETAIL_INCLUDE
    });
    if (!row) {
      throw new NotFoundException("所选银行手续费记录不存在");
    }
    if (
      options?.enforceDraftOwnerOnly &&
      !canReadDraftRecord({
        status: row.status,
        actorUserId: actorId,
        ownerUserIds: [row.createdByUserId]
      })
    ) {
      throw new ForbiddenException("当前账号无权查看他人银行手续费草稿");
    }
    const [contexts, projectNames] = await Promise.all([
      this.loadAccountReversalContexts(tx, [row.accountId]),
      this.loadProjectNamesForRows(tx, [row])
    ]);
    return this.formatRowView(
      row,
      actorId,
      roles,
      contexts.get(row.accountId),
      projectNames
    );
  }

  private async rebuildDraftSourceAllocations(
    tx: Tx,
    params: {
      bankFeeId: string;
      snapshot: AccountBalanceSnapshot;
      allocations: ReadonlyArray<{ sourceBatchId: string; amountYuan: string }>;
    }
  ): Promise<void> {
    if (params.allocations.length > 0 && params.snapshot.current?.sources?.length) {
      const validIds = new Set(params.snapshot.current.sources.map((s) => s.id));
      for (const line of params.allocations) {
        if (!validIds.has(line.sourceBatchId)) {
          throw new BadRequestException(
            "所选资金来源批次不属于该账户当前确认余额登记，请刷新后重选"
          );
        }
      }
    }
    await tx.bankFeeSourceAllocation.deleteMany({
      where: { bankFeeId: params.bankFeeId }
    });
    if (params.allocations.length > 0) {
      await tx.bankFeeSourceAllocation.createMany({
        data: params.allocations.map((line) => ({
          id: randomUUID(),
          bankFeeId: params.bankFeeId,
          sourceBatchId: line.sourceBatchId,
          amountYuan: line.amountYuan
        }))
      });
    }
  }

  private formatRowView(
    row: BankFeeWithDetail,
    actorId: string,
    roles: readonly RoleKey[],
    context: AccountReversalContext | undefined,
    projectNames: Map<string, string>
  ) {
    const status = row.status as BankFeeRecordStatus;
    const entryMode = row.entryMode as BankFeeEntryMode;
    const feeCategory = row.feeCategory as BankFeeCategory;
    const openingTreatment = row.openingTreatment as BankFeeOpeningTreatment;
    const isFinanceDirector = canActorReverseBankFee(roles);
    const isCreator = row.createdByUserId === actorId;

    const reversalEval = evaluateBankFeeReversalEligibility({
      status,
      openingTreatment,
      currentConfirmed: context?.currentConfirmed ?? null,
      pendingReview: context?.pendingReview ?? true,
      lineageBatches: context?.lineageBatches ?? [],
      originRegistrationVersion: row.registrationId
        ? context?.versionByRegistrationId.get(row.registrationId) ?? null
        : null,
      maxConfirmedCorrectionVersion:
        context?.maxConfirmedCorrectionVersion ?? null,
      allocations: row.sourceAllocations.map((a) => ({
        sourceBatchId: a.sourceBatchId,
        amountYuan: a.amountYuan
      })),
      expectedFeeYuan: bankFeeCentsToYuan4(row.amountCents)
    });

    return {
      id: row.id,
      code: row.code,
      status,
      statusLabel:
        status === "draft" ? "草稿" : (BANK_FEE_STATUS_LABELS[status] ?? status),
      revision: row.revision,
      entryMode,
      entryModeLabel: BANK_FEE_ENTRY_MODE_LABELS[entryMode] ?? entryMode,
      feeCategory,
      feeCategoryLabel: bankFeeCategoryLabel(feeCategory),
      costAttributionLabel: BANK_FEE_COST_ATTRIBUTION_LABEL,
      accountId: row.accountId,
      scopeKey: row.scopeKey,
      companyEntityId: row.companyEntityId,
      companyName: row.companyEntity.name,
      accountNameSnapshot: row.accountNameSnapshot,
      openingTreatment,
      openingTreatmentLabel:
        BANK_FEE_OPENING_TREATMENT_LABELS[openingTreatment] ?? openingTreatment,
      anchorAsOfDate: row.anchorAsOfDate,
      amountCents: row.amountCents.toString(),
      amountYuan: bankFeeCentsToPlainYuan(row.amountCents),
      amountYuan4: bankFeeCentsToYuan4(row.amountCents),
      occurredOn: row.occurredOn,
      sourceBusinessType: row.sourceBusinessType,
      sourceBusinessTypeLabel: row.sourceBusinessType
        ? bankFeeSourceBusinessTypeLabel(row.sourceBusinessType)
        : null,
      sourceBusinessId: row.sourceBusinessId,
      sourceBusinessCodeSnapshot: row.sourceBusinessCodeSnapshot,
      evidenceReference: row.evidenceReference,
      evidenceFileId: row.evidenceFileId,
      evidenceFile: row.evidenceFile
        ? {
            id: row.evidenceFile.id,
            originalName: row.evidenceFile.originalName,
            mimeType: row.evidenceFile.mimeType,
            sizeBytes: row.evidenceFile.sizeBytes
          }
        : null,
      note: row.note,
      registrationId: row.registrationId,
      registrationVersion: row.registration?.version ?? null,
      reversalRegistrationId: row.reversalRegistrationId,
      reversalRegistrationVersion: row.reversalRegistration?.version ?? null,
      createdBy: row.createdBy,
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      confirmedBy: row.confirmedBy,
      reviewNote: row.reviewNote,
      returnedAt: row.returnedAt?.toISOString() ?? null,
      returnedBy: row.returnedBy,
      returnReason: row.returnReason,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelledBy: row.cancelledBy,
      cancelReason: row.cancelReason,
      reversedAt: row.reversedAt?.toISOString() ?? null,
      reversedBy: row.reversedBy,
      reversalReason: row.reversalReason,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      sourceAllocations: row.sourceAllocations.map((alloc) => ({
        id: alloc.id,
        sourceBatchId: alloc.sourceBatchId,
        amountYuan: new RegisteredBalanceDecimal(
          alloc.amountYuan.toFixed(4)
        ).toFixed(4),
        lineNo: alloc.sourceBatch.lineNo,
        sourceStatus: alloc.sourceBatch.sourceStatus,
        sourceName: alloc.sourceBatch.sourceName,
        projectStatus: alloc.sourceBatch.projectStatus,
        projectId: alloc.sourceBatch.projectId,
        projectName: alloc.sourceBatch.projectId
          ? projectNames.get(alloc.sourceBatch.projectId) ?? null
          : null
      })),
      availableActions: {
        canConfirm: isFinanceDirector && canSixStateReviewTransition(status, "confirm"),
        canReturn: isFinanceDirector && canSixStateReviewTransition(status, "return"),
        canWithdraw: isCreator && canSixStateReviewTransition(status, "withdraw"),
        canEditDraft: isCreator && canSixStateReviewTransition(status, "edit_draft"),
        canResubmit: isCreator && canSixStateReviewTransition(status, "resubmit"),
        canCancel: isCreator && canSixStateReviewTransition(status, "cancel"),
        canReverse:
          isFinanceDirector && canSixStateReviewTransition(status, "reverse") && reversalEval.reversible,
        reverseBlockedReason:
          canSixStateReviewTransition(status, "reverse") && !reversalEval.reversible
            ? reversalEval.blockedReason
            : null
      }
    };
  }

  private async enforcePostOpeningDeductConstraints(tx: Tx): Promise<void> {
    await tx.$executeRaw`SET CONSTRAINTS
      public."FundAccountBalanceRegistration_bank_fee",
      public."BankFeeRegistration_deduct_check",
      public."BankFeeSourceAllocation_deduct_check"
      IMMEDIATE`;
  }

  private async enforcePostOpeningReversalConstraints(tx: Tx): Promise<void> {
    await tx.$executeRaw`SET CONSTRAINTS
      public."FundAccountBalanceRegistration_bank_fee_reversal",
      public."BankFeeRegistration_reversal_check"
      IMMEDIATE`;
  }

  private async activeRoles(tx: Tx, actorId: string): Promise<RoleKey[]> {
    return this.companyRoles.resolveActiveRoleScopesInTransaction(tx, actorId);
  }

  private async withSerializableRetry<T>(
    fn: (tx: Tx) => Promise<T>
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(fn, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable
        });
      } catch (error) {
        lastError = error;
        if (isSerializationConflictError(error) && attempt < 2) {
          continue;
        }
        throw error;
      }
    }
    throw lastError;
  }
}
