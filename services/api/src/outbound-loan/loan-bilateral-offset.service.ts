import {
  canReadDraftRecord,
  filterVisibleDraftRecords,
  withDraftOwnerOnlyWhere
} from "../common/draft-visibility";
import {
  CLEARED_SIX_STATE_RETURN_FIELDS,
  canSixStateReviewTransition,
  initialSixStateReviewStatus,
  isSixStateReviewStatus,
  sixStateReviewStateAfterAction
} from "../common/six-state-review-lifecycle";
import {
  chinaDateOnly,
  parseOutboundLoanCounterpartyKey,
  requiredPastChinaDate,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { PrismaService } from "../database/prisma.service";
import {
  runReadOnlyTransaction,
  withSerializableRetry
} from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import {
  uploadMultipartPrivateFile,
  type DiskOrMemoryUploadedFile
} from "../file/uploaded-file";
import { nextDailySequentialCode } from "../fund-account/fund-account-code";
import { currentFundCompanyRoles } from "../fund-account/fund-account-duty";
import { assertFundVoucherFileBindable } from "../fund-account/fund-receipt-opening-policy";
import { FundReceiptReviewNotificationService } from "../fund-account/fund-receipt-review-notification.service";
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import {
  loadInboundRollingDataWithBilateralOffsets,
  loadSingleInboundRollingSnapshotWithBilateralOffsets
} from "./inbound-bilateral-rolling-ledger";
import {
  CancelLoanBilateralOffsetDto,
  ConfirmLoanBilateralOffsetDto,
  CreateLoanBilateralOffsetDto,
  ListLoanBilateralOffsetsQueryDto,
  ResubmitLoanBilateralOffsetDto,
  ReturnLoanBilateralOffsetDto,
  ReverseLoanBilateralOffsetDto,
  SaveLoanBilateralOffsetDraftDto,
  WithdrawLoanBilateralOffsetDto
} from "./loan-bilateral-offset.dto";
import {
  normalizePositiveOutboundLoanAmountYuan,
  OUTBOUND_LOAN_DUAL_TRACK_STATUS_LABELS,
  OUTBOUND_LOAN_LEDGER_READ_ROLES
} from "./outbound-loan-policy";
import {
  acquireContributorLock,
  acquireContributorLocksInOrder,
  loadAllOutboundLoanRollingData,
  loadSingleOutboundLoanRollingSnapshot
} from "./outbound-loan-rolling-ledger";

type Tx = Prisma.TransactionClient;

export const LOAN_BILATERAL_OFFSET_BUSINESS_TYPE = "loan_bilateral_offset";

export const LOAN_BILATERAL_OFFSET_WRITE_ROLES: readonly RoleKey[] = [
  "finance_director",
  "finance_staff"
];

export const LOAN_BILATERAL_OFFSET_READ_ROLES: readonly RoleKey[] = OUTBOUND_LOAN_LEDGER_READ_ROLES;

const DETAIL_INCLUDE = {
  evidenceFile: {
    select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
  },
  createdBy: { select: { id: true, name: true } },
  confirmedBy: { select: { id: true, name: true } },
  returnedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  reversedBy: { select: { id: true, name: true } }
} satisfies Prisma.LoanBilateralOffsetRecordInclude;

type BilateralOffsetWithDetail = Prisma.LoanBilateralOffsetRecordGetPayload<{
  include: typeof DETAIL_INCLUDE;
}>;

function sha256Hex(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function requiredTrimmedText(value: string | undefined | null, message: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) throw new BadRequestException(message);
  return trimmed;
}

function optionalTrimmedText(value: string | undefined | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeOffsetOn(raw?: string | null): string {
  const target = raw?.trim() || chinaDateOnly();
  try {
    requiredPastChinaDate(target, "互抵日期");
    return target;
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "互抵日期须为有效且不晚于今天的日期"
    );
  }
}

function decimalMin(a: Prisma.Decimal, b: Prisma.Decimal): Prisma.Decimal {
  return a.lte(b) ? a : b;
}

function translateBilateralConstraintError(error: unknown): never {
  if (error && typeof error === "object" && "message" in error) {
    const msg = String((error as { message?: unknown }).message ?? "");
    if (msg.includes("bilateral offset exceeds counterparty remaining outbound collectible principal")) {
      throw new ConflictException("互抵金额超过该往来对象当前对外出借净待还本金上限");
    }
    if (msg.includes("bilateral offset exceeds counterparty remaining inbound principal")) {
      throw new ConflictException(
        "互抵金额超过该往来对象扣减既有在途/已批正式归还申请与补录后的可抵扣借入本金上限"
      );
    }
    if (msg.includes("bilateral offset date cannot be in the future")) {
      throw new BadRequestException("互抵日期不能晚于今天");
    }
    if (msg.includes("terminal loan bilateral offset record is permanently immutable")) {
      throw new ConflictException("该双向互抵单据已终结，不可修改");
    }
    if (msg.includes("已绑定") || msg.includes("FileObject") || msg.includes("evidenceFileId")) {
      throw new ConflictException("所选互抵确认单附件已被其他单据占用，请重新上传");
    }
  }
  throw error;
}

@Injectable()
export class LoanBilateralOffsetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly reviewNotifications?: FundReceiptReviewNotificationService
  ) {}

  async options(actorId: string) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => LOAN_BILATERAL_OFFSET_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("仅财务主管或出纳可发起同人双向显式互抵");
      }

      const [outboundData, inboundData, pendingBilateralRows] = await Promise.all([
        loadAllOutboundLoanRollingData(tx),
        loadInboundRollingDataWithBilateralOffsets(tx),
        typeof tx.loanBilateralOffsetRecord?.findMany === "function"
          ? tx.loanBilateralOffsetRecord.findMany({
              where: { status: "pending_review", reversedAt: null },
              select: { counterpartyKey: true, status: true, reversedAt: true, amountYuan: true }
            })
          : Promise.resolve([])
      ]);
      const pendingBilateralByKey = new Map<string, Prisma.Decimal>();
      for (const row of pendingBilateralRows) {
        if (row.status !== "pending_review" || row.reversedAt) continue;
        const prev = pendingBilateralByKey.get(row.counterpartyKey) ?? new RegisteredBalanceDecimal(0);
        pendingBilateralByKey.set(row.counterpartyKey, prev.plus(row.amountYuan.toFixed(4)));
      }

      const candidates = [];
      for (const [key, outboundLedger] of outboundData.ledgersByCounterpartyKey.entries()) {
        if (key.startsWith("company:")) continue;
        const inboundLedger = inboundData.ledgersByContributorKey.get(key);
        if (!inboundLedger) continue;

        const pendingBilateral = pendingBilateralByKey.get(key) ?? new RegisteredBalanceDecimal(0);
        const rawOutboundNet = new RegisteredBalanceDecimal(
          outboundLedger.summary.netRemainingPrincipalYuan
        );
        const rawInboundAvailable = new RegisteredBalanceDecimal(
          inboundLedger.summary.totalAvailableForFormalApplyYuan
        );
        const outboundNet = rawOutboundNet.gt(pendingBilateral)
          ? rawOutboundNet.minus(pendingBilateral)
          : new RegisteredBalanceDecimal(0);
        const inboundAvailable = rawInboundAvailable.gt(pendingBilateral)
          ? rawInboundAvailable.minus(pendingBilateral)
          : new RegisteredBalanceDecimal(0);
        const inboundNet = new RegisteredBalanceDecimal(
          inboundLedger.summary.netRemainingPrincipalYuan
        );
        if (outboundNet.lte(0) || inboundAvailable.lte(0)) continue;

        const parsed = parseOutboundLoanCounterpartyKey(key);
        const outMeta = outboundData.metaByCounterpartyKey.get(key);
        const inMeta = inboundData.contributorMetaByKey.get(key);
        const bilateralSummary = inboundData.bilateralSummaryByContributorKey.get(key);
        const maxOffset = decimalMin(outboundNet, inboundAvailable);
        const referenceNetDiff = outboundNet.minus(inboundNet);

        candidates.push({
          counterpartyKey: key,
          counterpartyKind: parsed.borrowerKind,
          counterpartyId:
            parsed.borrowerKind === "construction_enterprise"
              ? parsed.value
              : (inMeta?.contributorId ?? outMeta?.borrowerBusinessPartyId ?? null),
          counterpartyName:
            outMeta?.borrowerName ?? inMeta?.contributorName ?? parsed.value,
          outboundTotalPrincipalYuan: outboundLedger.summary.totalPrincipalYuan,
          outboundNetRemainingYuan: outboundNet.toFixed(4),
          outboundConfirmedBilateralOffsetYuan:
            outboundLedger.summary.totalConfirmedBilateralOffsetYuan,
          inboundTotalPrincipalYuan: inboundLedger.summary.totalPrincipalYuan,
          inboundFormalOccupiedYuan: inboundLedger.summary.totalFormalReservedYuan,
          inboundNetRemainingYuan: inboundNet.toFixed(4),
          inboundAvailableForOffsetYuan: inboundAvailable.toFixed(4),
          inboundConfirmedBilateralOffsetYuan:
            bilateralSummary?.totalConfirmedYuan ?? "0.0000",
          maxOffsetYuan: maxOffset.toFixed(4),
          referenceNetDiffYuan: referenceNetDiff.toFixed(4),
          referenceNetDirection: referenceNetDiff.gt(0)
            ? "they_owe_us"
            : referenceNetDiff.lt(0)
              ? "we_owe_them"
              : "balanced"
        });
      }

      candidates.sort((a, b) => a.counterpartyName.localeCompare(b.counterpartyName, "zh"));

      const isFinanceDirector = roles.includes("finance_director");
      return {
        candidates,
        defaultOffsetOn: chinaDateOnly(),
        actorPermissions: {
          canDirectConfirm: isFinanceDirector,
          canSubmitForReview: !isFinanceDirector && roles.includes("finance_staff"),
          canReview: isFinanceDirector,
          canReverse: isFinanceDirector
        }
      };
    });
  }

  async uploadEvidenceFile(
    actorId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的双向互抵确认单附件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");

    await runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => LOAN_BILATERAL_OFFSET_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("仅财务主管或出纳可上传双向互抵确认单附件");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async list(actorId: string, query: ListLoanBilateralOffsetsQueryDto) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => LOAN_BILATERAL_OFFSET_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看同人双向显式互抵台账");
      }

      const includeReversed = query.includeReversed !== "false";
      const statusFilter: Prisma.LoanBilateralOffsetRecordWhereInput = query.status
        ? query.status === "reversed" && !includeReversed
          ? { status: { in: [] } }
          : { status: query.status }
        : includeReversed
          ? {}
          : { status: { not: "reversed" } };

      const keyword = query.keyword?.trim();
      const where: Prisma.LoanBilateralOffsetRecordWhereInput = {
        ...statusFilter,
        ...(query.counterpartyKey?.trim()
          ? { counterpartyKey: query.counterpartyKey.trim() }
          : {}),
        ...(keyword
          ? {
              OR: [
                { code: { contains: keyword, mode: "insensitive" } },
                { counterpartyNameSnapshot: { contains: keyword, mode: "insensitive" } },
                { basisText: { contains: keyword, mode: "insensitive" } }
              ]
            }
          : {})
      };

      const rawRows = await tx.loanBilateralOffsetRecord.findMany({
        where: withDraftOwnerOnlyWhere(
          where as Record<string, unknown>,
          actorId,
          { ownerFields: ["createdByUserId"] }
        ) as Prisma.LoanBilateralOffsetRecordWhereInput,
        include: DETAIL_INCLUDE,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 200
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      });

      const items = rows.map((row) => this.formatRecordView(row, actorId, roles));
      return { items };
    });
  }

  async detail(actorId: string, recordId: string) {
    const id = requiredTrimmedText(recordId, "请提供有效的双向互抵单据编号");
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => LOAN_BILATERAL_OFFSET_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看同人双向显式互抵详情");
      }

      const row = await tx.loanBilateralOffsetRecord.findUnique({
        where: { id },
        include: DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("双向显式互抵单据不存在");
      if (
        !canReadDraftRecord({
          status: row.status,
          actorUserId: actorId,
          ownerUserIds: [row.createdByUserId]
        })
      ) {
        throw new ForbiddenException("当前账号无权查看他人双向显式互抵草稿");
      }

      const [outboundSnapshot, inboundSnapshot] = await Promise.all([
        loadSingleOutboundLoanRollingSnapshot(tx, row.counterpartyKey),
        loadSingleInboundRollingSnapshotWithBilateralOffsets(tx, row.counterpartyKey)
      ]);

      return {
        ...this.formatRecordView(row, actorId, roles),
        outboundRollingSummary: outboundSnapshot.ledger.summary,
        inboundRollingSummary: inboundSnapshot.ledger.summary,
        inboundBilateralSummary: inboundSnapshot.bilateralSummary
      };
    });
  }

  async create(actorId: string, input: CreateLoanBilateralOffsetDto) {
    const counterpartyKey = requiredTrimmedText(input.counterpartyKey, "请选择互抵往来对象");
    let parsedKey: ReturnType<typeof parseOutboundLoanCounterpartyKey>;
    try {
      parsedKey = parseOutboundLoanCounterpartyKey(counterpartyKey);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "互抵往来对象归集键格式不正确"
      );
    }

    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "双向互抵金额");
    const offsetOn = normalizeOffsetOn(input.offsetOn);
    const basisText = requiredTrimmedText(input.basisText, "请填写双方往来互抵依据");
    const note = optionalTrimmedText(input.note);
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少双向互抵幂等凭据");
    const confirmationPassword = input.confirmationPassword;

    const payloadFingerprint = sha256Hex({
      counterpartyKey,
      amountYuan,
      offsetOn,
      basisText,
      note,
      evidenceFileId
    });

    let noticeQueued = false;
    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          noticeQueued = false;
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => LOAN_BILATERAL_OFFSET_WRITE_ROLES.includes(role))) {
            throw new ForbiddenException("仅财务主管或出纳可发起同人双向显式互抵");
          }

          const replay = await tx.loanBilateralOffsetRecord.findUnique({
            where: { idempotencyKey },
            include: DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.createdByUserId !== actorId ||
              replay.payloadFingerprint !== payloadFingerprint
            ) {
              throw new ConflictException("同一双向互抵幂等凭据不能用于不同的单据内容");
            }
            const [outboundSnapshot, inboundSnapshot] = await Promise.all([
              loadSingleOutboundLoanRollingSnapshot(tx, replay.counterpartyKey),
              loadSingleInboundRollingSnapshotWithBilateralOffsets(tx, replay.counterpartyKey)
            ]);
            return {
              ...this.formatRecordView(replay, actorId, roles),
              outboundRollingSummary: outboundSnapshot.ledger.summary,
              inboundRollingSummary: inboundSnapshot.ledger.summary,
              inboundBilateralSummary: inboundSnapshot.bilateralSummary
            };
          }
          if (onlyReplay) {
            throw new ConflictException("双向互抵提交状态已变化，请刷新核对");
          }

          const isFinanceDirector = roles.includes("finance_director");
          if (isFinanceDirector) {
            if (!confirmationPassword) {
              throw new BadRequestException("财务主管直接生效双向互抵必须输入本人登录密码二次确认");
            }
            await this.auth.confirmPassword(actorId, confirmationPassword, tx);
          }

          // Fixed lock order #1: unified counterparty lock across inbound & outbound pools
          await acquireContributorLock(tx, counterpartyKey);

          const { outboundSnapshot, inboundSnapshot, counterpartyName, counterpartyId } =
            await this.assertBilateralCapacityInLock(tx, {
              counterpartyKey,
              parsedKey,
              amountYuan
            });

          if (evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "双向显式互抵确认单"
            });
          }

          const now = new Date();
          const id = randomUUID();
          const code = await nextDailySequentialCode(
            tx.loanBilateralOffsetRecord,
            `JKHD-${chinaDateOnly().replace(/-/g, "")}-`
          );

          const created = await tx.loanBilateralOffsetRecord.create({
            data: {
              id,
              code,
              status: initialSixStateReviewStatus({ directConfirm: isFinanceDirector }),
              revision: 1,
              counterpartyKey,
              counterpartyKind: parsedKey.borrowerKind,
              counterpartyId,
              counterpartyNameSnapshot: counterpartyName,
              amountYuan,
              offsetOn,
              basisText,
              note,
              evidenceFileId,
              createdByUserId: actorId,
              ...(isFinanceDirector
                ? {
                    confirmedAt: now,
                    confirmedByUserId: actorId
                  }
                : {}),
              idempotencyKey,
              payloadFingerprint
            },
            include: DETAIL_INCLUDE
          });
          if (isFinanceDirector && typeof tx.$executeRaw === "function") {
            await tx.$executeRaw(
              Prisma.sql`SET CONSTRAINTS public."LoanBilateralOffset_cap_check" IMMEDIATE`
            );
          }

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: isFinanceDirector
              ? "loan_bilateral_offset.create_confirmed"
              : "loan_bilateral_offset.submit",
            businessType: LOAN_BILATERAL_OFFSET_BUSINESS_TYPE,
            businessId: created.id,
            metadata: {
              code: created.code,
              status: created.status,
              counterpartyKey: created.counterpartyKey,
              counterpartyName: created.counterpartyNameSnapshot,
              amountYuan,
              offsetOn,
              beforeOutboundNetRemainingYuan:
                outboundSnapshot.ledger.summary.netRemainingPrincipalYuan,
              beforeInboundAvailableForOffsetYuan:
                inboundSnapshot.ledger.summary.totalAvailableForFormalApplyYuan
            }
          });

          if (!isFinanceDirector && this.reviewNotifications) {
            noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
              reviewKind: "loan_bilateral_offset",
              businessId: created.id,
              revision: created.revision,
              actorUserId: actorId
            });
          }

          const [afterOutbound, afterInbound] = await Promise.all([
            loadSingleOutboundLoanRollingSnapshot(tx, counterpartyKey),
            loadSingleInboundRollingSnapshotWithBilateralOffsets(tx, counterpartyKey)
          ]);

          return {
            ...this.formatRecordView(created, actorId, roles),
            outboundRollingSummary: afterOutbound.ledger.summary,
            inboundRollingSummary: afterInbound.ledger.summary,
            inboundBilateralSummary: afterInbound.bilateralSummary
          };
        },
        { label: "loan_bilateral_offset.create", rethrowRawOnExhausted: true }
      );

    try {
      const result = await run(false);
      if (noticeQueued) void this.reviewNotifications?.afterCommit();
      return result;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const result = await run(true);
        if (noticeQueued) void this.reviewNotifications?.afterCommit();
        return result;
      }
      translateBilateralConstraintError(error);
    }
  }

  async confirm(actorId: string, recordId: string, input: ConfirmLoanBilateralOffsetDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的双向互抵单据编号");
    const confirmationPassword = input.confirmationPassword;
    const reviewNote = optionalTrimmedText(input.reviewNote);

    if (!confirmationPassword) {
      throw new BadRequestException("财务主管复核确认双向互抵必须输入本人登录密码二次确认");
    }

    try {
      return await withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.includes("finance_director")) {
            throw new ForbiddenException("仅财务主管可复核确认双向显式互抵单据");
          }

          const header = await tx.loanBilateralOffsetRecord.findUnique({
            where: { id },
            select: { id: true, counterpartyKey: true }
          });
          if (!header) throw new NotFoundException("双向显式互抵单据不存在");

          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."LoanBilateralOffsetRecord" WHERE id = ${id} FOR UPDATE`
          );

          const existing = await tx.loanBilateralOffsetRecord.findUniqueOrThrow({
            where: { id },
            include: DETAIL_INCLUDE
          });
          if (existing.revision !== input.expectedRevision) {
            throw new ConflictException("双向互抵单据版本已变化，请刷新后再复核");
          }
          const nextStatus = sixStateReviewStateAfterAction(
            existing.status,
            "confirm",
            "仅待复核状态的双向互抵单据可以复核确认"
          );

          await this.auth.confirmPassword(actorId, confirmationPassword, tx);

          const parsedKey = parseOutboundLoanCounterpartyKey(existing.counterpartyKey);
          await this.assertBilateralCapacityInLock(tx, {
            counterpartyKey: existing.counterpartyKey,
            parsedKey,
            amountYuan: existing.amountYuan.toFixed(4),
            excludeBilateralOffsetId: existing.id
          });

          const now = new Date();
          const updated = await tx.loanBilateralOffsetRecord.update({
            where: { id: existing.id },
            data: {
              status: nextStatus,
              confirmedAt: now,
              confirmedByUserId: actorId,
              reviewNote
            },
            include: DETAIL_INCLUDE
          });
          if (typeof tx.$executeRaw === "function") {
            await tx.$executeRaw(
              Prisma.sql`SET CONSTRAINTS public."LoanBilateralOffset_cap_check" IMMEDIATE`
            );
          }

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "loan_bilateral_offset.confirm",
            businessType: LOAN_BILATERAL_OFFSET_BUSINESS_TYPE,
            businessId: updated.id,
            metadata: {
              code: updated.code,
              counterpartyKey: updated.counterpartyKey,
              amountYuan: updated.amountYuan.toFixed(4),
              reviewNote
            }
          });

          const [afterOutbound, afterInbound] = await Promise.all([
            loadSingleOutboundLoanRollingSnapshot(tx, updated.counterpartyKey),
            loadSingleInboundRollingSnapshotWithBilateralOffsets(tx, updated.counterpartyKey)
          ]);

          return {
            ...this.formatRecordView(updated, actorId, roles),
            outboundRollingSummary: afterOutbound.ledger.summary,
            inboundRollingSummary: afterInbound.ledger.summary,
            inboundBilateralSummary: afterInbound.bilateralSummary
          };
        },
        { label: "loan_bilateral_offset.confirm", rethrowRawOnExhausted: true }
      );
    } catch (error) {
      translateBilateralConstraintError(error);
    }
  }

  async returnRecord(actorId: string, recordId: string, input: ReturnLoanBilateralOffsetDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的双向互抵单据编号");
    const returnReason = requiredTrimmedText(input.returnReason, "请填写退回原因");

    let noticeQueued = false;
    try {
      const result = await withSerializableRetry(
        this.prisma,
        async (tx) => {
          noticeQueued = false;
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.includes("finance_director")) {
            throw new ForbiddenException("仅财务主管可退回待复核双向显式互抵单据");
          }

          const header = await tx.loanBilateralOffsetRecord.findUnique({
            where: { id },
            select: { id: true, counterpartyKey: true }
          });
          if (!header) throw new NotFoundException("双向显式互抵单据不存在");

          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."LoanBilateralOffsetRecord" WHERE id = ${id} FOR UPDATE`
          );

          const existing = await tx.loanBilateralOffsetRecord.findUniqueOrThrow({
            where: { id },
            include: DETAIL_INCLUDE
          });
          if (existing.revision !== input.expectedRevision) {
            throw new ConflictException("双向互抵单据版本已变化，请刷新后再操作");
          }
          const nextStatus = sixStateReviewStateAfterAction(
            existing.status,
            "return",
            "仅待复核状态的双向互抵单据可以退回修改"
          );

          const updated = await tx.loanBilateralOffsetRecord.update({
            where: { id: existing.id },
            data: {
              status: nextStatus,
              returnedAt: new Date(),
              returnedByUserId: actorId,
              returnReason
            },
            include: DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "loan_bilateral_offset.return",
            businessType: LOAN_BILATERAL_OFFSET_BUSINESS_TYPE,
            businessId: updated.id,
            metadata: {
              code: updated.code,
              counterpartyKey: updated.counterpartyKey,
              returnReason
            }
          });

          if (this.reviewNotifications) {
            noticeQueued = await this.reviewNotifications.queueReturned(tx, {
              reviewKind: "loan_bilateral_offset",
              businessId: updated.id,
              revision: existing.revision,
              recipientUserId: existing.createdByUserId,
              actorUserId: actorId
            });
          }

          return this.formatRecordView(updated, actorId, roles);
        },
        { label: "loan_bilateral_offset.return", rethrowRawOnExhausted: true }
      );
      if (noticeQueued) void this.reviewNotifications?.afterCommit();
      return result;
    } catch (error) {
      translateBilateralConstraintError(error);
    }
  }

  async withdraw(
    actorId: string,
    recordId: string,
    input: WithdrawLoanBilateralOffsetDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的双向互抵单据编号");
    const reason = optionalTrimmedText(input?.reason) ?? "发起人主动撤回";

    try {
      return await withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => LOAN_BILATERAL_OFFSET_WRITE_ROLES.includes(role))) {
            throw new ForbiddenException("仅财务主管或出纳可撤回双向显式互抵单据");
          }

          const header = await tx.loanBilateralOffsetRecord.findUnique({
            where: { id },
            select: { id: true, counterpartyKey: true }
          });
          if (!header) throw new NotFoundException("双向显式互抵单据不存在");

          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."LoanBilateralOffsetRecord" WHERE id = ${id} FOR UPDATE`
          );

          const existing = await tx.loanBilateralOffsetRecord.findUniqueOrThrow({
            where: { id },
            include: DETAIL_INCLUDE
          });
          if (existing.createdByUserId !== actorId) {
            throw new ForbiddenException("仅原提交经办人可撤回待复核的双向互抵单据");
          }
          const nextStatus = sixStateReviewStateAfterAction(existing.status, "withdraw", (state) =>
            state === "confirmed"
              ? "该双向互抵单据已复核生效，不可撤回"
              : "仅待复核状态的双向互抵单据可以撤回"
          );
          if (existing.revision !== input.expectedRevision) {
            throw new ConflictException("双向互抵单据版本已变化，请刷新后再撤回");
          }

          const updated = await tx.loanBilateralOffsetRecord.update({
            where: { id: existing.id },
            data: {
              status: nextStatus
            },
            include: DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "loan_bilateral_offset.withdraw",
            businessType: LOAN_BILATERAL_OFFSET_BUSINESS_TYPE,
            businessId: updated.id,
            metadata: {
              code: updated.code,
              revision: updated.revision,
              counterpartyKey: updated.counterpartyKey,
              previousStatus: existing.status,
              nextStatus,
              reason
            }
          });

          return this.formatRecordView(updated, actorId, roles);
        },
        { label: "loan_bilateral_offset.withdraw", rethrowRawOnExhausted: true }
      );
    } catch (error) {
      translateBilateralConstraintError(error);
    }
  }

  async saveDraft(
    actorId: string,
    recordId: string,
    input: SaveLoanBilateralOffsetDraftDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的双向互抵单据编号");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "双向互抵金额");
    const offsetOn = normalizeOffsetOn(input.offsetOn);
    const basisText = requiredTrimmedText(input.basisText, "请填写双方往来互抵依据");
    const note = optionalTrimmedText(input.note);
    const requestedCounterpartyKey = optionalTrimmedText(input.counterpartyKey);

    try {
      return await withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => LOAN_BILATERAL_OFFSET_WRITE_ROLES.includes(role))) {
            throw new ForbiddenException("仅财务主管或出纳可编辑双向互抵草稿");
          }

          const header = await tx.loanBilateralOffsetRecord.findUnique({
            where: { id },
            select: { id: true, counterpartyKey: true }
          });
          if (!header) throw new NotFoundException("双向显式互抵单据不存在");

          const nextCounterpartyKey = requestedCounterpartyKey ?? header.counterpartyKey;
          if (nextCounterpartyKey.startsWith("company:")) {
            throw new BadRequestException("我方公司间往来不可办理对外双向显式互抵");
          }
          let parsedKey: ReturnType<typeof parseOutboundLoanCounterpartyKey>;
          try {
            parsedKey = parseOutboundLoanCounterpartyKey(nextCounterpartyKey);
          } catch (error) {
            throw new BadRequestException(
              error instanceof Error ? error.message : "互抵往来对象归集键格式不正确"
            );
          }

          // Lock both old and new counterparty keys in strict sorted order to prevent deadlocks
          await acquireContributorLocksInOrder(tx, [
            header.counterpartyKey,
            nextCounterpartyKey
          ]);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."LoanBilateralOffsetRecord" WHERE id = ${id} FOR UPDATE`
          );

          const existing = await tx.loanBilateralOffsetRecord.findUniqueOrThrow({
            where: { id },
            include: DETAIL_INCLUDE
          });
          if (existing.createdByUserId !== actorId) {
            throw new ForbiddenException("仅原提交经办人可编辑双向互抵草稿");
          }
          const nextStatus = sixStateReviewStateAfterAction(
            existing.status,
            "edit_draft",
            "仅草稿状态的双向互抵单据支持直接保存草稿"
          );
          if (existing.revision !== input.expectedRevision) {
            throw new ConflictException("双向互抵单据版本已变化，请刷新后再保存");
          }

          const { counterpartyName, counterpartyId } =
            await this.assertBilateralCapacityInLock(tx, {
              counterpartyKey: nextCounterpartyKey,
              parsedKey,
              amountYuan,
              excludeBilateralOffsetId: existing.id
            });

          const evidenceFileId =
            input.keepExistingEvidenceFile === true
              ? existing.evidenceFileId
              : optionalTrimmedText(input.evidenceFileId);
          if (evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "双向显式互抵确认单",
              keepExistingFileId: existing.evidenceFileId,
              excludeSelf: { table: "LoanBilateralOffsetRecord", id: existing.id }
            });
          }

          const nextRevision = existing.revision + 1;
          const payloadFingerprint = sha256Hex({
            draftOf: existing.id,
            revision: nextRevision,
            counterpartyKey: nextCounterpartyKey,
            amountYuan,
            offsetOn,
            basisText,
            note,
            evidenceFileId
          });

          const updated = await tx.loanBilateralOffsetRecord.update({
            where: { id: existing.id },
            data: {
              status: nextStatus,
              revision: nextRevision,
              counterpartyKey: nextCounterpartyKey,
              counterpartyKind: parsedKey.borrowerKind,
              counterpartyId,
              counterpartyNameSnapshot: counterpartyName,
              amountYuan,
              offsetOn,
              basisText,
              note,
              evidenceFileId,
              payloadFingerprint
            },
            include: DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "loan_bilateral_offset.draft.save",
            businessType: LOAN_BILATERAL_OFFSET_BUSINESS_TYPE,
            businessId: updated.id,
            metadata: {
              code: updated.code,
              revision: updated.revision,
              previousCounterpartyKey: existing.counterpartyKey,
              counterpartyKey: updated.counterpartyKey,
              amountYuan,
              offsetOn
            }
          });

          return this.formatRecordView(updated, actorId, roles);
        },
        { label: "loan_bilateral_offset.save_draft", rethrowRawOnExhausted: true }
      );
    } catch (error) {
      translateBilateralConstraintError(error);
    }
  }

  async resubmit(actorId: string, recordId: string, input: ResubmitLoanBilateralOffsetDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的双向互抵单据编号");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "双向互抵金额");
    const offsetOn = normalizeOffsetOn(input.offsetOn);
    const basisText = requiredTrimmedText(input.basisText, "请填写双方往来互抵依据");
    const note = optionalTrimmedText(input.note);
    const requestedCounterpartyKey = optionalTrimmedText(input.counterpartyKey);

    let noticeQueued = false;
    try {
      const result = await withSerializableRetry(
        this.prisma,
        async (tx) => {
          noticeQueued = false;
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => LOAN_BILATERAL_OFFSET_WRITE_ROLES.includes(role))) {
            throw new ForbiddenException("仅财务主管或出纳可修改重提双向互抵单据");
          }

          const header = await tx.loanBilateralOffsetRecord.findUnique({
            where: { id },
            select: { id: true, counterpartyKey: true }
          });
          if (!header) throw new NotFoundException("双向显式互抵单据不存在");

          const nextCounterpartyKey = requestedCounterpartyKey ?? header.counterpartyKey;
          if (nextCounterpartyKey.startsWith("company:")) {
            throw new BadRequestException("我方公司间往来不可办理对外双向显式互抵");
          }
          let parsedKey: ReturnType<typeof parseOutboundLoanCounterpartyKey>;
          try {
            parsedKey = parseOutboundLoanCounterpartyKey(nextCounterpartyKey);
          } catch (error) {
            throw new BadRequestException(
              error instanceof Error ? error.message : "互抵往来对象归集键格式不正确"
            );
          }

          // Lock both old and new counterparty keys in strict sorted order to prevent deadlocks
          await acquireContributorLocksInOrder(tx, [
            header.counterpartyKey,
            nextCounterpartyKey
          ]);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."LoanBilateralOffsetRecord" WHERE id = ${id} FOR UPDATE`
          );

          const existing = await tx.loanBilateralOffsetRecord.findUniqueOrThrow({
            where: { id },
            include: DETAIL_INCLUDE
          });
          if (existing.revision !== input.expectedRevision) {
            throw new ConflictException("双向互抵单据版本已变化，请刷新后再提交");
          }
          const nextStatus = sixStateReviewStateAfterAction(
            existing.status,
            "resubmit",
            "仅草稿或已退回状态的双向互抵单据可以修改重提"
          );
          if (existing.createdByUserId !== actorId) {
            throw new ForbiddenException("仅原提交经办人可修改重提该双向互抵单据");
          }

          const { counterpartyName, counterpartyId } =
            await this.assertBilateralCapacityInLock(tx, {
              counterpartyKey: nextCounterpartyKey,
              parsedKey,
              amountYuan,
              excludeBilateralOffsetId: existing.id
            });

          const evidenceFileId =
            input.keepExistingEvidenceFile === true
              ? existing.evidenceFileId
              : optionalTrimmedText(input.evidenceFileId);
          if (evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "双向显式互抵确认单",
              keepExistingFileId: existing.evidenceFileId,
              excludeSelf: { table: "LoanBilateralOffsetRecord", id: existing.id }
            });
          }

          const payloadFingerprint = sha256Hex({
            counterpartyKey: nextCounterpartyKey,
            amountYuan,
            offsetOn,
            basisText,
            note,
            evidenceFileId
          });

          const updated = await tx.loanBilateralOffsetRecord.update({
            where: { id: existing.id },
            data: {
              status: nextStatus,
              revision: existing.revision + 1,
              counterpartyKey: nextCounterpartyKey,
              counterpartyKind: parsedKey.borrowerKind,
              counterpartyId,
              counterpartyNameSnapshot: counterpartyName,
              amountYuan,
              offsetOn,
              basisText,
              note,
              evidenceFileId,
              ...CLEARED_SIX_STATE_RETURN_FIELDS,
              payloadFingerprint
            },
            include: DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "loan_bilateral_offset.resubmit",
            businessType: LOAN_BILATERAL_OFFSET_BUSINESS_TYPE,
            businessId: updated.id,
            metadata: {
              code: updated.code,
              previousStatus: existing.status,
              revision: updated.revision,
              previousCounterpartyKey: existing.counterpartyKey,
              counterpartyKey: updated.counterpartyKey,
              amountYuan,
              offsetOn
            }
          });

          if (this.reviewNotifications) {
            noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
              reviewKind: "loan_bilateral_offset",
              businessId: updated.id,
              revision: updated.revision,
              actorUserId: actorId
            });
          }

          return this.formatRecordView(updated, actorId, roles);
        },
        { label: "loan_bilateral_offset.resubmit", rethrowRawOnExhausted: true }
      );
      if (noticeQueued) void this.reviewNotifications?.afterCommit();
      return result;
    } catch (error) {
      translateBilateralConstraintError(error);
    }
  }

  async cancel(actorId: string, recordId: string, input: CancelLoanBilateralOffsetDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的双向互抵单据编号");

    try {
      return await withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => LOAN_BILATERAL_OFFSET_WRITE_ROLES.includes(role))) {
            throw new ForbiddenException("仅财务主管或出纳可作废放弃双向互抵单据");
          }

          const header = await tx.loanBilateralOffsetRecord.findUnique({
            where: { id },
            select: { id: true, counterpartyKey: true }
          });
          if (!header) throw new NotFoundException("双向显式互抵单据不存在");

          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."LoanBilateralOffsetRecord" WHERE id = ${id} FOR UPDATE`
          );

          const existing = await tx.loanBilateralOffsetRecord.findUniqueOrThrow({
            where: { id },
            include: DETAIL_INCLUDE
          });
          if (existing.revision !== input.expectedRevision) {
            throw new ConflictException("双向互抵单据版本已变化，请刷新后再操作");
          }
          const nextStatus = sixStateReviewStateAfterAction(
            existing.status,
            "cancel",
            "仅草稿或已退回状态的双向互抵单据可以作废放弃"
          );
          if (existing.status === "draft") {
            if (existing.createdByUserId !== actorId) {
              throw new ForbiddenException("仅原经办人可放弃双向互抵草稿");
            }
          } else if (existing.createdByUserId !== actorId && !roles.includes("finance_director")) {
            throw new ForbiddenException("仅原经办人或财务主管可作废放弃已退回的双向互抵单据");
          }

          const cancelReason =
            existing.status === "draft"
              ? (optionalTrimmedText(input.cancelReason) ?? "制单人主动放弃草稿")
              : requiredTrimmedText(input.cancelReason, "请填写作废放弃原因");

          const updated = await tx.loanBilateralOffsetRecord.update({
            where: { id: existing.id },
            data: {
              status: nextStatus,
              cancelledAt: new Date(),
              cancelledByUserId: actorId,
              cancelReason
            },
            include: DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "loan_bilateral_offset.cancel",
            businessType: LOAN_BILATERAL_OFFSET_BUSINESS_TYPE,
            businessId: updated.id,
            metadata: {
              code: updated.code,
              previousStatus: existing.status,
              counterpartyKey: updated.counterpartyKey,
              cancelReason
            }
          });

          return this.formatRecordView(updated, actorId, roles);
        },
        { label: "loan_bilateral_offset.cancel", rethrowRawOnExhausted: true }
      );
    } catch (error) {
      translateBilateralConstraintError(error);
    }
  }

  async reverse(actorId: string, recordId: string, input: ReverseLoanBilateralOffsetDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的双向互抵单据编号");
    const reason = requiredTrimmedText(input.reason, "请填写冲销原因");
    const confirmationPassword = input.confirmationPassword;
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少冲销幂等凭据");

    if (!confirmationPassword) {
      throw new BadRequestException("冲销双向互抵记录必须输入本人登录密码二次确认");
    }

    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.includes("finance_director")) {
            throw new ForbiddenException("仅财务主管可冲销已生效的同人双向显式互抵记录");
          }

          const replay = await tx.loanBilateralOffsetRecord.findUnique({
            where: { reversalIdempotencyKey: idempotencyKey },
            include: DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.id !== id ||
              replay.reversedByUserId !== actorId ||
              replay.reversalReason !== reason
            ) {
              throw new ConflictException("同一冲销凭据不能用于不同的双向互抵冲销操作");
            }
            const [afterOutbound, afterInbound] = await Promise.all([
              loadSingleOutboundLoanRollingSnapshot(tx, replay.counterpartyKey),
              loadSingleInboundRollingSnapshotWithBilateralOffsets(tx, replay.counterpartyKey)
            ]);
            return {
              ...this.formatRecordView(replay, actorId, roles),
              outboundRollingSummary: afterOutbound.ledger.summary,
              inboundRollingSummary: afterInbound.ledger.summary,
              inboundBilateralSummary: afterInbound.bilateralSummary
            };
          }
          if (onlyReplay) {
            throw new ConflictException("双向互抵冲销状态已变化，请刷新核对");
          }

          const header = await tx.loanBilateralOffsetRecord.findUnique({
            where: { id },
            select: { id: true, counterpartyKey: true }
          });
          if (!header) throw new NotFoundException("双向显式互抵单据不存在");

          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."LoanBilateralOffsetRecord" WHERE id = ${id} FOR UPDATE`
          );

          const existing = await tx.loanBilateralOffsetRecord.findUniqueOrThrow({
            where: { id },
            include: DETAIL_INCLUDE
          });
          if (existing.reversedAt !== null) {
            throw new ConflictException("该笔双向互抵记录已冲销，请勿重复操作");
          }
          const nextStatus = sixStateReviewStateAfterAction(existing.status, "reverse", (state) =>
            state === "reversed"
              ? "该笔双向互抵记录已冲销，请勿重复操作"
              : "仅已生效状态的双向互抵记录可以冲销"
          );
          if (existing.revision !== input.expectedRevision) {
            throw new ConflictException("双向互抵单据版本已变化，请刷新后再冲销");
          }

          await this.auth.confirmPassword(actorId, confirmationPassword, tx);

          // Verify post-reversal invariants on BOTH sides:
          // 1) Inbound side: existing pending/approved formal return applications do not exceed effective principal;
          // 2) Outbound side: existing approved/pending write-offs do not exceed remaining outbound recoverable principal.
          const [afterOutbound, afterInbound] = await Promise.all([
            loadSingleOutboundLoanRollingSnapshot(tx, existing.counterpartyKey, {
              excludeBilateralOffsetId: existing.id
            }),
            loadSingleInboundRollingSnapshotWithBilateralOffsets(tx, existing.counterpartyKey, {
              excludeBilateralOffsetId: existing.id
            })
          ]);

          const inboundTotalPrincipal = new RegisteredBalanceDecimal(
            afterInbound.ledger.summary.totalPrincipalYuan
          );
          const inboundFormalOccupied = new RegisteredBalanceDecimal(
            afterInbound.ledger.summary.totalFormalOccupiedYuan
          );
          if (inboundFormalOccupied.gt(inboundTotalPrincipal)) {
            throw new ConflictException(
              "冲销后将导致借入侧既有在途或已批正式归还申请超过剩余本金，不可冲销"
            );
          }

          const outboundTotalPrincipal = new RegisteredBalanceDecimal(
            afterOutbound.ledger.summary.totalPrincipalYuan
          );
          const outboundOccupiedWriteOff = new RegisteredBalanceDecimal(
            afterOutbound.ledger.summary.totalConfirmedWriteOffYuan
          ).plus(afterOutbound.ledger.summary.totalPendingWriteOffYuan);
          const outboundOtherReductions = new RegisteredBalanceDecimal(
            afterOutbound.ledger.summary.totalReductionPoolYuan
          );
          if (outboundOccupiedWriteOff.gt(outboundTotalPrincipal.minus(outboundOtherReductions))) {
            throw new ConflictException(
              "冲销后将导致借出侧既有坏账核销超过剩余可收回本金，不可冲销"
            );
          }

          const updated = await tx.loanBilateralOffsetRecord.update({
            where: { id: existing.id },
            data: {
              status: nextStatus,
              reversedAt: new Date(),
              reversedByUserId: actorId,
              reversalReason: reason,
              reversalIdempotencyKey: idempotencyKey
            },
            include: DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "loan_bilateral_offset.reverse",
            businessType: LOAN_BILATERAL_OFFSET_BUSINESS_TYPE,
            businessId: updated.id,
            metadata: {
              code: updated.code,
              counterpartyKey: updated.counterpartyKey,
              amountYuan: updated.amountYuan.toFixed(4),
              reason
            }
          });

          return {
            ...this.formatRecordView(updated, actorId, roles),
            outboundRollingSummary: afterOutbound.ledger.summary,
            inboundRollingSummary: afterInbound.ledger.summary,
            inboundBilateralSummary: afterInbound.bilateralSummary
          };
        },
        { label: "loan_bilateral_offset.reverse", rethrowRawOnExhausted: true }
      );

    try {
      return await run(false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return run(true);
      }
      translateBilateralConstraintError(error);
    }
  }

  private async assertBilateralCapacityInLock(
    tx: Tx,
    params: {
      counterpartyKey: string;
      parsedKey: ReturnType<typeof parseOutboundLoanCounterpartyKey>;
      amountYuan: string;
      excludeBilateralOffsetId?: string | null;
    }
  ) {
    const [outboundSnapshot, inboundSnapshot, pendingBilateralRows] = await Promise.all([
      loadSingleOutboundLoanRollingSnapshot(tx, params.counterpartyKey, {
        excludeBilateralOffsetId: params.excludeBilateralOffsetId ?? null
      }),
      loadSingleInboundRollingSnapshotWithBilateralOffsets(tx, params.counterpartyKey, {
        excludeBilateralOffsetId: params.excludeBilateralOffsetId ?? null
      }),
      typeof tx.loanBilateralOffsetRecord?.findMany === "function"
        ? tx.loanBilateralOffsetRecord.findMany({
            where: {
              counterpartyKey: params.counterpartyKey,
              status: "pending_review",
              reversedAt: null,
              ...(params.excludeBilateralOffsetId
                ? { id: { not: params.excludeBilateralOffsetId } }
                : {})
            },
            select: { id: true, status: true, reversedAt: true, amountYuan: true }
          })
        : Promise.resolve([])
    ]);

    let pendingBilateralYuan = new RegisteredBalanceDecimal(0);
    for (const row of pendingBilateralRows) {
      if (
        row.status === "pending_review" &&
        !row.reversedAt &&
        row.id !== params.excludeBilateralOffsetId
      ) {
        pendingBilateralYuan = pendingBilateralYuan.plus(row.amountYuan.toFixed(4));
      }
    }

    const rawOutboundNet = new RegisteredBalanceDecimal(
      outboundSnapshot.ledger.summary.netRemainingPrincipalYuan
    );
    const rawInboundAvailable = new RegisteredBalanceDecimal(
      inboundSnapshot.ledger.summary.totalAvailableForFormalApplyYuan
    );
    const outboundNet = rawOutboundNet.gt(pendingBilateralYuan)
      ? rawOutboundNet.minus(pendingBilateralYuan)
      : new RegisteredBalanceDecimal(0);
    const inboundAvailable = rawInboundAvailable.gt(pendingBilateralYuan)
      ? rawInboundAvailable.minus(pendingBilateralYuan)
      : new RegisteredBalanceDecimal(0);
    const requested = new RegisteredBalanceDecimal(params.amountYuan);

    if (outboundNet.lte(0)) {
      throw new ConflictException("该往来对象当前对外出借净待还本金为 0，不可办理双向互抵");
    }
    if (inboundAvailable.lte(0)) {
      throw new ConflictException(
        "该往来对象当前借入侧扣减在途/已批正式归还申请与补录后可抵扣剩余本金为 0，不可办理双向互抵"
      );
    }
    if (requested.gt(outboundNet)) {
      throw new ConflictException(
        `互抵金额（${params.amountYuan} 元）超过该往来对象对外出借净待还本金上限（${outboundNet.toFixed(4)} 元）`
      );
    }
    if (requested.gt(inboundAvailable)) {
      throw new ConflictException(
        `互抵金额（${params.amountYuan} 元）超过该往来对象借入侧可抵扣剩余本金上限（${inboundAvailable.toFixed(4)} 元，已扣除在途/已批正式归还申请占额）`
      );
    }

    let counterpartyName = outboundSnapshot.meta?.borrowerName ?? null;
    const counterpartyId: string | null =
      params.parsedKey.borrowerKind === "construction_enterprise"
        ? params.parsedKey.value
        : (outboundSnapshot.meta?.borrowerBusinessPartyId ?? null);

    if (!counterpartyName) {
      const inboundOrigin = inboundSnapshot.ledger.origins[0];
      counterpartyName = inboundOrigin?.contributorName ?? null;
    }
    if (!counterpartyName && params.parsedKey.borrowerKind === "construction_enterprise") {
      const party = await tx.businessParty.findUnique({
        where: { id: params.parsedKey.value },
        select: { name: true }
      });
      counterpartyName = party?.name ?? null;
    }
    if (!counterpartyName) {
      counterpartyName = params.parsedKey.value;
    }

    return {
      outboundSnapshot,
      inboundSnapshot,
      counterpartyName: counterpartyName.trim(),
      counterpartyId
    };
  }

  private async activeRoles(tx: Tx, actorId: string): Promise<RoleKey[]> {
    const user = await tx.user.findUnique({
      where: { id: actorId },
      select: { id: true, isActive: true }
    });
    if (!user?.isActive) {
      throw new ForbiddenException("当前账号不存在或已停用");
    }
    return currentFundCompanyRoles(tx, actorId);
  }

  private formatRecordView(
    row: BilateralOffsetWithDetail,
    actorId: string,
    roles: readonly RoleKey[]
  ) {
    const status = row.status;
    const isFinanceDirector = roles.includes("finance_director");
    const isCreator = row.createdByUserId === actorId;

    return {
      id: row.id,
      code: row.code,
      status,
      statusLabel: isSixStateReviewStatus(status)
        ? OUTBOUND_LOAN_DUAL_TRACK_STATUS_LABELS[status]
        : status,
      revision: row.revision,
      counterpartyKey: row.counterpartyKey,
      counterpartyKind: row.counterpartyKind,
      counterpartyId: row.counterpartyId,
      counterpartyName: row.counterpartyNameSnapshot,
      amountYuan: row.amountYuan.toFixed(4),
      offsetOn: row.offsetOn,
      basisText: row.basisText,
      note: row.note,
      evidenceFileId: row.evidenceFileId,
      evidenceFile: row.evidenceFile,
      createdByUserId: row.createdByUserId,
      createdBy: row.createdBy,
      confirmedAt: row.confirmedAt,
      confirmedBy: row.confirmedBy,
      reviewNote: row.reviewNote,
      returnedAt: row.returnedAt,
      returnedBy: row.returnedBy,
      returnReason: row.returnReason,
      cancelledAt: row.cancelledAt,
      cancelledBy: row.cancelledBy,
      cancelReason: row.cancelReason,
      reversedAt: row.reversedAt,
      reversedBy: row.reversedBy,
      reversalReason: row.reversalReason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      canConfirm: canSixStateReviewTransition(status, "confirm") && isFinanceDirector,
      canReturn: canSixStateReviewTransition(status, "return") && isFinanceDirector,
      canWithdraw: canSixStateReviewTransition(status, "withdraw") && isCreator,
      canEditDraft: canSixStateReviewTransition(status, "edit_draft") && isCreator,
      canResubmit: canSixStateReviewTransition(status, "resubmit") && isCreator,
      canCancel:
        canSixStateReviewTransition(status, "cancel") &&
        ((status === "draft" && isCreator) ||
          (status === "returned" && (isCreator || isFinanceDirector))),
      canReverse:
        canSixStateReviewTransition(status, "reverse") &&
        row.reversedAt === null &&
        isFinanceDirector
    };
  }
}
