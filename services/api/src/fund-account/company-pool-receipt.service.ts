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
  sumBusinessAmounts,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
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
import { parseMoneyCentsInput } from "../money/decimal-money";
import {
  availableRegisteredBalance,
  RegisteredBalanceDecimal
} from "../payment/registered-payment-funding";
import {
  COMPANY_POOL_RECEIPT_CATEGORIES,
  COMPANY_POOL_RECEIPT_CATEGORY_LABELS,
  companyPoolReceiptCategoryLabel,
  type CancelCompanyPoolReceiptDto,
  type CompanyPoolReceiptCategory,
  type CompanyPoolReceiptStatus,
  type ConfirmCompanyPoolReceiptDto,
  type ListCompanyPoolReceiptsQueryDto,
  type RegisterCompanyPoolReceiptDto,
  type ResubmitCompanyPoolReceiptDto,
  type ReturnCompanyPoolReceiptDto,
  type ReverseCompanyPoolReceiptDto,
  type UpdateCompanyPoolReceiptDraftDto,
  type WithdrawCompanyPoolReceiptDto
} from "./company-pool-receipt.dto";
import { nextDailySequentialCode } from "./fund-account-code";
import {
  FUND_RECEIPT_OPENING_TREATMENT_LABELS,
  FUND_RECEIPT_READ_ROLES,
  FUND_RECEIPT_STATUS_LABELS,
  FUND_RECEIPT_WRITE_ROLES,
  assertFundVoucherFileBindable,
  assertReceiptReversalAuthority,
  canActorReverseReceipt,
  isActivePublicCashCustodian,
  validateReceiptOpeningDatePolicy,
  type FundReceiptOpeningTreatment,
  type FundReceiptStatus
} from "./fund-receipt-opening-policy";
import { FundReceiptReviewNotificationService } from "./fund-receipt-review-notification.service";
import {
  POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
  evaluatePostOpeningReceiptReversal,
  hasSubsequentConfirmedCorrection,
  type AvailableBalanceSnapshot,
  type ConfirmedRegistrationSnapshot,
  type LineageBatchEdge
} from "./fund-source-batch-occupancy";
import { assertPublicCashCustodian } from "./public-cash-custodian";

type Tx = Prisma.TransactionClient;

const COMPANY_POOL_RECEIPT_DETAIL_INCLUDE = {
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

type PoolReceiptRowWithRelations = Prisma.CompanyPoolReceiptGetPayload<{
  include: typeof COMPANY_POOL_RECEIPT_DETAIL_INCLUDE;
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

function rejectedPoolReceiptWithoutWrite(message: string) {
  return new ConflictException({
    statusCode: 409,
    code: "COMPANY_POOL_RECEIPT_REJECTED_NO_WRITE",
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
  receiptCategory: CompanyPoolReceiptCategory,
  sourceLabel: string,
  payerName: string
): string {
  const categoryLabel = COMPANY_POOL_RECEIPT_CATEGORY_LABELS[receiptCategory];
  const parts = [`公司统筹·${categoryLabel}`, sourceLabel.trim(), payerName.trim()].filter(
    Boolean
  );
  const combined = parts.join("·");
  return combined.length <= 120 ? combined : combined.slice(0, 120);
}

/**
 * Dual-track governance for CompanyPoolReceipt:
 * - public_cash + post_opening_add: active comprehensive_director custodian ONLY, password required -> 1-step confirmed.
 * - company + post_opening_add: finance_director (password required -> 1-step confirmed), or finance_staff (-> pending_review for finance_director).
 * - included_in_opening:
 *   - public_cash: active comprehensive_director custodian OR finance_director (password required -> 1-step confirmed); finance_staff (-> pending_review).
 *   - company: finance_director (password required -> 1-step confirmed); finance_staff (-> pending_review).
 */
function resolveCompanyPoolCreateGovernance(params: {
  accountKind: "public_cash" | "company";
  openingTreatment: FundReceiptOpeningTreatment;
  roles: readonly RoleKey[];
  isCustodian: boolean;
}): {
  directConfirm: boolean;
  requiresPassword: boolean;
  actorTrack: "custodian" | "finance_director" | "finance_staff";
} {
  const { accountKind, openingTreatment, roles, isCustodian } = params;
  const isFinanceDirector = roles.includes("finance_director");
  const isFinanceStaff = roles.includes("finance_staff");

  if (openingTreatment === "post_opening_add") {
    if (accountKind === "public_cash") {
      if (!isCustodian) {
        throw new ForbiddenException(
          "核对日后增加公共现金余额的统筹资金入账，仅限当前具名在任公共现金保管人（综合部主管）密码确认一步生效"
        );
      }
      return { directConfirm: true, requiresPassword: true, actorTrack: "custodian" };
    }
    if (isFinanceDirector) {
      return {
        directConfirm: true,
        requiresPassword: true,
        actorTrack: "finance_director"
      };
    }
    if (isFinanceStaff) {
      return {
        directConfirm: false,
        requiresPassword: false,
        actorTrack: "finance_staff"
      };
    }
    throw new ForbiddenException(
      "公司账户核对日后统筹资金入账仅限出纳提交或财务主管密码确认一步生效"
    );
  }

  // included_in_opening
  if (accountKind === "public_cash") {
    if (isCustodian) {
      return { directConfirm: true, requiresPassword: true, actorTrack: "custodian" };
    }
    if (isFinanceDirector) {
      return {
        directConfirm: true,
        requiresPassword: true,
        actorTrack: "finance_director"
      };
    }
    if (isFinanceStaff) {
      return {
        directConfirm: false,
        requiresPassword: false,
        actorTrack: "finance_staff"
      };
    }
    throw new ForbiddenException(
      "公共现金历史统筹资金补录仅限在任公共现金保管人（综合部主管）、出纳或财务主管办理"
    );
  }

  if (isFinanceDirector) {
    return {
      directConfirm: true,
      requiresPassword: true,
      actorTrack: "finance_director"
    };
  }
  if (isFinanceStaff) {
    return {
      directConfirm: false,
      requiresPassword: false,
      actorTrack: "finance_staff"
    };
  }
  throw new ForbiddenException("公司账户历史统筹资金补录仅限出纳或财务主管办理");
}

@Injectable()
export class CompanyPoolReceiptService {
  private readonly roles: CompanyRoleResolverService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    @Optional() private readonly files?: FileService,
    @Optional()
    private readonly reviewNotifications?: FundReceiptReviewNotificationService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  async options(actorId: string) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前公司级岗位无权登记统筹资金入账");
      }

      const persistedAccounts = await tx.registeredFundAccount.findMany({
        include: {
          company: { select: { id: true, name: true, isActive: true } },
          publicCashCustody: { select: { currentCustodianId: true } },
          registrations: { orderBy: { version: "desc" }, take: 10 }
        }
      });

      const isFinanceDirector = roles.includes("finance_director");
      const isFinanceStaff = roles.includes("finance_staff");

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

        const canPostOpeningRole =
          account.kind === "public_cash"
            ? isCustodian
            : isFinanceStaff || isFinanceDirector;
        const canHistoricalRole =
          account.kind === "public_cash"
            ? isCustodian || isFinanceStaff || isFinanceDirector
            : isFinanceStaff || isFinanceDirector;

        const canRegisterPostOpening =
          canPostOpeningRole &&
          latestConfirmed.balanceYuan !== null &&
          !pendingReview;
        const canRegisterHistorical = canHistoricalRole;
        const allowedOpeningTreatments: FundReceiptOpeningTreatment[] = [];
        if (canRegisterPostOpening) {
          allowedOpeningTreatments.push("post_opening_add");
        }
        if (canRegisterHistorical) {
          allowedOpeningTreatments.push("included_in_opening");
        }
        if (!allowedOpeningTreatments.length) return [];

        const directConfirmForPostOpening =
          account.kind === "public_cash" ? isCustodian : isFinanceDirector;
        const directConfirmForHistorical =
          account.kind === "public_cash"
            ? isCustodian || isFinanceDirector
            : isFinanceDirector;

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
            allowedOpeningTreatments,
            canRegisterPostOpening,
            canRegisterHistorical,
            directConfirmForPostOpening,
            requiresPasswordForPostOpening: directConfirmForPostOpening,
            directConfirmForHistorical,
            requiresPasswordForHistorical: directConfirmForHistorical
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
        canCreate: accounts.length > 0,
        receiptCategories: COMPANY_POOL_RECEIPT_CATEGORIES.map((value) => ({
          value,
          label: COMPANY_POOL_RECEIPT_CATEGORY_LABELS[value]
        }))
      };
    });
  }

  async list(actorId: string, query: ListCompanyPoolReceiptsQueryDto) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => FUND_RECEIPT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看统筹资金入账记录");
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

      const rawRows = await tx.companyPoolReceipt.findMany({
        where: withDraftOwnerOnlyWhere(
          {
            ...(accountIdFilter ? { accountId: accountIdFilter } : {}),
            ...(statusWhere !== undefined ? { status: statusWhere } : {}),
            ...(query.openingTreatment
              ? { openingTreatment: query.openingTreatment }
              : {}),
            ...(query.receiptCategory
              ? { receiptCategory: query.receiptCategory }
              : {})
          },
          actorId,
          { ownerFields: ["createdByUserId"] }
        ) as Prisma.CompanyPoolReceiptWhereInput,
        include: COMPANY_POOL_RECEIPT_DETAIL_INCLUDE,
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
    if (!id) throw new BadRequestException("请提供有效的统筹资金入账记录编号");
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => FUND_RECEIPT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看统筹资金入账记录");
      }

      const row = await tx.companyPoolReceipt.findUnique({
        where: { id },
        include: COMPANY_POOL_RECEIPT_DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("统筹资金入账记录不存在");
      if (
        !canReadDraftRecord({
          status: row.status,
          actorUserId: actorId,
          ownerUserIds: [row.createdByUserId]
        })
      ) {
        throw new ForbiddenException("当前账号无权查看他人统筹资金入账草稿");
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
    if (!file) throw new BadRequestException("请选择要上传的统筹资金入账凭证文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException(
          "仅当前在任公共现金保管人（综合部主管）、出纳或财务主管可以上传统筹资金入账凭证"
        );
      }
    });
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async register(actorId: string, input: RegisterCompanyPoolReceiptDto) {
    const normalized = this.normalizeRegisterInput(input);
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          ...normalized,
          amountCents: normalized.amountCents.toString()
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
            throw new ForbiddenException("当前岗位无权办理统筹资金入账登记");
          }

          const account = await tx.registeredFundAccount.findUnique({
            where: { scopeKey: normalized.scopeKey },
            include: {
              company: { select: { id: true, name: true, isActive: true } },
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          });

          const replay = await tx.companyPoolReceipt.findUnique({
            where: { idempotencyKey: normalized.idempotencyKey },
            include: { registration: { select: { balanceYuan: true } } }
          });
          if (replay) {
            if (
              replay.createdByUserId !== actorId ||
              replay.accountId !== account?.id ||
              replay.payloadFingerprint !== fingerprint
            ) {
              throw new ConflictException(
                "同一提交凭据不能用于不同的统筹资金入账登记"
              );
            }
            return this.mutationView(
              replay,
              replay.registration?.balanceYuan ?? null
            );
          }
          if (onlyReplay) {
            throw new ConflictException(
              "统筹资金入账登记状态已变化，请保留原提交凭据核对"
            );
          }
          if (!account) {
            throw rejectedPoolReceiptWithoutWrite(
              "所选资金账户尚未完成期初余额核对登记，请先完成期初核对后再入账"
            );
          }
          if (account.kind === "company" && !account.company?.isActive) {
            throw new BadRequestException("所选公司资金账户已停用，不能入账");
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

          const governance = resolveCompanyPoolCreateGovernance({
            accountKind,
            openingTreatment: normalized.openingTreatment,
            roles,
            isCustodian
          });

          const current = await tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: account.id, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: true }
          });
          if (!current) {
            throw rejectedPoolReceiptWithoutWrite(
              "所选资金账户尚未完成期初余额核对登记，暂不可办理统筹资金入账"
            );
          }

          validateReceiptOpeningDatePolicy({
            receivedOn: normalized.receivedOn,
            openingTreatment: normalized.openingTreatment,
            anchorAsOfDate: current.asOfDate,
            currentBalanceKnown: current.balanceYuan !== null,
            receiptLabel: "统筹资金入账",
            onBalanceUnknownError: rejectedPoolReceiptWithoutWrite
          });

          if (governance.requiresPassword) {
            if (!input.confirmationPassword?.trim()) {
              throw new BadRequestException(
                "一步生效统筹资金入账必须输入本人登录密码二次确认"
              );
            }
            await this.auth.confirmPassword(
              actorId,
              input.confirmationPassword,
              tx
            );
          }

          if (normalized.evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: normalized.evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "统筹资金入账"
            });
          }

          const code = await this.nextCode(tx, normalized.receivedOn);
          const now = new Date();
          let anchorAsOfDate = current.asOfDate;
          let registrationId: string | null = null;
          let sourceBatchId: string | null = null;
          let registeredBalanceYuan: Prisma.Decimal | null = null;

          if (
            normalized.openingTreatment === "post_opening_add" &&
            governance.directConfirm
          ) {
            const posted = await this.postBalanceAndPoolBatch(tx, {
              accountId: account.id,
              accountKind,
              actorId,
              code,
              receiptCategory: normalized.receiptCategory,
              sourceLabel: normalized.sourceLabel,
              payerName: normalized.payerName,
              amountCents: normalized.amountCents,
              receivedOn: normalized.receivedOn,
              evidenceReference: normalized.evidenceReference,
              expectedRegistrationId: normalized.expectedRegistrationId,
              idempotencyKey: `company-pool-receipt:${normalized.idempotencyKey}`,
              payloadFingerprint: fingerprint,
              now
            });
            anchorAsOfDate = posted.anchorAsOfDate;
            registrationId = posted.registrationId;
            sourceBatchId = posted.sourceBatchId;
            registeredBalanceYuan = posted.balanceYuan;
          }

          const status = initialSixStateReviewStatus({
            directConfirm: governance.directConfirm
          });
          const reviewNote = governance.directConfirm
            ? governance.actorTrack === "custodian"
              ? "公共现金在任保管人经本人登录密码二次确认一步生效"
              : "财务主管经本人登录密码二次确认一步生效"
            : null;

          const record = await tx.companyPoolReceipt.create({
            data: {
              id: randomUUID(),
              code,
              status,
              revision: 1,
              openingTreatment: normalized.openingTreatment,
              anchorAsOfDate,
              accountId: account.id,
              scopeKey: account.scopeKey,
              accountKind,
              accountNameSnapshot,
              companyEntityId:
                accountKind === "company" ? account.companyEntityId : null,
              receiptCategory: normalized.receiptCategory,
              sourceLabel: normalized.sourceLabel,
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

          await this.audit.record(tx, {
            actorUserId: actorId,
            action:
              normalized.openingTreatment === "post_opening_add" &&
              governance.directConfirm
                ? "fund_account.company_pool_receipt.register"
                : governance.directConfirm
                  ? "fund_account.company_pool_receipt.create_direct_confirm"
                  : "fund_account.company_pool_receipt.submit",
            businessType: "company_pool_receipt",
            businessId: record.id,
            metadata: {
              code: record.code,
              status: record.status,
              openingTreatment: record.openingTreatment,
              anchorAsOfDate: record.anchorAsOfDate,
              accountId: account.id,
              scopeKey: account.scopeKey,
              receiptCategory: record.receiptCategory,
              sourceLabel: record.sourceLabel,
              payerName: record.payerName,
              amountCents: record.amountCents.toString(),
              receivedOn: record.receivedOn,
              evidenceFileId: record.evidenceFileId,
              directConfirm: governance.directConfirm
            }
          });

          if (registrationId) {
            await tx.$executeRaw`
              SET CONSTRAINTS public."FundAccountBalanceRegistration_company_pool_receipt",
                public."CompanyPoolReceipt_receipt_check" IMMEDIATE
            `;
          }

          if (record.status === "pending_review" && this.reviewNotifications) {
            noticeQueued = await this.reviewNotifications.queuePendingReview(
              tx,
              {
                reviewKind: "company_pool_receipt",
                businessId: record.id,
                revision: record.revision,
                actorUserId: actorId
              }
            );
          }

          return this.mutationView(record, registeredBalanceYuan);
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
    input: ConfirmCompanyPoolReceiptDto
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
          throw new ForbiddenException("只有财务主管可以复核确认待审的统筹资金入账单据");
        }
        await this.lockCompanyPoolReceiptRow(tx, id);
        const existing = await tx.companyPoolReceipt.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("统筹资金入账记录不存在");
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "confirm",
          "只有待财务主管复核状态的统筹资金入账记录可以复核确认"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再复核");
        }

        const now = new Date();
        let registrationId: string | null = null;
        let sourceBatchId: string | null = null;
        let anchorAsOfDate = existing.anchorAsOfDate;

        if (existing.openingTreatment === "post_opening_add") {
          if (existing.accountKind === "public_cash") {
            throw new ForbiddenException(
              "公共现金核对日后实收仅限在任综合部主管密码确认一步生效"
            );
          }
          const posted = await this.postBalanceAndPoolBatch(tx, {
            accountId: existing.accountId,
            accountKind: "company",
            actorId,
            code: existing.code,
            receiptCategory: existing.receiptCategory as CompanyPoolReceiptCategory,
            sourceLabel: existing.sourceLabel,
            payerName: existing.payerName,
            amountCents: existing.amountCents,
            receivedOn: existing.receivedOn,
            evidenceReference: existing.evidenceReference,
            expectedRegistrationId: input.expectedRegistrationId?.trim() || null,
            idempotencyKey: `company-pool-receipt-confirm:${existing.id}:rev:${existing.revision}`,
            payloadFingerprint: existing.payloadFingerprint,
            now
          });
          anchorAsOfDate = posted.anchorAsOfDate;
          registrationId = posted.registrationId;
          sourceBatchId = posted.sourceBatchId;
        }

        await tx.companyPoolReceipt.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            anchorAsOfDate,
            registrationId,
            sourceBatchId,
            confirmedAt: now,
            confirmedByUserId: actorId,
            reviewNote
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.company_pool_receipt.confirm",
          businessType: "company_pool_receipt",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            openingTreatment: existing.openingTreatment,
            registrationId,
            sourceBatchId,
            reviewNote
          }
        });

        if (registrationId) {
          await tx.$executeRaw`
            SET CONSTRAINTS public."FundAccountBalanceRegistration_company_pool_receipt",
              public."CompanyPoolReceipt_receipt_check" IMMEDIATE
          `;
        }

        const updated = await tx.companyPoolReceipt.findUniqueOrThrow({
          where: { id: existing.id },
          include: COMPANY_POOL_RECEIPT_DETAIL_INCLUDE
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
    input: ReturnCompanyPoolReceiptDto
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
          throw new ForbiddenException("只有财务主管可以退回待复核的统筹资金入账单据");
        }
        await this.lockCompanyPoolReceiptRow(tx, id);
        const existing = await tx.companyPoolReceipt.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("统筹资金入账记录不存在");
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "return",
          "只有待财务主管复核状态的统筹资金入账记录可以退回"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再处理");
        }

        await tx.companyPoolReceipt.update({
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
          action: "fund_account.company_pool_receipt.return",
          businessType: "company_pool_receipt",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            returnReason
          }
        });

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queueReturned(tx, {
            reviewKind: "company_pool_receipt",
            businessId: existing.id,
            revision: existing.revision,
            recipientUserId: existing.createdByUserId,
            actorUserId: actorId
          });
        }

        const updated = await tx.companyPoolReceipt.findUniqueOrThrow({
          where: { id: existing.id },
          include: COMPANY_POOL_RECEIPT_DETAIL_INCLUDE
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
    input: WithdrawCompanyPoolReceiptDto = {}
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的统筹资金入账记录编号");
    const withdrawReason = input.reason?.trim() || input.note?.trim() || null;

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        await this.lockCompanyPoolReceiptRow(tx, id);
        const existing = await tx.companyPoolReceipt.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("统筹资金入账记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException(
            "仅原制单人可以撤回待复核的统筹资金入账记录"
          );
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "withdraw",
          "只有待财务主管复核状态的统筹资金入账记录可以撤回"
        );
        if (
          input.expectedRevision !== undefined &&
          existing.revision !== input.expectedRevision
        ) {
          throw new ConflictException("单据版本已变化，请刷新后再处理");
        }

        await tx.companyPoolReceipt.update({
          where: { id: existing.id },
          data: {
            status: nextStatus
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.company_pool_receipt.withdraw",
          businessType: "company_pool_receipt",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            reason: withdrawReason
          }
        });

        const updated = await tx.companyPoolReceipt.findUniqueOrThrow({
          where: { id: existing.id },
          include: COMPANY_POOL_RECEIPT_DETAIL_INCLUDE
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
    input: UpdateCompanyPoolReceiptDraftDto
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的统筹资金入账记录编号");
    const normalized = this.normalizeResubmitInput(input);

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权编辑统筹资金入账草稿单据");
        }

        await this.lockCompanyPoolReceiptRow(tx, id);
        const existing = await tx.companyPoolReceipt.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("统筹资金入账记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException(
            "仅原制单人可以编辑草稿状态的统筹资金入账记录"
          );
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "edit_draft",
          "只有草稿状态的统筹资金入账记录允许保存草稿修改"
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
        if (!account) {
          throw rejectedPoolReceiptWithoutWrite("所选资金账户尚未完成期初登记");
        }
        if (account.kind === "company" && !account.company?.isActive) {
          throw new BadRequestException("所选公司资金账户已停用");
        }

        const accountKind = account.kind as "public_cash" | "company";
        const accountNameSnapshot =
          accountKind === "public_cash"
            ? "公共现金"
            : (account.company?.name ?? account.scopeKey);
        const openingTreatment =
          normalized.openingTreatment ??
          (existing.openingTreatment as FundReceiptOpeningTreatment);

        if (
          accountKind === "public_cash" &&
          openingTreatment === "post_opening_add"
        ) {
          throw new BadRequestException(
            "公共现金核对日后实收需由在任综合部主管新建一步确认，不支持草稿编辑"
          );
        }

        const current = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id, status: "confirmed" },
          orderBy: { version: "desc" }
        });
        if (!current) {
          throw rejectedPoolReceiptWithoutWrite("所选资金账户尚未完成期初登记");
        }

        validateReceiptOpeningDatePolicy({
          receivedOn: normalized.receivedOn,
          openingTreatment,
          anchorAsOfDate: current.asOfDate,
          currentBalanceKnown: current.balanceYuan !== null,
          receiptLabel: "统筹资金入账",
          onBalanceUnknownError: rejectedPoolReceiptWithoutWrite
        });

        if (normalized.evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: normalized.evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "统筹资金入账",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: {
              table: "CompanyPoolReceipt",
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
              openingTreatment,
              receiptCategory: normalized.receiptCategory,
              sourceLabel: normalized.sourceLabel,
              payerName: normalized.payerName,
              amountCents: normalized.amountCents.toString(),
              receivedOn: normalized.receivedOn,
              evidenceReference: normalized.evidenceReference,
              evidenceFileId: normalized.evidenceFileId,
              note: normalized.note
            })
          )
          .digest("hex");

        const isCustodian =
          accountKind === "public_cash" &&
          isActivePublicCashCustodian(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId
          );

        await tx.companyPoolReceipt.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            openingTreatment,
            anchorAsOfDate: current.asOfDate,
            accountId: account.id,
            scopeKey: account.scopeKey,
            accountKind,
            accountNameSnapshot,
            companyEntityId:
              accountKind === "company" ? account.companyEntityId : null,
            receiptCategory: normalized.receiptCategory,
            sourceLabel: normalized.sourceLabel,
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
          action: "fund_account.company_pool_receipt.update_draft",
          businessType: "company_pool_receipt",
          businessId: existing.id,
          metadata: { code: existing.code, revision: existing.revision }
        });

        const updated = await tx.companyPoolReceipt.findUniqueOrThrow({
          where: { id: existing.id },
          include: COMPANY_POOL_RECEIPT_DETAIL_INCLUDE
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
    input: ResubmitCompanyPoolReceiptDto
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的统筹资金入账记录编号");
    const normalized = this.normalizeResubmitInput(input);

    let noticeQueued = false;
    const result = await this.prisma.$transaction(
      async (tx) => {
        noticeQueued = false;
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权修改重提统筹资金入账单据");
        }

        await this.lockCompanyPoolReceiptRow(tx, id);
        const existing = await tx.companyPoolReceipt.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("统筹资金入账记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以修改重提统筹资金入账记录");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "resubmit",
          "只有草稿或已退回状态的统筹资金入账记录允许修改重提"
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
        if (!account) {
          throw rejectedPoolReceiptWithoutWrite("所选资金账户尚未完成期初登记");
        }
        if (account.kind === "company" && !account.company?.isActive) {
          throw new BadRequestException("所选公司资金账户已停用");
        }

        const accountKind = account.kind as "public_cash" | "company";
        const accountNameSnapshot =
          accountKind === "public_cash"
            ? "公共现金"
            : (account.company?.name ?? account.scopeKey);
        const openingTreatment = normalized.openingTreatment ?? (existing.openingTreatment as FundReceiptOpeningTreatment);

        if (accountKind === "public_cash" && openingTreatment === "post_opening_add") {
          throw new BadRequestException(
            "公共现金核对日后实收需由在任综合部主管新建一步确认，不支持退回重提"
          );
        }

        const current = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id, status: "confirmed" },
          orderBy: { version: "desc" }
        });
        if (!current) {
          throw rejectedPoolReceiptWithoutWrite("所选资金账户尚未完成期初登记");
        }

        validateReceiptOpeningDatePolicy({
          receivedOn: normalized.receivedOn,
          openingTreatment,
          anchorAsOfDate: current.asOfDate,
          currentBalanceKnown: current.balanceYuan !== null,
          receiptLabel: "统筹资金入账",
          onBalanceUnknownError: rejectedPoolReceiptWithoutWrite
        });

        if (normalized.evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: normalized.evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "统筹资金入账",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: {
              table: "CompanyPoolReceipt",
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
              openingTreatment,
              receiptCategory: normalized.receiptCategory,
              sourceLabel: normalized.sourceLabel,
              payerName: normalized.payerName,
              amountCents: normalized.amountCents.toString(),
              receivedOn: normalized.receivedOn,
              evidenceReference: normalized.evidenceReference,
              evidenceFileId: normalized.evidenceFileId,
              note: normalized.note
            })
          )
          .digest("hex");

        const isCustodian =
          accountKind === "public_cash" &&
          isActivePublicCashCustodian(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId
          );

        await tx.companyPoolReceipt.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            openingTreatment,
            anchorAsOfDate: current.asOfDate,
            revision: nextRevision,
            accountId: account.id,
            scopeKey: account.scopeKey,
            accountKind,
            accountNameSnapshot,
            companyEntityId:
              accountKind === "company" ? account.companyEntityId : null,
            receiptCategory: normalized.receiptCategory,
            sourceLabel: normalized.sourceLabel,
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
          action: "fund_account.company_pool_receipt.resubmit",
          businessType: "company_pool_receipt",
          businessId: existing.id,
          metadata: { code: existing.code, revision: nextRevision }
        });

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
            reviewKind: "company_pool_receipt",
            businessId: existing.id,
            revision: nextRevision,
            actorUserId: actorId
          });
        }

        const updated = await tx.companyPoolReceipt.findUniqueOrThrow({
          where: { id: existing.id },
          include: COMPANY_POOL_RECEIPT_DETAIL_INCLUDE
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
    input: CancelCompanyPoolReceiptDto = {}
  ) {
    const id = recordId.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的统筹资金入账记录编号");
    }

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权作废放弃统筹资金入账单据");
        }

        await this.lockCompanyPoolReceiptRow(tx, id);
        const existing = await tx.companyPoolReceipt.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("统筹资金入账记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以作废放弃统筹资金入账记录");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "cancel",
          "只有草稿或已退回状态的统筹资金入账记录可以作废放弃"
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

        await tx.companyPoolReceipt.update({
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
          action: "fund_account.company_pool_receipt.cancel",
          businessType: "company_pool_receipt",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            fromStatus: existing.status,
            revision: existing.revision,
            cancelReason
          }
        });

        const updated = await tx.companyPoolReceipt.findUniqueOrThrow({
          where: { id: existing.id },
          include: COMPANY_POOL_RECEIPT_DETAIL_INCLUDE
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
    input: ReverseCompanyPoolReceiptDto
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
      throw new BadRequestException("冲销作废必须输入本人登录密码二次确认");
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
          await this.lockCompanyPoolReceiptRow(tx, id);
          const existing = await tx.companyPoolReceipt.findUnique({
            where: { id },
            include: {
              account: {
                include: {
                  publicCashCustody: { select: { currentCustodianId: true } }
                }
              },
              registration: { select: { id: true, version: true } }
            }
          });
          if (!existing) throw new NotFoundException("统筹资金入账记录不存在");

          if (
            existing.status === "reversed" &&
            existing.reversalIdempotencyKey === idempotencyKey &&
            existing.reversedByUserId === actorId
          ) {
            const reg = existing.reversalRegistrationId
              ? await tx.fundAccountBalanceRegistration.findUnique({
                  where: { id: existing.reversalRegistrationId },
                  select: { balanceYuan: true }
                })
              : null;
            return this.mutationView(existing, reg?.balanceYuan ?? null);
          }
          if (existing.status !== "reversed" && onlyReplay) {
            throw new ConflictException(
              "统筹资金入账冲销状态已变化，请保留原提交凭据核对"
            );
          }
          const nextStatus = sixStateReviewStateAfterAction(
            existing.status,
            "reverse",
            (status) =>
              status === "reversed"
                ? "该笔统筹资金入账已冲销，无需重复操作"
                : "仅已生效统筹资金入账支持冲销作废"
          );

          const accountKind = existing.accountKind as "public_cash" | "company";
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
            receiptLabel: "统筹资金入账"
          });

          await this.auth.confirmPassword(actorId, confirmationPassword, tx);

          const now = new Date();
          let reversalRegistrationId: string | null = null;
          let registeredBalanceYuan: Prisma.Decimal | null = null;

          if (existing.openingTreatment === "post_opening_add") {
            if (!existing.registrationId || !existing.sourceBatchId) {
              throw rejectedPoolReceiptWithoutWrite(
                "缺少原始余额登记批次，无法执行冲销"
              );
            }
            await tx.registeredFundAccount.update({
              where: { id: existing.accountId },
              data: { writeRevision: { increment: 1 } }
            });

            const lockedCurrent =
              await tx.fundAccountBalanceRegistration.findFirst({
                where: { accountId: existing.accountId, status: "confirmed" },
                orderBy: { version: "desc" },
                include: { sources: true }
              });
            const latest = await tx.fundAccountBalanceRegistration.findFirst({
              where: { accountId: existing.accountId },
              orderBy: { version: "desc" },
              select: { version: true, status: true }
            });
            const pendingReview = latest?.status === "pending_review";
            if (pendingReview) {
              throw rejectedPoolReceiptWithoutWrite(
                "请先完成该账户的余额更正复核后再办理冲销"
              );
            }
            if (!lockedCurrent || lockedCurrent.balanceYuan === null) {
              throw rejectedPoolReceiptWithoutWrite(
                "账户余额待核对，暂不可办理冲销"
              );
            }
            if (
              expectedRegistrationId &&
              lockedCurrent.id !== expectedRegistrationId
            ) {
              throw rejectedPoolReceiptWithoutWrite(
                "账户余额登记版本已变化，请刷新后重新核对"
              );
            }

            const hasCorrection = await hasSubsequentConfirmedCorrection(
              tx,
              existing.accountId,
              existing.registration?.version ?? 0
            );
            if (hasCorrection) {
              throw rejectedPoolReceiptWithoutWrite(
                POST_OPENING_CORRECTION_BLOCKED_MESSAGE
              );
            }

            const [available, lineageBatches] = await Promise.all([
              availableRegisteredBalance(tx, lockedCurrent),
              tx.fundAccountSourceBatch.findMany({
                where: { registration: { accountId: existing.accountId } },
                select: { id: true, previousSourceBatchId: true }
              })
            ]);

            const expectedDebitYuan = centsToYuanDecimal(existing.amountCents);
            const evaluation = evaluatePostOpeningReceiptReversal({
              currentConfirmed: lockedCurrent,
              available,
              pendingReview: false,
              lineageBatches,
              originRegistrationVersion: existing.registration?.version ?? null,
              maxConfirmedCorrectionVersion: null,
              sourceBatchId: existing.sourceBatchId,
              expectedDebitYuan,
              receiptLabel: "统筹资金入账"
            });
            if (!evaluation.reversible || !evaluation.targetBatchId) {
              throw rejectedPoolReceiptWithoutWrite(
                evaluation.blockedReason ??
                  "该笔统筹资金入账批次已被付款或转款占用，不能直接冲销"
              );
            }

            const nextBalanceYuan = lockedCurrent.balanceYuan
              .minus(expectedDebitYuan)
              .toFixed(4);
            const reversalReg = await tx.fundAccountBalanceRegistration.create({
              data: {
                accountId: existing.accountId,
                previousRegistrationId: lockedCurrent.id,
                version: latest!.version + 1,
                kind: "company_pool_receipt_reversal",
                status: "confirmed",
                balanceYuan: nextBalanceYuan,
                coveredExecutionIds: lockedCurrent.coveredExecutionIds,
                asOfDate: lockedCurrent.asOfDate,
                evidenceReference: existing.evidenceReference,
                reconciliationNote: `统筹资金入账冲销（${existing.code}）：${reason}`,
                reason: `统筹资金入账冲销（${existing.code}）`,
                idempotencyKey: `company-pool-receipt-reversal:${idempotencyKey}`,
                payloadFingerprint: fingerprint,
                createdByUserId: actorId,
                confirmedByUserId: actorId,
                confirmedAt: now
              }
            });

            await tx.fundAccountSourceBatch.createMany({
              data: lockedCurrent.sources.map((source) => ({
                registrationId: reversalReg.id,
                lineNo: source.lineNo,
                previousSourceBatchId: source.id,
                amountYuan:
                  source.id === evaluation.targetBatchId
                    ? source.amountYuan.minus(expectedDebitYuan).toFixed(4)
                    : source.amountYuan,
                sourceStatus: source.sourceStatus,
                sourceName: source.sourceName,
                projectStatus: source.projectStatus,
                projectId: source.projectId
              }))
            });

            reversalRegistrationId = reversalReg.id;
            registeredBalanceYuan = reversalReg.balanceYuan;
          }

          const updated = await tx.companyPoolReceipt.update({
            where: { id: existing.id },
            data: {
              status: nextStatus,
              reversedAt: now,
              reversedByUserId: actorId,
              reversalReason: reason,
              reversalRegistrationId,
              reversalIdempotencyKey: idempotencyKey
            }
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "fund_account.company_pool_receipt.reverse",
            businessType: "company_pool_receipt",
            businessId: existing.id,
            metadata: {
              code: existing.code,
              accountId: existing.accountId,
              openingTreatment: existing.openingTreatment,
              amountCents: existing.amountCents.toString(),
              reversalRegistrationId,
              reason
            }
          });

          if (reversalRegistrationId) {
            await tx.$executeRaw`
              SET CONSTRAINTS public."FundAccountBalanceRegistration_company_pool_receipt_reversal",
                public."CompanyPoolReceipt_reversal_check" IMMEDIATE
            `;
          }

          return this.mutationView(updated, registeredBalanceYuan);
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
        return await run(true);
      }
      throw error;
    }
  }

  private async postBalanceAndPoolBatch(
    tx: Tx,
    params: {
      accountId: string;
      accountKind: "public_cash" | "company";
      actorId: string;
      code: string;
      receiptCategory: CompanyPoolReceiptCategory;
      sourceLabel: string;
      payerName: string;
      amountCents: bigint;
      receivedOn: string;
      evidenceReference: string;
      expectedRegistrationId: string | null;
      idempotencyKey: string;
      payloadFingerprint: string;
      now: Date;
    }
  ) {
    await tx.registeredFundAccount.update({
      where: { id: params.accountId },
      data: { writeRevision: { increment: 1 } }
    });
    if (params.accountKind === "public_cash") {
      await assertPublicCashCustodian(tx, params.accountId, params.actorId);
    }

    const lockedCurrent = await tx.fundAccountBalanceRegistration.findFirst({
      where: { accountId: params.accountId, status: "confirmed" },
      orderBy: { version: "desc" },
      include: { sources: true }
    });
    const latest = await tx.fundAccountBalanceRegistration.findFirst({
      where: { accountId: params.accountId },
      orderBy: { version: "desc" },
      select: { version: true, status: true }
    });
    if (latest?.status === "pending_review") {
      throw rejectedPoolReceiptWithoutWrite("请先完成该账户的余额更正复核");
    }
    if (!lockedCurrent || lockedCurrent.balanceYuan === null) {
      throw rejectedPoolReceiptWithoutWrite(
        "账户余额待核对，请先登记或确认余额后再办理核对后实收统筹资金入账"
      );
    }
    if (
      params.expectedRegistrationId &&
      lockedCurrent.id !== params.expectedRegistrationId
    ) {
      throw rejectedPoolReceiptWithoutWrite(
        "账户余额登记版本已变化，请刷新后重新核对"
      );
    }

    validateReceiptOpeningDatePolicy({
      receivedOn: params.receivedOn,
      openingTreatment: "post_opening_add",
      anchorAsOfDate: lockedCurrent.asOfDate,
      currentBalanceKnown: true,
      receiptLabel: "统筹资金入账",
      onBalanceUnknownError: rejectedPoolReceiptWithoutWrite
    });

    const amountYuanText = centsToYuanText(params.amountCents);
    let nextBalanceYuan: string;
    try {
      nextBalanceYuan = sumBusinessAmounts([
        lockedCurrent.balanceYuan.toFixed(4),
        amountYuanText
      ])!;
    } catch {
      throw rejectedPoolReceiptWithoutWrite(
        "到账后登记余额超过可保存范围，请先核对账户"
      );
    }

    const categoryLabel = companyPoolReceiptCategoryLabel(
      params.receiptCategory
    );
    const sourceName = buildSourceBatchLabel(
      params.receiptCategory,
      params.sourceLabel,
      params.payerName
    );
    const registration = await tx.fundAccountBalanceRegistration.create({
      data: {
        accountId: params.accountId,
        previousRegistrationId: lockedCurrent.id,
        version: latest!.version + 1,
        kind: "company_pool_receipt",
        status: "confirmed",
        balanceYuan: nextBalanceYuan,
        coveredExecutionIds: lockedCurrent.coveredExecutionIds,
        asOfDate: lockedCurrent.asOfDate,
        evidenceReference: params.evidenceReference,
        reconciliationNote: `统筹资金入账（${params.code}，${categoryLabel}·${params.sourceLabel}）`,
        reason: `统筹资金入账（${params.code}）`,
        idempotencyKey: params.idempotencyKey,
        payloadFingerprint: params.payloadFingerprint,
        createdByUserId: params.actorId,
        confirmedByUserId: params.actorId,
        confirmedAt: params.now
      }
    });

    const nextLineNo =
      Math.max(0, ...lockedCurrent.sources.map((s) => s.lineNo)) + 1;
    // Key accounting invariant: company pool funds always land as projectStatus='pending', projectId=null
    // so they are immediately available across all contract payments, expenses, and spot procurements.
    const newSourceBatch = await tx.fundAccountSourceBatch.create({
      data: {
        registrationId: registration.id,
        lineNo: nextLineNo,
        amountYuan: amountYuanText,
        sourceStatus: "known",
        sourceName,
        projectStatus: "pending",
        projectId: null,
        previousSourceBatchId: null
      }
    });

    if (lockedCurrent.sources.length) {
      await tx.fundAccountSourceBatch.createMany({
        data: lockedCurrent.sources.map((source) => ({
          registrationId: registration.id,
          lineNo: source.lineNo,
          previousSourceBatchId: source.id,
          amountYuan: source.amountYuan,
          sourceStatus: source.sourceStatus,
          sourceName: source.sourceName,
          projectStatus: source.projectStatus,
          projectId: source.projectId
        }))
      });
    }

    return {
      anchorAsOfDate: lockedCurrent.asOfDate,
      registrationId: registration.id,
      sourceBatchId: newSourceBatch.id,
      balanceYuan: registration.balanceYuan
    };
  }

  private async loadAccountReversalContexts(
    tx: Tx,
    accountIds: string[],
    actorId: string,
    roles: readonly RoleKey[]
  ): Promise<Map<string, AccountReversalContext>> {
    const result = new Map<string, AccountReversalContext>();
    if (!accountIds.length) return result;

    const accounts = await tx.registeredFundAccount.findMany({
      where: { id: { in: accountIds } },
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
        const [pendingCount, latestCorrection, lineageBatches] =
          await Promise.all([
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
            })
          ]);
        const available = currentConfirmed
          ? await availableRegisteredBalance(tx, currentConfirmed)
          : null;
        const kind = account.kind as "public_cash" | "company";
        result.set(account.id, {
          accountId: account.id,
          kind,
          isCustodian:
            kind === "public_cash" &&
            isActivePublicCashCustodian(
              roles,
              account.publicCashCustody?.currentCustodianId,
              actorId
            ),
          currentConfirmed,
          available,
          pendingReview: pendingCount > 0,
          maxConfirmedCorrectionVersion: latestCorrection?.version ?? null,
          lineageBatches
        });
      })
    );

    return result;
  }

  private async lockCompanyPoolReceiptRow(tx: Tx, id: string): Promise<void> {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM public."CompanyPoolReceipt" WHERE id = ${id} FOR UPDATE
      `);
    }
  }

  private formatRowView(
    row: PoolReceiptRowWithRelations,
    actorId: string,
    roles: readonly RoleKey[],
    context?: AccountReversalContext
  ) {
    const status = row.status as CompanyPoolReceiptStatus;
    const openingTreatment = row.openingTreatment as FundReceiptOpeningTreatment;
    const accountKind = row.accountKind as "public_cash" | "company";
    const isFinanceDirector = roles.includes("finance_director");
    const isCreator = row.createdByUserId === actorId;
    const isCustodian = context?.isCustodian ?? false;
    const hasReverseRole = canActorReverseReceipt({
      accountKind,
      roles,
      isCustodian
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
          ? "公共现金统筹资金入账仅允许当前在任保管人（综合部主管）或财务主管冲销作废"
          : "公司资金账户统筹资金入账仅允许财务主管冲销作废";
    } else if (openingTreatment === "included_in_opening") {
      reversible = true;
    } else if (context) {
      const evaluation = evaluatePostOpeningReceiptReversal({
        currentConfirmed: context.currentConfirmed,
        available: context.available,
        pendingReview: context.pendingReview,
        lineageBatches: context.lineageBatches,
        originRegistrationVersion: row.registration?.version ?? null,
        maxConfirmedCorrectionVersion: context.maxConfirmedCorrectionVersion,
        sourceBatchId: row.sourceBatchId,
        expectedDebitYuan: centsToYuanDecimal(row.amountCents),
        receiptLabel: "统筹资金入账"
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
      revision: row.revision,
      openingTreatment,
      openingTreatmentLabel:
        FUND_RECEIPT_OPENING_TREATMENT_LABELS[openingTreatment] ??
        openingTreatment,
      anchorAsOfDate: row.anchorAsOfDate,
      accountId: row.accountId,
      scopeKey: row.scopeKey,
      accountKind,
      accountName: row.accountNameSnapshot,
      companyEntityId: row.companyEntityId,
      receiptCategory: row.receiptCategory as CompanyPoolReceiptCategory,
      receiptCategoryLabel: companyPoolReceiptCategoryLabel(row.receiptCategory),
      sourceLabel: row.sourceLabel,
      payerName: row.payerName,
      amountCents: row.amountCents.toString(),
      amountYuan: centsToYuanText(row.amountCents),
      receivedOn: row.receivedOn,
      evidenceReference: row.evidenceReference,
      evidenceFile: row.evidenceFile,
      note: row.note,
      registrationId: row.registrationId,
      sourceBatchId: row.sourceBatchId,
      currentAccountRegistrationId: context?.currentConfirmed?.id ?? null,
      createdByUserId: row.createdByUserId,
      createdByName: row.createdBy.name,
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

  private normalizeCommonFields(input: {
    scopeKey: string;
    receiptCategory: CompanyPoolReceiptCategory;
    sourceLabel: string;
    payerName: string;
    amountYuan: string;
    receivedOn: string;
    evidenceReference: string;
    evidenceFileId?: string | null;
    note?: string | null;
  }) {
    const scopeKey = input.scopeKey?.trim();
    const sourceLabel = input.sourceLabel?.trim();
    const payerName = input.payerName?.trim();
    const evidenceReference = input.evidenceReference?.trim();
    if (!scopeKey) throw new BadRequestException("请选择入账资金账户");
    if (!sourceLabel) throw new BadRequestException("请填写老项目名称或资金说明");
    if (!payerName) throw new BadRequestException("请填写付款方名称");
    if (!evidenceReference) {
      throw new BadRequestException("请填写实际到账核对文字依据");
    }
    try {
      requiredPastChinaDate(input.receivedOn, "实际到账日期");
    } catch {
      throw new BadRequestException(
        "实际到账日期请填写真实且不晚于北京时间今天的日期"
      );
    }
    const amountCents = parseYuanToCents(input.amountYuan, "入账金额");
    return {
      scopeKey,
      receiptCategory: input.receiptCategory,
      sourceLabel,
      payerName,
      amountCents,
      receivedOn: input.receivedOn,
      evidenceReference,
      evidenceFileId: input.evidenceFileId?.trim() || null,
      note: input.note?.trim() || null
    };
  }

  private normalizeRegisterInput(input: RegisterCompanyPoolReceiptDto) {
    const idempotencyKey = input.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new BadRequestException("请保留原提交凭据后重试");
    }
    return {
      expectedRegistrationId: input.expectedRegistrationId?.trim() || null,
      openingTreatment: input.openingTreatment,
      idempotencyKey,
      ...this.normalizeCommonFields(input)
    };
  }

  private normalizeResubmitInput(input: ResubmitCompanyPoolReceiptDto) {
    return {
      openingTreatment: input.openingTreatment,
      ...this.normalizeCommonFields(input)
    };
  }

  private mutationView(
    record: {
      id: string;
      code: string;
      status: string;
      openingTreatment: string;
      anchorAsOfDate: string;
      revision: number;
      registrationId: string | null;
      sourceBatchId: string | null;
      amountCents: bigint;
      idempotencyKey: string;
    },
    balanceYuan: Prisma.Decimal | null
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
      amountYuan: centsToYuanText(record.amountCents),
      registeredBalanceYuan: balanceYuan ? balanceYuan.toFixed(4) : null
    };
  }

  private async nextCode(tx: Tx, receivedOn: string): Promise<string> {
    const dayTag =
      receivedOn.replaceAll("-", "") || chinaDateOnly().replaceAll("-", "");
    const prefix = `TCRZ-${dayTag}-`;
    return nextDailySequentialCode(tx.companyPoolReceipt, prefix);
  }

  private activeRoles(tx: Tx, actorId: string) {
    return this.roles
      .resolveActiveRoleScopesInTransaction(tx, actorId)
      .catch(() => {
        throw new ForbiddenException("当前账号缺少有效公司级岗位");
      });
  }
}
