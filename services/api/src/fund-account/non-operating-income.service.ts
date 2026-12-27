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
  businessAmountFromLegacyCents,
  chinaDateOnly,
  requiredPastChinaDate,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import {
  isSerializationConflictError,
  runReadOnlyTransaction
} from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import { FundReceiptReviewNotificationService } from "./fund-receipt-review-notification.service";
import {
  uploadMultipartPrivateFile,
  type DiskOrMemoryUploadedFile
} from "../file/uploaded-file";
import { parseMoneyCentsInput } from "../money/decimal-money";
import {
  availableRegisteredBalance,
  RegisteredBalanceDecimal
} from "../payment/registered-payment-funding";
import { bumpProjectLedgerWatermarks } from "../operating-projection/projection-snapshot-cache";
import { invalidateProjectCloseForNonOperatingIncome } from "../project-close-profit/project-close-impact-invalidation";
import {
  FUND_RECEIPT_OPENING_TREATMENT_LABELS,
  FUND_RECEIPT_READ_ROLES,
  FUND_RECEIPT_STATUS_LABELS,
  FUND_RECEIPT_WRITE_ROLES,
  allowedOpeningTreatmentsForActor,
  assertFundVoucherFileBindable,
  assertReceiptReversalAuthority,
  canActorReverseReceipt,
  isActivePublicCashCustodian,
  resolveReceiptCreateGovernance,
  validateReceiptOpeningDatePolicy,
  type FundReceiptOpeningTreatment,
  type FundReceiptStatus
} from "./fund-receipt-opening-policy";
import {
  POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
  evaluatePostOpeningReceiptReversal,
  hasSubsequentConfirmedCorrection,
  type AvailableBalanceSnapshot,
  type ConfirmedRegistrationSnapshot,
  type LineageBatchEdge
} from "./fund-source-batch-occupancy";
import {
  NON_OPERATING_INCOME_CATEGORIES,
  NON_OPERATING_INCOME_CATEGORY_LABELS,
  nonOperatingIncomeCategoryLabel,
  type CancelNonOperatingIncomeDto,
  type ConfirmNonOperatingIncomeDto,
  type ListNonOperatingIncomesQueryDto,
  type NonOperatingIncomeCategory,
  type NonOperatingIncomeStatus,
  type RegisterNonOperatingIncomeDto,
  type ResubmitNonOperatingIncomeDto,
  type ReturnNonOperatingIncomeDto,
  type ReverseNonOperatingIncomeDto,
  type UpdateNonOperatingIncomeDraftDto,
  type WithdrawNonOperatingIncomeDto
} from "./non-operating-income.dto";
import { assertPublicCashCustodian } from "./public-cash-custodian";
import { nextDailySequentialCode } from "./fund-account-code";

type Tx = Prisma.TransactionClient;

const NON_OPERATING_INCOME_DETAIL_INCLUDE = {
  account: {
    select: {
      id: true,
      scopeKey: true,
      kind: true,
      companyEntityId: true,
      company: { select: { id: true, name: true, isActive: true } },
      publicCashCustody: { select: { currentCustodianId: true } }
    }
  },
  project: { select: { id: true, code: true, name: true } },
  evidenceFile: {
    select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
  },
  registration: { select: { id: true, version: true, balanceYuan: true } },
  createdBy: { select: { id: true, name: true } },
  confirmedBy: { select: { id: true, name: true } },
  returnedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  reversedBy: { select: { id: true, name: true } }
} as const;

type NonOperatingIncomeRowWithRelations =
  Prisma.NonOperatingIncomeRegistrationGetPayload<{
    include: typeof NON_OPERATING_INCOME_DETAIL_INCLUDE;
  }>;

type AccountReversalContext = {
  accountId: string;
  kind: "public_cash" | "company";
  isCustodian: boolean;
  currentConfirmed: ConfirmedRegistrationSnapshot | null;
  available: AvailableBalanceSnapshot | null;
  pendingReview: boolean;
  maxConfirmedCorrectionVersion: number | null;
  lineageBatches: LineageBatchEdge[];
};

function rejectedNonOperatingIncomeWithoutWrite(message: string) {
  return new ConflictException({
    statusCode: 409,
    code: "NON_OPERATING_INCOME_REJECTED_NO_WRITE",
    message
  });
}

function parseYuanToCents(raw: string, fieldLabel: string): bigint {
  const text = raw?.trim();
  if (!text) throw new BadRequestException(`请填写${fieldLabel}`);
  if (!/^\d+(?:\.\d{1,2})?$/u.test(text)) {
    throw new BadRequestException(`${fieldLabel}请填写正数金额，最多保留两位小数`);
  }
  const [integerPart, fracPart = ""] = text.split(".");
  const cents = BigInt(integerPart) * 100n + BigInt(fracPart.padEnd(2, "0"));
  if (cents <= 0n) {
    throw new BadRequestException(`${fieldLabel}必须大于 0`);
  }
  return parseMoneyCentsInput(
    cents.toString(),
    fieldLabel,
    `${fieldLabel}格式不正确`
  );
}

function centsToYuanDecimal(cents: bigint): Prisma.Decimal {
  return new RegisteredBalanceDecimal(cents.toString()).div(100);
}

function centsToYuanText(cents: bigint): string {
  return businessAmountFromLegacyCents(cents) ?? "0.0000";
}

function buildSourceBatchLabel(
  incomeCategory: NonOperatingIncomeCategory,
  payerName: string
): string {
  const prefix = `营业外收入·${NON_OPERATING_INCOME_CATEGORY_LABELS[incomeCategory]}`;
  const trimmed = payerName.trim();
  if (!trimmed) return prefix;
  const combined = `${prefix}·${trimmed}`;
  return combined.length <= 120 ? combined : combined.slice(0, 120);
}

@Injectable()
export class NonOperatingIncomeService {
  private readonly roles: CompanyRoleResolverService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly reviewNotifications?: FundReceiptReviewNotificationService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  async options(actorId: string) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前公司级岗位无权登记营业外收入");
      }

      const [projects, persistedAccounts] = await Promise.all([
        tx.project.findMany({
          where: { isActive: true },
          select: { id: true, code: true, name: true },
          orderBy: { name: "asc" }
        }),
        tx.registeredFundAccount.findMany({
          include: {
            company: { select: { id: true, name: true, isActive: true } },
            publicCashCustody: { select: { currentCustodianId: true } },
            registrations: { orderBy: { version: "desc" }, take: 10 }
          }
        })
      ]);

      const accounts = persistedAccounts.flatMap((account) => {
        if (account.kind === "company" && !account.company?.isActive) return [];
        const latestConfirmed =
          account.registrations.find((row) => row.status === "confirmed") ??
          null;
        if (!latestConfirmed) return [];
        const pendingReview = account.registrations.some(
          (row) => row.status === "pending_review"
        );
        const isCustodian =
          account.kind === "public_cash" &&
          isActivePublicCashCustodian(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId
          );
        const treatment = allowedOpeningTreatmentsForActor({
          accountKind: account.kind as "public_cash" | "company",
          roles,
          isCustodian,
          currentBalanceKnown: latestConfirmed.balanceYuan !== null,
          hasPendingCorrection: pendingReview
        });
        if (!treatment.allowedOpeningTreatments.length) return [];
        return [
          {
            accountId: account.id,
            scopeKey: account.scopeKey,
            kind: account.kind as "public_cash" | "company",
            name:
              account.kind === "public_cash"
                ? "公共现金"
                : (account.company?.name ?? account.scopeKey),
            companyEntityId: account.companyEntityId,
            currentRegistrationId: latestConfirmed.id,
            asOfDate: latestConfirmed.asOfDate,
            balanceYuan: latestConfirmed.balanceYuan?.toFixed(4) ?? null,
            pendingReview,
            isCustodian,
            ...treatment
          }
        ];
      });

      accounts.sort((left, right) =>
        left.kind === "public_cash"
          ? -1
          : right.kind === "public_cash"
            ? 1
            : left.name.localeCompare(right.name, "zh")
      );

      return {
        accounts,
        projects,
        incomeCategories: NON_OPERATING_INCOME_CATEGORIES.map((value) => ({
          value,
          label: NON_OPERATING_INCOME_CATEGORY_LABELS[value]
        }))
      };
    });
  }

  async list(actorId: string, query: ListNonOperatingIncomesQueryDto) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => FUND_RECEIPT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看营业外收入记录");
      }

      let accountIdFilter: string | undefined;
      if (query.scopeKey?.trim()) {
        const account = await tx.registeredFundAccount.findUnique({
          where: { scopeKey: query.scopeKey.trim() },
          select: { id: true }
        });
        if (!account) return { items: [] };
        accountIdFilter = account.id;
      }

      const includeReversed = query.includeReversed !== "false";
      const statusWhere = query.status
        ? !includeReversed && query.status === "reversed"
          ? { in: [] as string[] }
          : query.status
        : includeReversed
          ? undefined
          : { not: "reversed" };

      const projectFilter = query.projectId?.trim();
      const projectWhere =
        projectFilter === "company_daily"
          ? { projectId: null }
          : projectFilter
            ? { projectId: projectFilter }
            : {};

      const rawRows = await tx.nonOperatingIncomeRegistration.findMany({
        where: withDraftOwnerOnlyWhere(
          {
            ...(accountIdFilter ? { accountId: accountIdFilter } : {}),
            ...projectWhere,
            ...(statusWhere !== undefined ? { status: statusWhere } : {}),
            ...(query.openingTreatment
              ? { openingTreatment: query.openingTreatment }
              : {}),
            ...(query.incomeCategory
              ? { incomeCategory: query.incomeCategory }
              : {})
          },
          actorId,
          { ownerFields: ["createdByUserId"] }
        ) as Prisma.NonOperatingIncomeRegistrationWhereInput,
        include: NON_OPERATING_INCOME_DETAIL_INCLUDE,
        orderBy: [{ receivedOn: "desc" }, { createdAt: "desc" }],
        take: 200
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      });

      const accountIds = [...new Set(rows.map((row) => row.accountId))];
      const contextsByAccountId = await this.loadAccountReversalContexts(
        tx,
        accountIds,
        actorId,
        roles
      );

      return {
        items: rows.map((row) =>
          this.formatRowView(
            row,
            actorId,
            roles,
            contextsByAccountId.get(row.accountId)
          )
        )
      };
    });
  }

  async detail(actorId: string, recordId: string) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的营业外收入记录编号");
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => FUND_RECEIPT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看营业外收入记录");
      }

      const row = await tx.nonOperatingIncomeRegistration.findUnique({
        where: { id },
        include: NON_OPERATING_INCOME_DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("营业外收入记录不存在");
      if (
        !canReadDraftRecord({
          status: row.status,
          actorUserId: actorId,
          ownerUserIds: [row.createdByUserId]
        })
      ) {
        throw new ForbiddenException("当前账号无权查看他人营业外收入草稿");
      }

      const contextsByAccountId = await this.loadAccountReversalContexts(
        tx,
        [row.accountId],
        actorId,
        roles
      );
      return this.formatRowView(
        row,
        actorId,
        roles,
        contextsByAccountId.get(row.accountId)
      );
    });
  }

  async uploadEvidenceFile(
    actorId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的营业外收入凭证文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException(
          "只有综合部主管、出纳或财务主管可以上传营业外收入凭证"
        );
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async register(actorId: string, input: RegisterNonOperatingIncomeDto) {
    const normalized = this.normalizeCreate(input);
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          scopeKey: normalized.scopeKey,
          expectedRegistrationId: normalized.expectedRegistrationId,
          openingTreatment: normalized.openingTreatment,
          idempotencyKey: normalized.idempotencyKey,
          projectId: normalized.projectId,
          incomeCategory: normalized.incomeCategory,
          payerName: normalized.payerName,
          amountCents: normalized.amountCents.toString(),
          receivedOn: normalized.receivedOn,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note
        })
      )
      .digest("hex");

    let noticeQueued = false;
    const run = (onlyReplay: boolean) =>
      this.prisma.$transaction(
        async (tx) => {
          noticeQueued = false;
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
            throw new ForbiddenException("当前公司级岗位无权登记营业外收入");
          }

          const account = await tx.registeredFundAccount.findUnique({
            where: { scopeKey: normalized.scopeKey },
            include: {
              company: { select: { id: true, name: true, isActive: true } },
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          });

          const replay = await tx.nonOperatingIncomeRegistration.findUnique({
            where: { idempotencyKey: normalized.idempotencyKey },
            include: { registration: { select: { balanceYuan: true } } }
          });
          if (replay) {
            if (
              replay.createdByUserId !== actorId ||
              replay.accountId !== account?.id ||
              replay.payloadFingerprint !== fingerprint
            ) {
              throw new ConflictException("同一提交凭据不能用于不同的营业外收入登记");
            }
            return this.receiptView(replay, replay.registration?.balanceYuan ?? null);
          }
          if (onlyReplay) {
            throw new ConflictException("登记状态已变化，请保留原提交凭据核对");
          }

          if (!account) {
            throw rejectedNonOperatingIncomeWithoutWrite(
              "账户余额待核对，请先登记或确认余额后再办理营业外收入"
            );
          }
          if (account.kind === "company" && !account.company?.isActive) {
            throw rejectedNonOperatingIncomeWithoutWrite(
              "所选公司已停用，不能登记新的营业外收入"
            );
          }

          const accountKind = account.kind as "public_cash" | "company";
          const accountNameSnapshot =
            accountKind === "public_cash"
              ? "公共现金"
              : (account.company?.name ?? account.scopeKey);
          const isCustodian =
            accountKind === "public_cash" &&
            isActivePublicCashCustodian(
              roles,
              account.publicCashCustody?.currentCustodianId,
              actorId
            );

          const governance = resolveReceiptCreateGovernance({
            accountKind,
            openingTreatment: normalized.openingTreatment,
            roles,
            isCustodian,
            receiptLabel: "营业外收入"
          });

          const current = await tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: account.id, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: true }
          });
          if (!current) {
            throw rejectedNonOperatingIncomeWithoutWrite(
              "账户余额待核对，请先登记或确认余额后再办理营业外收入"
            );
          }

          validateReceiptOpeningDatePolicy({
            receivedOn: normalized.receivedOn,
            openingTreatment: normalized.openingTreatment,
            anchorAsOfDate: current.asOfDate,
            currentBalanceKnown: current.balanceYuan !== null,
            receiptLabel: "营业外收入",
            onBalanceUnknownError: rejectedNonOperatingIncomeWithoutWrite
          });

          if (governance.requiresPassword) {
            if (!normalized.confirmationPassword?.trim()) {
              throw new BadRequestException(
                "直接生效历史营业外收入补录必须输入本人当前密码二次确认"
              );
            }
            await this.auth.confirmPassword(
              actorId,
              normalized.confirmationPassword,
              tx
            );
          }

          let projectNameSnapshot: string | null = null;
          if (normalized.projectId) {
            const project = await tx.project.findFirst({
              where: { id: normalized.projectId, isActive: true },
              select: { id: true, name: true }
            });
            if (!project) {
              throw new BadRequestException("所选项目不可用，请重新选择");
            }
            projectNameSnapshot = project.name;
          }

          if (normalized.evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: normalized.evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "营业外收入"
            });
          }

          const code = await this.nextCode(tx, normalized.receivedOn);
          const now = new Date();
          let anchorAsOfDate = current.asOfDate;
          let registrationId: string | null = null;
          let sourceBatchId: string | null = null;
          let registeredBalanceYuan: Prisma.Decimal | null = null;

          if (normalized.openingTreatment === "post_opening_add") {
            if (!normalized.expectedRegistrationId) {
              throw new BadRequestException("核对后实收营业外收入必须核对最新余额登记版本");
            }
            await tx.registeredFundAccount.update({
              where: { id: account.id },
              data: { writeRevision: { increment: 1 } }
            });
            if (accountKind === "public_cash") {
              await assertPublicCashCustodian(tx, account.id, actorId);
            }
            const lockedCurrent =
              await tx.fundAccountBalanceRegistration.findFirst({
                where: { accountId: account.id, status: "confirmed" },
                orderBy: { version: "desc" },
                include: { sources: true }
              });
            const latest = await tx.fundAccountBalanceRegistration.findFirst({
              where: { accountId: account.id },
              orderBy: { version: "desc" },
              select: { version: true, status: true }
            });
            if (latest?.status === "pending_review") {
              throw rejectedNonOperatingIncomeWithoutWrite(
                "请先完成该账户的余额更正复核"
              );
            }
            if (!lockedCurrent || lockedCurrent.balanceYuan === null) {
              throw rejectedNonOperatingIncomeWithoutWrite(
                "账户余额待核对，请先登记或确认余额后再办理营业外收入"
              );
            }
            if (lockedCurrent.id !== normalized.expectedRegistrationId) {
              throw rejectedNonOperatingIncomeWithoutWrite(
                "资金登记版本已变化，请刷新后重新确认营业外收入"
              );
            }
            validateReceiptOpeningDatePolicy({
              receivedOn: normalized.receivedOn,
              openingTreatment: "post_opening_add",
              anchorAsOfDate: lockedCurrent.asOfDate,
              currentBalanceKnown: lockedCurrent.balanceYuan !== null,
              receiptLabel: "营业外收入",
              onBalanceUnknownError: rejectedNonOperatingIncomeWithoutWrite
            });

            const amountDecimal = centsToYuanDecimal(normalized.amountCents);
            const nextBalanceYuan = new RegisteredBalanceDecimal(
              lockedCurrent.balanceYuan.toFixed(4)
            ).plus(amountDecimal);
            const categoryLabel =
              NON_OPERATING_INCOME_CATEGORY_LABELS[normalized.incomeCategory];

            const registration =
              await tx.fundAccountBalanceRegistration.create({
                data: {
                  accountId: account.id,
                  previousRegistrationId: lockedCurrent.id,
                  version: latest!.version + 1,
                  kind: "non_operating_income_receipt",
                  status: "confirmed",
                  balanceYuan: nextBalanceYuan,
                  coveredExecutionIds: lockedCurrent.coveredExecutionIds,
                  asOfDate: lockedCurrent.asOfDate,
                  evidenceReference: normalized.evidenceReference,
                  reconciliationNote: `追加营业外收入实收（${code}·${categoryLabel}）`,
                  reason: `营业外收入到账（${code}·${categoryLabel}）`,
                  idempotencyKey: `non-operating-income:${normalized.idempotencyKey}`,
                  payloadFingerprint: fingerprint,
                  createdByUserId: actorId,
                  confirmedByUserId: actorId,
                  confirmedAt: now
                }
              });

            const maxLineNo = lockedCurrent.sources.reduce(
              (max, source) => (source.lineNo > max ? source.lineNo : max),
              0
            );
            const rootBatch = await tx.fundAccountSourceBatch.create({
              data: {
                registrationId: registration.id,
                lineNo: maxLineNo + 1,
                previousSourceBatchId: null,
                receivedTransferLineId: null,
                amountYuan: amountDecimal,
                sourceStatus: "known",
                sourceName: buildSourceBatchLabel(
                  normalized.incomeCategory,
                  normalized.payerName
                ),
                projectStatus: normalized.projectId ? "project" : "company_daily",
                projectId: normalized.projectId
              }
            });

            if (lockedCurrent.sources.length) {
              await tx.fundAccountSourceBatch.createMany({
                data: lockedCurrent.sources.map((source) => ({
                  registrationId: registration.id,
                  lineNo: source.lineNo,
                  previousSourceBatchId: source.id,
                  sourceStatus: source.sourceStatus,
                  sourceName: source.sourceName,
                  projectStatus: source.projectStatus,
                  projectId: source.projectId,
                  amountYuan: source.amountYuan
                }))
              });
            }

            anchorAsOfDate = lockedCurrent.asOfDate;
            registrationId = registration.id;
            sourceBatchId = rootBatch.id;
            registeredBalanceYuan = registration.balanceYuan;
          }

          const status = initialSixStateReviewStatus({
            directConfirm: governance.directConfirm
          });
          const reviewNote =
            normalized.openingTreatment === "included_in_opening" &&
            governance.directConfirm
              ? governance.actorTrack === "custodian"
                ? "公共现金在任保管人经密码二次确认直接生效历史营业外收入补录"
                : "财务主管经密码二次确认直接生效历史营业外收入补录"
              : null;

          const record = await tx.nonOperatingIncomeRegistration.create({
            data: {
              code,
              status,
              revision: 1,
              openingTreatment: normalized.openingTreatment,
              anchorAsOfDate,
              accountId: account.id,
              scopeKey: account.scopeKey,
              accountKind,
              accountNameSnapshot,
              companyEntityId: accountKind === "company" ? account.companyEntityId : null,
              projectId: normalized.projectId,
              projectNameSnapshot,
              incomeCategory: normalized.incomeCategory,
              payerName: normalized.payerName,
              amountCents: normalized.amountCents,
              receivedOn: normalized.receivedOn,
              evidenceReference: normalized.evidenceReference,
              evidenceFileId: normalized.evidenceFileId,
              note: normalized.note,
              custodianUserId:
                accountKind === "public_cash" && isCustodian ? actorId : null,
              registrationId,
              sourceBatchId,
              createdByUserId: actorId,
              confirmedAt: governance.directConfirm ? now : null,
              confirmedByUserId: governance.directConfirm ? actorId : null,
              reviewNote,
              idempotencyKey: normalized.idempotencyKey,
              payloadFingerprint: fingerprint
            }
          });

          const auditAction =
            normalized.openingTreatment === "post_opening_add"
              ? "fund_account.non_operating_income.register"
              : governance.directConfirm
                ? "fund_account.non_operating_income.create_direct_confirm"
                : "fund_account.non_operating_income.submit";

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: auditAction,
            businessType: "non_operating_income",
            businessId: record.id,
            metadata: {
              code: record.code,
              status: record.status,
              openingTreatment: record.openingTreatment,
              anchorAsOfDate: record.anchorAsOfDate,
              accountId: account.id,
              scopeKey: account.scopeKey,
              accountKind,
              companyEntityId: record.companyEntityId,
              projectId: record.projectId,
              incomeCategory: record.incomeCategory,
              payerName: record.payerName,
              amountCents: record.amountCents.toString(),
              evidenceFileId: record.evidenceFileId,
              directConfirm: governance.directConfirm
            }
          });

          if (registrationId && typeof tx.$executeRaw === "function") {
            await tx.$executeRaw`
              SET CONSTRAINTS public."FundAccountBalanceRegistration_non_operating_income_receipt",
                public."NonOperatingIncomeRegistration_receipt_check" IMMEDIATE
            `;
          }

          await bumpProjectLedgerWatermarks(tx, [record.projectId]);

          if (record.status === "confirmed" && record.projectId && record.confirmedAt) {
            await invalidateProjectCloseForNonOperatingIncome(tx, {
              id: record.id,
              projectId: record.projectId,
              openingTreatment: record.openingTreatment,
              accountKind: record.accountKind,
              companyEntityId: record.companyEntityId,
              amountCents: record.amountCents,
              event: "confirmed",
              observedAt: record.confirmedAt,
              actorUserId: actorId
            });
          }

          if (record.status === "pending_review" && this.reviewNotifications) {
            noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
              reviewKind: "non_operating_income",
              businessId: record.id,
              revision: record.revision,
              actorUserId: actorId
            });
          }

          return this.receiptView(record, registeredBalanceYuan);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );

    try {
      const result = await run(false);
      if (noticeQueued) void this.reviewNotifications?.afterCommit();
      return result;
    } catch (error) {
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError &&
          ["P2002", "P2034"].includes(error.code)) ||
        isSerializationConflictError(error)
      ) {
        const result = await run(true);
        if (noticeQueued) void this.reviewNotifications?.afterCommit();
        return result;
      }
      throw error;
    }
  }

  async confirm(
    actorId: string,
    recordId: string,
    input: ConfirmNonOperatingIncomeDto
  ) {
    const id = recordId.trim();
    const reviewNote = input.reviewNote?.trim() ?? "";
    if (!id || !reviewNote) {
      throw new BadRequestException("请填写财务主管复核意见");
    }

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException(
            "只有财务主管可以复核确认待审的历史营业外收入单据"
          );
        }

        await this.lockNonOperatingIncomeRow(tx, id);
        const existing = await tx.nonOperatingIncomeRegistration.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("营业外收入记录不存在");
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "confirm",
          "只有待财务主管复核状态的营业外收入记录可以复核确认"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再复核");
        }

        const confirmedAt = new Date();
        await tx.nonOperatingIncomeRegistration.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            confirmedAt,
            confirmedByUserId: actorId,
            reviewNote
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.non_operating_income.confirm",
          businessType: "non_operating_income",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            reviewNote
          }
        });

        await bumpProjectLedgerWatermarks(tx, [existing.projectId]);

        if (existing.projectId) {
          await invalidateProjectCloseForNonOperatingIncome(tx, {
            id: existing.id,
            projectId: existing.projectId,
            openingTreatment: existing.openingTreatment,
            accountKind: existing.accountKind,
            companyEntityId: existing.companyEntityId,
            amountCents: existing.amountCents,
            event: "confirmed",
            observedAt: confirmedAt,
            actorUserId: actorId
          });
        }

        const updated =
          await tx.nonOperatingIncomeRegistration.findUniqueOrThrow({
            where: { id: existing.id },
            include: NON_OPERATING_INCOME_DETAIL_INCLUDE
          });
        const contextsByAccountId = await this.loadAccountReversalContexts(
          tx,
          [updated.accountId],
          actorId,
          roles
        );
        return this.formatRowView(
          updated,
          actorId,
          roles,
          contextsByAccountId.get(updated.accountId)
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  }

  async returnRecord(
    actorId: string,
    recordId: string,
    input: ReturnNonOperatingIncomeDto
  ) {
    const id = recordId.trim();
    const returnReason = input.returnReason?.trim() ?? "";
    if (!id || !returnReason) {
      throw new BadRequestException("请填写退回原因");
    }

    let noticeQueued = false;
    const result = await this.prisma.$transaction(
      async (tx) => {
        noticeQueued = false;
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException(
            "只有财务主管可以退回待复核的历史营业外收入单据"
          );
        }

        await this.lockNonOperatingIncomeRow(tx, id);
        const existing = await tx.nonOperatingIncomeRegistration.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("营业外收入记录不存在");
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "return",
          "只有待财务主管复核状态的营业外收入记录可以退回"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再处理");
        }

        await tx.nonOperatingIncomeRegistration.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            returnedAt: new Date(),
            returnedByUserId: actorId,
            returnReason
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.non_operating_income.return",
          businessType: "non_operating_income",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            returnReason
          }
        });

        await bumpProjectLedgerWatermarks(tx, [existing.projectId]);

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queueReturned(tx, {
            reviewKind: "non_operating_income",
            businessId: existing.id,
            revision: existing.revision,
            recipientUserId: existing.createdByUserId,
            actorUserId: actorId
          });
        }

        const updated =
          await tx.nonOperatingIncomeRegistration.findUniqueOrThrow({
            where: { id: existing.id },
            include: NON_OPERATING_INCOME_DETAIL_INCLUDE
          });
        const contextsByAccountId = await this.loadAccountReversalContexts(
          tx,
          [updated.accountId],
          actorId,
          roles
        );
        return this.formatRowView(
          updated,
          actorId,
          roles,
          contextsByAccountId.get(updated.accountId)
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async withdraw(
    actorId: string,
    recordId: string,
    input: WithdrawNonOperatingIncomeDto = {}
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的营业外收入记录编号");
    const withdrawReason = input.reason?.trim() || input.note?.trim() || null;

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        await this.lockNonOperatingIncomeRow(tx, id);
        const existing = await tx.nonOperatingIncomeRegistration.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("营业外收入记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException(
            "仅原制单人可以撤回待复核的营业外收入记录"
          );
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "withdraw",
          "只有待财务主管复核状态的营业外收入记录可以撤回"
        );
        if (
          input.expectedRevision !== undefined &&
          existing.revision !== input.expectedRevision
        ) {
          throw new ConflictException("单据版本已变化，请刷新后再处理");
        }

        await tx.nonOperatingIncomeRegistration.update({
          where: { id: existing.id },
          data: {
            status: nextStatus
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.non_operating_income.withdraw",
          businessType: "non_operating_income",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            reason: withdrawReason
          }
        });

        await bumpProjectLedgerWatermarks(tx, [existing.projectId]);

        const updated =
          await tx.nonOperatingIncomeRegistration.findUniqueOrThrow({
            where: { id: existing.id },
            include: NON_OPERATING_INCOME_DETAIL_INCLUDE
          });
        const contextsByAccountId = await this.loadAccountReversalContexts(
          tx,
          [updated.accountId],
          actorId,
          roles
        );
        return this.formatRowView(
          updated,
          actorId,
          roles,
          contextsByAccountId.get(updated.accountId)
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  }

  async updateDraft(
    actorId: string,
    recordId: string,
    input: UpdateNonOperatingIncomeDraftDto
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的营业外收入记录编号");
    const normalized = this.normalizeResubmit(input);

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权编辑营业外收入草稿单据");
        }

        await this.lockNonOperatingIncomeRow(tx, id);
        const existing = await tx.nonOperatingIncomeRegistration.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("营业外收入记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException(
            "仅原制单人可以编辑草稿状态的营业外收入记录"
          );
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "edit_draft",
          "只有草稿状态的营业外收入记录允许保存草稿修改"
        );
        if (
          input.expectedRevision !== undefined &&
          existing.revision !== input.expectedRevision
        ) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        const account = await tx.registeredFundAccount.findUnique({
          where: { scopeKey: normalized.scopeKey },
          include: {
            company: { select: { id: true, name: true, isActive: true } },
            publicCashCustody: { select: { currentCustodianId: true } }
          }
        });
        if (
          !account ||
          (account.kind === "company" && !account.company?.isActive)
        ) {
          throw rejectedNonOperatingIncomeWithoutWrite("所选资金账户不可用");
        }
        const accountKind = account.kind as "public_cash" | "company";
        const accountNameSnapshot =
          accountKind === "public_cash"
            ? "公共现金"
            : (account.company?.name ?? account.scopeKey);
        const isCustodian =
          accountKind === "public_cash" &&
          isActivePublicCashCustodian(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId
          );

        resolveReceiptCreateGovernance({
          accountKind,
          openingTreatment: "included_in_opening",
          roles,
          isCustodian,
          receiptLabel: "营业外收入"
        });

        const current = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id, status: "confirmed" },
          orderBy: { version: "desc" }
        });
        if (!current) {
          throw rejectedNonOperatingIncomeWithoutWrite(
            "所选资金账户尚未完成期初登记"
          );
        }

        validateReceiptOpeningDatePolicy({
          receivedOn: normalized.receivedOn,
          openingTreatment: normalized.openingTreatment,
          anchorAsOfDate: current.asOfDate,
          currentBalanceKnown: current.balanceYuan !== null,
          isResubmit: true,
          receiptLabel: "营业外收入"
        });

        let projectNameSnapshot: string | null = null;
        if (normalized.projectId) {
          const project = await tx.project.findFirst({
            where: { id: normalized.projectId, isActive: true },
            select: { id: true, name: true }
          });
          if (!project) {
            throw new BadRequestException("所选项目不可用，请重新选择");
          }
          projectNameSnapshot = project.name;
        }

        if (normalized.evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: normalized.evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "营业外收入",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: {
              table: "NonOperatingIncomeRegistration",
              id: existing.id
            }
          });
        }

        const fingerprint = createHash("sha256")
          .update(
            JSON.stringify({
              draftEditOf: existing.id,
              revision: existing.revision,
              scopeKey: normalized.scopeKey,
              openingTreatment: "included_in_opening",
              projectId: normalized.projectId,
              incomeCategory: normalized.incomeCategory,
              payerName: normalized.payerName,
              amountCents: normalized.amountCents.toString(),
              receivedOn: normalized.receivedOn,
              evidenceReference: normalized.evidenceReference,
              evidenceFileId: normalized.evidenceFileId,
              note: normalized.note
            })
          )
          .digest("hex");

        await tx.nonOperatingIncomeRegistration.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            openingTreatment: "included_in_opening",
            anchorAsOfDate: current.asOfDate,
            accountId: account.id,
            scopeKey: account.scopeKey,
            accountKind,
            accountNameSnapshot,
            companyEntityId:
              accountKind === "company" ? account.companyEntityId : null,
            projectId: normalized.projectId,
            projectNameSnapshot,
            incomeCategory: normalized.incomeCategory,
            payerName: normalized.payerName,
            amountCents: normalized.amountCents,
            receivedOn: normalized.receivedOn,
            evidenceReference: normalized.evidenceReference,
            evidenceFileId: normalized.evidenceFileId,
            note: normalized.note,
            custodianUserId:
              accountKind === "public_cash" && isCustodian ? actorId : null,
            payloadFingerprint: fingerprint
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.non_operating_income.update_draft",
          businessType: "non_operating_income",
          businessId: existing.id,
          metadata: { code: existing.code, revision: existing.revision }
        });

        await bumpProjectLedgerWatermarks(tx, [
          existing.projectId,
          normalized.projectId
        ]);

        const updated =
          await tx.nonOperatingIncomeRegistration.findUniqueOrThrow({
            where: { id: existing.id },
            include: NON_OPERATING_INCOME_DETAIL_INCLUDE
          });
        const contextsByAccountId = await this.loadAccountReversalContexts(
          tx,
          [updated.accountId],
          actorId,
          roles
        );
        return this.formatRowView(
          updated,
          actorId,
          roles,
          contextsByAccountId.get(updated.accountId)
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  }

  async resubmit(
    actorId: string,
    recordId: string,
    input: ResubmitNonOperatingIncomeDto
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的营业外收入记录编号");
    const normalized = this.normalizeResubmit(input);

    let noticeQueued = false;
    const result = await this.prisma.$transaction(
      async (tx) => {
        noticeQueued = false;
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权修改重提营业外收入单据");
        }

        await this.lockNonOperatingIncomeRow(tx, id);
        const existing = await tx.nonOperatingIncomeRegistration.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("营业外收入记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException(
            "仅原制单人可以修改重提营业外收入记录"
          );
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "resubmit",
          "只有草稿或已退回状态的营业外收入记录允许修改重提"
        );
        if (
          input.expectedRevision !== undefined &&
          existing.revision !== input.expectedRevision
        ) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        const account = await tx.registeredFundAccount.findUnique({
          where: { scopeKey: normalized.scopeKey },
          include: {
            company: { select: { id: true, name: true, isActive: true } },
            publicCashCustody: { select: { currentCustodianId: true } }
          }
        });
        if (!account || (account.kind === "company" && !account.company?.isActive)) {
          throw rejectedNonOperatingIncomeWithoutWrite("所选资金账户不可用");
        }
        const accountKind = account.kind as "public_cash" | "company";
        const accountNameSnapshot =
          accountKind === "public_cash"
            ? "公共现金"
            : (account.company?.name ?? account.scopeKey);
        const isCustodian =
          accountKind === "public_cash" &&
          isActivePublicCashCustodian(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId
          );

        resolveReceiptCreateGovernance({
          accountKind,
          openingTreatment: "included_in_opening",
          roles,
          isCustodian,
          receiptLabel: "营业外收入"
        });

        const current = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id, status: "confirmed" },
          orderBy: { version: "desc" }
        });
        if (!current) {
          throw rejectedNonOperatingIncomeWithoutWrite(
            "所选资金账户尚未完成期初登记"
          );
        }

        validateReceiptOpeningDatePolicy({
          receivedOn: normalized.receivedOn,
          openingTreatment: normalized.openingTreatment,
          anchorAsOfDate: current.asOfDate,
          currentBalanceKnown: current.balanceYuan !== null,
          isResubmit: true,
          receiptLabel: "营业外收入"
        });

        let projectNameSnapshot: string | null = null;
        if (normalized.projectId) {
          const project = await tx.project.findFirst({
            where: { id: normalized.projectId, isActive: true },
            select: { id: true, name: true }
          });
          if (!project) {
            throw new BadRequestException("所选项目不可用，请重新选择");
          }
          projectNameSnapshot = project.name;
        }

        if (normalized.evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: normalized.evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "营业外收入",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: {
              table: "NonOperatingIncomeRegistration",
              id: existing.id
            }
          });
        }

        const nextRevision = existing.revision + 1;
        const fingerprint = createHash("sha256")
          .update(
            JSON.stringify({
              resubmitOf: existing.id,
              revision: nextRevision,
              scopeKey: normalized.scopeKey,
              openingTreatment: "included_in_opening",
              projectId: normalized.projectId,
              incomeCategory: normalized.incomeCategory,
              payerName: normalized.payerName,
              amountCents: normalized.amountCents.toString(),
              receivedOn: normalized.receivedOn,
              evidenceReference: normalized.evidenceReference,
              evidenceFileId: normalized.evidenceFileId,
              note: normalized.note
            })
          )
          .digest("hex");

        await tx.nonOperatingIncomeRegistration.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            openingTreatment: "included_in_opening",
            anchorAsOfDate: current.asOfDate,
            revision: nextRevision,
            accountId: account.id,
            scopeKey: account.scopeKey,
            accountKind,
            accountNameSnapshot,
            companyEntityId: accountKind === "company" ? account.companyEntityId : null,
            projectId: normalized.projectId,
            projectNameSnapshot,
            incomeCategory: normalized.incomeCategory,
            payerName: normalized.payerName,
            amountCents: normalized.amountCents,
            receivedOn: normalized.receivedOn,
            evidenceReference: normalized.evidenceReference,
            evidenceFileId: normalized.evidenceFileId,
            note: normalized.note,
            custodianUserId:
              accountKind === "public_cash" && isCustodian ? actorId : null,
            ...CLEARED_SIX_STATE_RETURN_FIELDS,
            payloadFingerprint: fingerprint
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.non_operating_income.resubmit",
          businessType: "non_operating_income",
          businessId: existing.id,
          metadata: { code: existing.code, revision: nextRevision }
        });

        await bumpProjectLedgerWatermarks(tx, [existing.projectId, normalized.projectId]);

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
            reviewKind: "non_operating_income",
            businessId: existing.id,
            revision: nextRevision,
            actorUserId: actorId
          });
        }

        const updated =
          await tx.nonOperatingIncomeRegistration.findUniqueOrThrow({
            where: { id: existing.id },
            include: NON_OPERATING_INCOME_DETAIL_INCLUDE
          });
        const contextsByAccountId = await this.loadAccountReversalContexts(
          tx,
          [updated.accountId],
          actorId,
          roles
        );
        return this.formatRowView(
          updated,
          actorId,
          roles,
          contextsByAccountId.get(updated.accountId)
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async cancel(
    actorId: string,
    recordId: string,
    input: CancelNonOperatingIncomeDto = {}
  ) {
    const id = recordId.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的营业外收入记录编号");
    }

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权作废放弃营业外收入单据");
        }

        await this.lockNonOperatingIncomeRow(tx, id);
        const existing = await tx.nonOperatingIncomeRegistration.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("营业外收入记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException(
            "仅原制单人可以作废放弃营业外收入记录"
          );
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "cancel",
          "只有草稿或已退回状态的营业外收入记录可以作废放弃"
        );
        if (
          input.expectedRevision !== undefined &&
          existing.revision !== input.expectedRevision
        ) {
          throw new ConflictException("单据版本已变化，请刷新后再处理");
        }

        const cancelReason =
          input.cancelReason?.trim() ||
          (existing.status === "draft" ? "发起人放弃草稿" : "发起人作废放弃");

        await tx.nonOperatingIncomeRegistration.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            cancelledAt: new Date(),
            cancelledByUserId: actorId,
            cancelReason
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.non_operating_income.cancel",
          businessType: "non_operating_income",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            fromStatus: existing.status,
            revision: existing.revision,
            cancelReason
          }
        });

        await bumpProjectLedgerWatermarks(tx, [existing.projectId]);

        const updated =
          await tx.nonOperatingIncomeRegistration.findUniqueOrThrow({
            where: { id: existing.id },
            include: NON_OPERATING_INCOME_DETAIL_INCLUDE
          });
        const contextsByAccountId = await this.loadAccountReversalContexts(
          tx,
          [updated.accountId],
          actorId,
          roles
        );
        return this.formatRowView(
          updated,
          actorId,
          roles,
          contextsByAccountId.get(updated.accountId)
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  }

  async reverse(
    actorId: string,
    recordId: string,
    input: ReverseNonOperatingIncomeDto
  ) {
    const id = recordId.trim();
    const reason = input.reason?.trim() ?? "";
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;
    const idempotencyKey = input.idempotencyKey?.trim() ?? "";
    const confirmationPassword = input.confirmationPassword?.trim() ?? "";
    if (!id || !reason || !idempotencyKey) {
      throw new BadRequestException("请填写冲销原因并保留原提交凭据");
    }
    if (!confirmationPassword) {
      throw new BadRequestException("冲销作废必须输入本人当前密码二次确认");
    }

    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          id,
          reason,
          expectedRegistrationId,
          idempotencyKey
        })
      )
      .digest("hex");

    const run = (onlyReplay: boolean) =>
      this.prisma.$transaction(
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (
            !roles.includes("comprehensive_director") &&
            !roles.includes("finance_director")
          ) {
            throw new ForbiddenException(
              "仅公共现金在任保管人（综合部主管）或财务主管可以冲销营业外收入记录"
            );
          }

          const replay = await tx.nonOperatingIncomeRegistration.findUnique({
            where: { reversalIdempotencyKey: idempotencyKey },
            include: { reversalRegistration: { select: { balanceYuan: true } } }
          });
          if (replay) {
            if (
              replay.id !== id ||
              replay.reversedByUserId !== actorId ||
              replay.reversalReason !== reason
            ) {
              throw new ConflictException("同一冲销凭据不能用于不同的冲销操作");
            }
            return {
              id: replay.id,
              code: replay.code,
              status: "reversed" as const,
              openingTreatment:
                replay.openingTreatment as FundReceiptOpeningTreatment,
              reversedAt: replay.reversedAt!.toISOString(),
              reversalRegistrationId: replay.reversalRegistrationId,
              registeredBalanceYuan:
                replay.reversalRegistration?.balanceYuan?.toFixed(4) ?? null
            };
          }
          if (onlyReplay) {
            throw new ConflictException("冲销状态已变化，请刷新核对");
          }

          if (typeof tx.$queryRaw === "function") {
            await tx.$queryRaw(Prisma.sql`
              SELECT id FROM public."NonOperatingIncomeRegistration" WHERE id = ${id} FOR UPDATE
            `);
          }

          const existing = await tx.nonOperatingIncomeRegistration.findUnique({
            where: { id },
            include: {
              registration: { select: { id: true, version: true } },
              account: {
                include: {
                  publicCashCustody: { select: { currentCustodianId: true } }
                }
              }
            }
          });
          if (!existing) throw new NotFoundException("营业外收入记录不存在");
          if (existing.status !== "reversed" && existing.reversedAt !== null) {
            throw new ConflictException("该笔营业外收入记录已冲销，请勿重复操作");
          }
          const nextStatus = sixStateReviewStateAfterAction(
            existing.status,
            "reverse",
            (status) =>
              status === "reversed"
                ? "该笔营业外收入记录已冲销，请勿重复操作"
                : "只有已生效的营业外收入记录可以执行冲销作废"
          );

          const accountKind = existing.account.kind as "public_cash" | "company";
          const isCustodian =
            accountKind === "public_cash" &&
            isActivePublicCashCustodian(
              roles,
              existing.account.publicCashCustody?.currentCustodianId,
              actorId
            );
          assertReceiptReversalAuthority({
            accountKind,
            roles,
            isCustodian,
            receiptLabel: "营业外收入"
          });

          await this.auth.confirmPassword(actorId, confirmationPassword, tx);

          const reversedAt = new Date();
          let reversalRegistrationId: string | null = null;
          let registeredBalanceYuan: string | null = null;

          if (existing.openingTreatment === "post_opening_add") {
            if (!expectedRegistrationId) {
              throw new BadRequestException(
                "冲销核对后实收营业外收入必须核对最新余额登记版本"
              );
            }
            await tx.registeredFundAccount.update({
              where: { id: existing.accountId },
              data: { writeRevision: { increment: 1 } }
            });

            const current = await tx.fundAccountBalanceRegistration.findFirst({
              where: { accountId: existing.accountId, status: "confirmed" },
              orderBy: { version: "desc" },
              include: { sources: true }
            });
            const latest = await tx.fundAccountBalanceRegistration.findFirst({
              where: { accountId: existing.accountId },
              orderBy: { version: "desc" },
              select: { version: true, status: true }
            });
            if (latest?.status === "pending_review") {
              throw rejectedNonOperatingIncomeWithoutWrite(
                "请先完成该账户的余额更正复核"
              );
            }
            if (!current || current.balanceYuan === null) {
              throw rejectedNonOperatingIncomeWithoutWrite(
                "资金账户余额待核对，暂不可冲销"
              );
            }
            if (current.id !== expectedRegistrationId) {
              throw rejectedNonOperatingIncomeWithoutWrite(
                "资金登记版本已变化，请刷新后重新确认冲销"
              );
            }

            const originVersion = existing.registration?.version ?? null;
            if (
              originVersion !== null &&
              (await hasSubsequentConfirmedCorrection(
                tx,
                existing.accountId,
                originVersion
              ))
            ) {
              throw rejectedNonOperatingIncomeWithoutWrite(
                POST_OPENING_CORRECTION_BLOCKED_MESSAGE
              );
            }

            const [available, allBatches] = await Promise.all([
              availableRegisteredBalance(tx, current),
              tx.fundAccountSourceBatch.findMany({
                where: { registration: { accountId: existing.accountId } },
                select: { id: true, previousSourceBatchId: true }
              })
            ]);
            const debitYuan = centsToYuanDecimal(existing.amountCents);
            const evaluation = evaluatePostOpeningReceiptReversal({
              currentConfirmed: current,
              available,
              pendingReview: false,
              lineageBatches: allBatches,
              originRegistrationVersion: originVersion,
              maxConfirmedCorrectionVersion: null,
              sourceBatchId: existing.sourceBatchId,
              expectedDebitYuan: debitYuan,
              receiptLabel: "营业外收入"
            });
            if (!evaluation.reversible) {
              throw rejectedNonOperatingIncomeWithoutWrite(
                evaluation.blockedReason
              );
            }

            const nextBalanceYuan = new RegisteredBalanceDecimal(
              current.balanceYuan.toFixed(4)
            ).minus(debitYuan);
            if (nextBalanceYuan.lt(0)) {
              throw rejectedNonOperatingIncomeWithoutWrite(
                "冲销后资金余额不能为负，请先核对资金流水"
              );
            }

            const reversalRegistration =
              await tx.fundAccountBalanceRegistration.create({
                data: {
                  accountId: existing.accountId,
                  previousRegistrationId: current.id,
                  version: latest!.version + 1,
                  kind: "non_operating_income_reversal",
                  status: "confirmed",
                  balanceYuan: nextBalanceYuan,
                  coveredExecutionIds: current.coveredExecutionIds,
                  asOfDate: current.asOfDate,
                  evidenceReference: `冲销 ${existing.code}：${reason}`,
                  reconciliationNote: `冲销营业外收入登记（${existing.code}）`,
                  reason: `营业外收入冲销（${existing.code}）：${reason}`,
                  idempotencyKey: `non-operating-income-rev:${idempotencyKey}`,
                  payloadFingerprint: fingerprint,
                  createdByUserId: actorId,
                  confirmedByUserId: actorId,
                  confirmedAt: reversedAt
                }
              });

            await tx.fundAccountSourceBatch.createMany({
              data: current.sources.map((source) => ({
                registrationId: reversalRegistration.id,
                lineNo: source.lineNo,
                previousSourceBatchId: source.id,
                sourceStatus: source.sourceStatus,
                sourceName: source.sourceName,
                projectStatus: source.projectStatus,
                projectId: source.projectId,
                amountYuan:
                  source.id === evaluation.targetBatchId
                    ? new RegisteredBalanceDecimal(
                        source.amountYuan.toFixed(4)
                      ).minus(debitYuan)
                    : source.amountYuan
              }))
            });

            reversalRegistrationId = reversalRegistration.id;
            registeredBalanceYuan =
              reversalRegistration.balanceYuan!.toFixed(4);
          }

          const updated = await tx.nonOperatingIncomeRegistration.update({
            where: { id: existing.id },
            data: {
              status: nextStatus,
              reversedAt,
              reversedByUserId: actorId,
              reversalReason: reason,
              reversalRegistrationId,
              reversalIdempotencyKey: idempotencyKey
            }
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "fund_account.non_operating_income.reverse",
            businessType: "non_operating_income",
            businessId: updated.id,
            metadata: {
              code: updated.code,
              openingTreatment: updated.openingTreatment,
              accountId: updated.accountId,
              projectId: updated.projectId,
              amountCents: updated.amountCents.toString(),
              reversalReason: reason,
              reversalRegistrationId
            }
          });

          if (typeof tx.$executeRaw === "function") {
            if (reversalRegistrationId) {
              await tx.$executeRaw`
                SET CONSTRAINTS public."FundAccountBalanceRegistration_non_operating_income_reversal",
                  public."NonOperatingIncomeRegistration_reversal_check" IMMEDIATE
              `;
            } else {
              await tx.$executeRaw`
                SET CONSTRAINTS public."NonOperatingIncomeRegistration_reversal_check" IMMEDIATE
              `;
            }
          }

          await bumpProjectLedgerWatermarks(tx, [updated.projectId]);

          if (updated.projectId) {
            await invalidateProjectCloseForNonOperatingIncome(tx, {
              id: updated.id,
              projectId: updated.projectId,
              openingTreatment: updated.openingTreatment,
              accountKind: updated.accountKind,
              companyEntityId: updated.companyEntityId,
              amountCents: updated.amountCents,
              event: "reversed",
              observedAt: reversedAt,
              actorUserId: actorId
            });
          }

          return {
            id: updated.id,
            code: updated.code,
            status: "reversed" as const,
            openingTreatment:
              updated.openingTreatment as FundReceiptOpeningTreatment,
            reversedAt: reversedAt.toISOString(),
            reversalRegistrationId,
            registeredBalanceYuan
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );

    try {
      return await run(false);
    } catch (error) {
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError &&
          ["P2002", "P2034"].includes(error.code)) ||
        isSerializationConflictError(error)
      ) {
        return run(true);
      }
      throw error;
    }
  }

  private async loadAccountReversalContexts(
    tx: Tx,
    accountIds: readonly string[],
    actorId: string,
    roles: readonly RoleKey[]
  ): Promise<Map<string, AccountReversalContext>> {
    const result = new Map<string, AccountReversalContext>();
    if (!accountIds.length) return result;

    const accounts = await tx.registeredFundAccount.findMany({
      where: { id: { in: [...accountIds] } },
      include: {
        publicCashCustody: { select: { currentCustodianId: true } },
        registrations: {
          where: { status: "confirmed" },
          orderBy: { version: "desc" },
          take: 1,
          include: { sources: true }
        }
      }
    });

    await Promise.all(
      accounts.map(async (account) => {
        const currentConfirmed = account.registrations[0] ?? null;
        const [
          pendingReviewCount,
          latestCorrection,
          lineageBatches,
          available
        ] = await Promise.all([
          tx.fundAccountBalanceRegistration.count({
            where: { accountId: account.id, status: "pending_review" }
          }),
          tx.fundAccountBalanceRegistration.findFirst({
            where: {
              accountId: account.id,
              status: "confirmed",
              kind: "correction"
            },
            orderBy: { version: "desc" },
            select: { version: true }
          }),
          tx.fundAccountSourceBatch.findMany({
            where: { registration: { accountId: account.id } },
            select: { id: true, previousSourceBatchId: true }
          }),
          currentConfirmed
            ? availableRegisteredBalance(tx, currentConfirmed)
            : Promise.resolve(null)
        ]);
        const isCustodian =
          account.kind === "public_cash" &&
          isActivePublicCashCustodian(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId
          );
        result.set(account.id, {
          accountId: account.id,
          kind: account.kind as "public_cash" | "company",
          isCustodian,
          currentConfirmed,
          available,
          pendingReview: pendingReviewCount > 0,
          maxConfirmedCorrectionVersion: latestCorrection?.version ?? null,
          lineageBatches
        });
      })
    );

    return result;
  }

  private async lockNonOperatingIncomeRow(tx: Tx, id: string): Promise<void> {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM public."NonOperatingIncomeRegistration" WHERE id = ${id} FOR UPDATE
      `);
    }
  }

  private formatRowView(
    row: NonOperatingIncomeRowWithRelations,
    actorId: string,
    roles: readonly RoleKey[],
    context: AccountReversalContext | undefined
  ) {
    const status = row.status as NonOperatingIncomeStatus;
    const openingTreatment =
      row.openingTreatment as FundReceiptOpeningTreatment;
    const isFinanceDirector = roles.includes("finance_director");
    const isCreator = row.createdByUserId === actorId;
    const accountKind = row.accountKind as "public_cash" | "company";
    const hasReverseRole = canActorReverseReceipt({
      accountKind,
      roles,
      isCustodian: context?.isCustodian ?? false
    });

    let reversible = false;
    let reverseBlockedReason: string | null = null;
    if (status === "reversed") {
      reverseBlockedReason = "该笔记录已冲销";
    } else if (status !== "confirmed") {
      reverseBlockedReason = "仅已生效记录支持冲销作废";
    } else if (!hasReverseRole) {
      reverseBlockedReason =
        accountKind === "public_cash"
          ? "公共现金营业外收入仅允许当前在任保管人（综合部主管）或财务主管冲销作废"
          : "公司资金账户营业外收入仅允许财务主管冲销作废";
    } else if (openingTreatment === "included_in_opening") {
      reversible = true;
    } else {
      const evaluation = evaluatePostOpeningReceiptReversal({
        currentConfirmed: context?.currentConfirmed ?? null,
        available: context?.available ?? null,
        pendingReview: context?.pendingReview ?? false,
        lineageBatches: context?.lineageBatches ?? [],
        originRegistrationVersion: row.registration?.version ?? null,
        maxConfirmedCorrectionVersion:
          context?.maxConfirmedCorrectionVersion ?? null,
        sourceBatchId: row.sourceBatchId,
        expectedDebitYuan: centsToYuanDecimal(row.amountCents),
        receiptLabel: "营业外收入"
      });
      reversible = evaluation.reversible;
      reverseBlockedReason = evaluation.blockedReason;
    }

    return {
      id: row.id,
      code: row.code,
      status,
      statusLabel:
        status === "draft"
          ? "草稿"
          : (FUND_RECEIPT_STATUS_LABELS[status] ?? status),
      openingTreatment,
      openingTreatmentLabel:
        FUND_RECEIPT_OPENING_TREATMENT_LABELS[openingTreatment] ??
        openingTreatment,
      anchorAsOfDate: row.anchorAsOfDate,
      revision: row.revision,
      accountId: row.accountId,
      scopeKey: row.scopeKey,
      accountKind,
      accountName: row.accountNameSnapshot,
      companyEntityId: row.companyEntityId,
      projectId: row.projectId,
      projectName: row.projectNameSnapshot,
      project: row.project,
      incomeCategory: row.incomeCategory as NonOperatingIncomeCategory,
      incomeCategoryLabel: nonOperatingIncomeCategoryLabel(row.incomeCategory),
      payerName: row.payerName,
      amountCents: row.amountCents.toString(),
      amountYuan: centsToYuanText(row.amountCents),
      receivedOn: row.receivedOn,
      evidenceReference: row.evidenceReference,
      evidenceFile: row.evidenceFile,
      note: row.note,
      summary: row.note?.trim() || row.evidenceReference?.trim() || null,
      registrationId: row.registrationId,
      currentAccountRegistrationId: context?.currentConfirmed?.id ?? null,
      sourceBatchId: row.sourceBatchId,
      createdByUserId: row.createdByUserId,
      createdByName: row.createdBy.name,
      handlerName: row.createdBy.name ?? null,
      createdAt: row.createdAt.toISOString(),
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      confirmedByName: row.confirmedBy?.name ?? null,
      reviewNote: row.reviewNote,
      returnedAt: row.returnedAt?.toISOString() ?? null,
      returnedByName: row.returnedBy?.name ?? null,
      returnReason: row.returnReason,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelledByName: row.cancelledBy?.name ?? null,
      cancelReason: row.cancelReason,
      reversedAt: row.reversedAt?.toISOString() ?? null,
      reversedByName: row.reversedBy?.name ?? null,
      reversalReason: row.reversalReason,
      canConfirm: canSixStateReviewTransition(status, "confirm") && isFinanceDirector,
      canReturn: canSixStateReviewTransition(status, "return") && isFinanceDirector,
      canWithdraw: canSixStateReviewTransition(status, "withdraw") && isCreator,
      canEditDraft: canSixStateReviewTransition(status, "edit_draft") && isCreator,
      canResubmit: canSixStateReviewTransition(status, "resubmit") && isCreator,
      canCancel: canSixStateReviewTransition(status, "cancel") && isCreator,
      canReverse: canSixStateReviewTransition(status, "reverse") && hasReverseRole,
      reversible,
      reverseBlockedReason
    };
  }

  private receiptView(
    record: Pick<
      Prisma.NonOperatingIncomeRegistrationGetPayload<Record<never, never>>,
      | "id"
      | "code"
      | "status"
      | "openingTreatment"
      | "anchorAsOfDate"
      | "revision"
      | "registrationId"
      | "sourceBatchId"
      | "amountCents"
      | "idempotencyKey"
    >,
    balance: Prisma.Decimal | null
  ) {
    return {
      id: record.id,
      code: record.code,
      status: record.status as FundReceiptStatus,
      openingTreatment: record.openingTreatment as FundReceiptOpeningTreatment,
      anchorAsOfDate: record.anchorAsOfDate,
      revision: record.revision,
      idempotencyKey: record.idempotencyKey,
      registrationId: record.registrationId,
      sourceBatchId: record.sourceBatchId,
      amountCents: record.amountCents.toString(),
      amountYuan: centsToYuanText(record.amountCents),
      registeredBalanceYuan: balance ? balance.toFixed(4) : null
    };
  }

  private normalizeCommonFields(input: {
    scopeKey: string;
    openingTreatment: FundReceiptOpeningTreatment;
    projectId?: string | null;
    incomeCategory: NonOperatingIncomeCategory;
    payerName: string;
    amountYuan: string;
    receivedOn: string;
    evidenceReference: string;
    evidenceFileId?: string | null;
    note?: string | null;
  }) {
    const scopeKey = input.scopeKey?.trim() ?? "";
    if (!scopeKey) {
      throw new BadRequestException("请选择收款资金账户");
    }
    if (!NON_OPERATING_INCOME_CATEGORIES.includes(input.incomeCategory)) {
      throw new BadRequestException("请选择有效的营业外收入分类");
    }
    const payerName = input.payerName?.trim() ?? "";
    if (!payerName) {
      throw new BadRequestException("请填写付款方或收入来源名称");
    }
    const evidenceReference = input.evidenceReference?.trim() ?? "";
    if (!evidenceReference) {
      throw new BadRequestException("请填写实际到账核对依据");
    }
    const amountCents = parseYuanToCents(input.amountYuan, "营业外收入金额");
    try {
      requiredPastChinaDate(input.receivedOn, "到账日期");
    } catch {
      throw new BadRequestException("请填写合法且不晚于今日的实际到账日期");
    }

    return {
      scopeKey,
      openingTreatment: input.openingTreatment,
      projectId: input.projectId?.trim() || null,
      incomeCategory: input.incomeCategory,
      payerName,
      amountCents,
      receivedOn: input.receivedOn,
      evidenceReference,
      evidenceFileId: input.evidenceFileId?.trim() || null,
      note: input.note?.trim() || null
    };
  }

  private normalizeCreate(input: RegisterNonOperatingIncomeDto) {
    const openingTreatment: FundReceiptOpeningTreatment =
      input.openingTreatment ?? "post_opening_add";
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;
    if (openingTreatment === "post_opening_add" && !expectedRegistrationId) {
      throw new BadRequestException(
        "核对后实收营业外收入必须核对最新余额登记版本"
      );
    }
    const idempotencyKey = input.idempotencyKey?.trim() ?? "";
    if (!idempotencyKey) {
      throw new BadRequestException("提交凭据缺失，请保留原输入后重试");
    }
    return {
      expectedRegistrationId,
      idempotencyKey,
      confirmationPassword: input.confirmationPassword,
      ...this.normalizeCommonFields({
        ...input,
        openingTreatment
      })
    };
  }

  private normalizeResubmit(input: ResubmitNonOperatingIncomeDto) {
    const openingTreatment: FundReceiptOpeningTreatment =
      input.openingTreatment ?? "included_in_opening";
    return this.normalizeCommonFields({
      ...input,
      openingTreatment
    });
  }

  private activeRoles(tx: Tx, actorId: string) {
    return this.roles
      .resolveActiveRoleScopesInTransaction(tx, actorId)
      .catch(() => {
        throw new ForbiddenException("当前账号缺少有效公司级资金岗位");
      });
  }

  private async nextCode(tx: Tx, receivedOn: string): Promise<string> {
    const dayTag =
      receivedOn.replaceAll("-", "") || chinaDateOnly().replaceAll("-", "");
    const prefix = `YYW-${dayTag}-`;
    return nextDailySequentialCode(tx.nonOperatingIncomeRegistration, prefix);
  }
}
