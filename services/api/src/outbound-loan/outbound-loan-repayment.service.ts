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
  type OutboundLoanFundingChannel,
  type OutboundLoanRollingLedger,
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
import { FundReceiptReviewNotificationService } from "../fund-account/fund-receipt-review-notification.service";
import {
  assertFundVoucherFileBindable,
  resolvePublicCashCustodianFlag
} from "../fund-account/fund-receipt-opening-policy";
import {
  evaluatePostOpeningReceiptReversal,
  type AvailableBalanceSnapshot,
  type ConfirmedRegistrationSnapshot,
  type LineageBatchEdge
} from "../fund-account/fund-source-batch-occupancy";
import {
  availableRegisteredBalance,
  RegisteredBalanceDecimal
} from "../payment/registered-payment-funding";
import {
  OUTBOUND_LOAN_ADD_TREATMENT_LABELS,
  OUTBOUND_LOAN_CHANNEL_LABELS,
  OUTBOUND_LOAN_DUAL_TRACK_STATUS_LABELS,
  OUTBOUND_LOAN_LEDGER_READ_ROLES,
  OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES,
  OUTBOUND_LOAN_REVERSE_ROLES,
  allowedOutboundLoanExternalChannel,
  allowedOutboundLoanRepaymentOptionsForAccount,
  assertOutboundLoanReversalAuthority,
  canActorReverseOutboundLoanRecord,
  normalizeBorrowerSelectionInput,
  normalizePositiveOutboundLoanAmountYuan,
  normalizeThirdPartyPayerFields,
  resolveOutboundLoanRepaymentConfirmGovernance,
  resolveOutboundLoanRepaymentCreateGovernance,
  validateOutboundLoanRepaymentChannelAndDatePolicy
} from "./outbound-loan-policy";
import {
  acquireContributorLock,
  acquireContributorLocksInOrder,
  loadAllOutboundLoanRollingData,
  loadBorrowerAutocompleteSuggestions,
  loadSingleOutboundLoanRollingSnapshot,
  lockFundAccountsInOrder,
  resolveBorrowerIdentity
} from "./outbound-loan-rolling-ledger";
import type {
  BorrowerRepaymentPreviewQueryDto,
  CancelOutboundLoanRepaymentDto,
  ConfirmOutboundLoanRepaymentDto,
  CreateOutboundLoanRepaymentDto,
  ListOutboundLoanRepaymentsQueryDto,
  OutboundLoanAddOpeningTreatment,
  ResubmitOutboundLoanRepaymentDto,
  ReturnOutboundLoanRepaymentDto,
  ReverseOutboundLoanRepaymentDto,
  SaveOutboundLoanRepaymentDraftDto,
  WithdrawOutboundLoanRepaymentDto
} from "./outbound-loan.dto";

type Tx = Prisma.TransactionClient;

const REPAYMENT_BUSINESS_TYPE = "outbound_loan_repayment";

const REPAYMENT_DETAIL_INCLUDE = {
  borrowerBusinessParty: { select: { id: true, name: true } },
  borrowerUser: { select: { id: true, name: true, phone: true } },
  project: { select: { id: true, name: true } },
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
  companyEntity: { select: { id: true, name: true } },
  evidenceFile: {
    select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
  },
  registration: {
    select: { id: true, version: true, kind: true, balanceYuan: true, asOfDate: true }
  },
  reversalRegistration: {
    select: { id: true, version: true, kind: true, balanceYuan: true, asOfDate: true }
  },
  sourceBatch: {
    select: {
      id: true,
      lineNo: true,
      amountYuan: true,
      sourceStatus: true,
      sourceName: true,
      projectStatus: true,
      projectId: true
    }
  },
  createdBy: { select: { id: true, name: true } },
  confirmedBy: { select: { id: true, name: true } },
  returnedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  reversedBy: { select: { id: true, name: true } }
} satisfies Prisma.OutboundLoanRepaymentInclude;

type RepaymentWithDetail = Prisma.OutboundLoanRepaymentGetPayload<{
  include: typeof REPAYMENT_DETAIL_INCLUDE;
}>;

type RegistrationWithSources = Prisma.FundAccountBalanceRegistrationGetPayload<{
  include: { sources: true };
}>;

interface RepaymentAccountReversalContext {
  currentConfirmed: ConfirmedRegistrationSnapshot | null;
  available: AvailableBalanceSnapshot | null;
  pendingReview: boolean;
  maxConfirmedCorrectionVersion: number | null;
  lineageBatches: LineageBatchEdge[];
  isCustodian: boolean;
}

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
  return trimmed || null;
}

function buildRepaymentSourceBatchName(params: {
  borrowerName: string;
  thirdPartyPayerEnabled: boolean;
  actualPayerName: string | null;
}): string {
  if (params.thirdPartyPayerEnabled && params.actualPayerName) {
    return `对外出借收回本金 · ${params.borrowerName}（第三方代还：${params.actualPayerName}）`;
  }
  return `对外出借收回本金 · ${params.borrowerName}`;
}

@Injectable()
export class OutboundLoanRepaymentService {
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
      if (!roles.some((role) => OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权登记或复核对外出借收回本金");
      }

      const [
        projects,
        constructionEnterprises,
        employees,
        existingBorrowers,
        persistedAccounts,
        rollingData
      ] = await Promise.all([
        tx.project.findMany({
          where: { isActive: true },
          select: { id: true, name: true, code: true },
          orderBy: { name: "asc" }
        }),
        tx.businessParty.findMany({
          where: { type: "organization", status: "active" },
          select: { id: true, name: true },
          orderBy: { name: "asc" }
        }),
        tx.user.findMany({
          where: { isActive: true },
          select: { id: true, name: true, phone: true },
          orderBy: { name: "asc" }
        }),
        loadBorrowerAutocompleteSuggestions(tx),
        tx.registeredFundAccount.findMany({
          include: {
            company: { select: { id: true, name: true, isActive: true } },
            publicCashCustody: { select: { currentCustodianId: true } },
            registrations: {
              orderBy: { version: "desc" },
              take: 10,
              include: { sources: { orderBy: { lineNo: "asc" } } }
            }
          }
        }),
        loadAllOutboundLoanRollingData(tx)
      ]);

      const accounts = [];
      for (const account of persistedAccounts) {
        if (account.kind === "company" && !account.company?.isActive) continue;
        const latestConfirmed =
          account.registrations.find((row) => row.status === "confirmed") ?? null;
        if (!latestConfirmed) continue;
        const hasPendingCorrection = account.registrations.some(
          (row) => row.status === "pending_review" && row.kind === "correction"
        );
        const accountKind = account.kind as "public_cash" | "company";
        const isCustodian =
          accountKind === "public_cash" &&
          resolvePublicCashCustodianFlag(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId,
            false
          );
        const governance = allowedOutboundLoanRepaymentOptionsForAccount({
          accountKind,
          roles,
          isCustodian,
          currentBalanceKnown: latestConfirmed.balanceYuan !== null,
          hasPendingCorrection
        });
        if (!governance.allowedOpeningTreatments.length) continue;

        accounts.push({
          accountId: account.id,
          scopeKey: account.scopeKey,
          kind: accountKind,
          name:
            accountKind === "public_cash"
              ? "公共现金"
              : (account.company?.name ?? account.scopeKey),
          companyEntityId: account.companyEntityId,
          currentRegistrationId: latestConfirmed.id,
          asOfDate: latestConfirmed.asOfDate,
          balanceYuan: latestConfirmed.balanceYuan?.toFixed(4) ?? null,
          hasPendingCorrection,
          isCustodian,
          ...governance
        });
      }

      accounts.sort((a, b) =>
        a.kind === "public_cash"
          ? -1
          : b.kind === "public_cash"
            ? 1
            : a.name.localeCompare(b.name, "zh")
      );

      const borrowerSummaries = [...rollingData.ledgersByCounterpartyKey.values()].map(
        (ledger) => {
          const meta = rollingData.metaByCounterpartyKey.get(ledger.counterpartyKey);
          const parsed = parseOutboundLoanCounterpartyKey(ledger.counterpartyKey);
          const fallbackName =
            parsed.borrowerKind === "person" || parsed.borrowerKind === "other"
              ? parsed.value
              : ledger.counterpartyKey;
          return {
            borrowerKind: meta?.borrowerKind ?? parsed.borrowerKind,
            borrowerName: meta?.borrowerName ?? fallbackName,
            borrowerBusinessPartyId: meta?.borrowerBusinessPartyId ?? null,
            borrowerUserId: meta?.borrowerUserId ?? null,
            ...ledger.summary
          };
        }
      );

      return {
        projects,
        constructionEnterprises,
        employees,
        existingBorrowers,
        accounts,
        externalChannel: allowedOutboundLoanExternalChannel(roles),
        borrowerSummaries
      };
    });
  }

  async borrowerPreview(actorId: string, query: BorrowerRepaymentPreviewQueryDto) {
    const counterpartyKey = requiredTrimmedText(query.counterpartyKey, "请提供有效的借款人归集标识");
    try {
      parseOutboundLoanCounterpartyKey(counterpartyKey);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "借款人归集标识格式不正确"
      );
    }

    let proposedRepaymentAmountYuan: string | null = null;
    if (query.amountYuan !== undefined && query.amountYuan.trim() !== "") {
      proposedRepaymentAmountYuan = normalizePositiveOutboundLoanAmountYuan(
        query.amountYuan,
        "预计收回金额"
      );
    }

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看对外出借借款人滚动台账");
      }

      const snapshot = await loadSingleOutboundLoanRollingSnapshot(tx, counterpartyKey, {
        excludeRepaymentId: query.excludeRepaymentId?.trim() || null,
        proposedRepaymentAmountYuan
      });

      return {
        counterpartyKey,
        borrower: snapshot.meta,
        ledger: snapshot.ledger,
        preview: snapshot.preview,
        overdueSummary: snapshot.overdueSummary
      };
    });
  }

  async uploadEvidenceFile(
    actorId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的收回本金回单文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("只有综合部主管、出纳或财务主管可以上传收回本金凭证");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async list(actorId: string, query: ListOutboundLoanRepaymentsQueryDto) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看对外出借收回本金记录");
      }

      const includeReversed = query.includeReversed !== "false";
      const statusFilter: Prisma.OutboundLoanRepaymentWhereInput = query.status
        ? query.status === "reversed" && !includeReversed
          ? { status: { in: [] } }
          : { status: query.status }
        : includeReversed
          ? {}
          : { status: { not: "reversed" } };

      const keyword = query.keyword?.trim();
      const where: Prisma.OutboundLoanRepaymentWhereInput = {
        ...statusFilter,
        ...(query.receiptChannel ? { receiptChannel: query.receiptChannel } : {}),
        ...(query.openingTreatment ? { openingTreatment: query.openingTreatment } : {}),
        ...(query.scopeKey?.trim() ? { scopeKey: query.scopeKey.trim() } : {}),
        ...(query.counterpartyKey?.trim() ? { counterpartyKey: query.counterpartyKey.trim() } : {}),
        ...(keyword
          ? {
              OR: [
                { code: { contains: keyword, mode: "insensitive" } },
                { borrowerNameSnapshot: { contains: keyword, mode: "insensitive" } },
                { actualPayerName: { contains: keyword, mode: "insensitive" } },
                { evidenceReference: { contains: keyword, mode: "insensitive" } },
                { externalChannelLabel: { contains: keyword, mode: "insensitive" } }
              ]
            }
          : {})
      };

      const rawRows = await tx.outboundLoanRepayment.findMany({
        where: withDraftOwnerOnlyWhere(
          where as Record<string, unknown>,
          actorId,
          { ownerFields: ["createdByUserId"] }
        ) as Prisma.OutboundLoanRepaymentWhereInput,
        include: REPAYMENT_DETAIL_INCLUDE,
        orderBy: [{ createdAt: "desc" }]
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      });

      const accountIds = [...new Set(rows.flatMap((row) => (row.accountId ? [row.accountId] : [])))];
      const [contextsByAccountId, rollingData] = await Promise.all([
        this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
        loadAllOutboundLoanRollingData(tx)
      ]);

      return {
        items: rows.map((row) =>
          this.formatRowView(
            row,
            actorId,
            roles,
            row.accountId ? contextsByAccountId.get(row.accountId) : undefined,
            rollingData.ledgersByCounterpartyKey.get(row.counterpartyKey)
          )
        ),
        readOnly: !roles.some((role) => OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES.includes(role))
      };
    });
  }

  async detail(actorId: string, recordId: string) {
    const id = requiredTrimmedText(recordId, "请提供有效的收回本金单据编号");
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看对外出借收回本金详情");
      }

      const row = await tx.outboundLoanRepayment.findUnique({
        where: { id },
        include: REPAYMENT_DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("对外出借收回本金记录不存在");
      if (
        !canReadDraftRecord({
          status: row.status,
          actorUserId: actorId,
          ownerUserIds: [row.createdByUserId]
        })
      ) {
        throw new ForbiddenException("当前账号无权查看他人收回本金草稿");
      }

      const [contextsByAccountId, snapshot] = await Promise.all([
        row.accountId
          ? this.loadAccountReversalContexts(tx, [row.accountId], actorId, roles)
          : Promise.resolve(new Map()),
        loadSingleOutboundLoanRollingSnapshot(tx, row.counterpartyKey)
      ]);

      return this.formatRowView(
        row,
        actorId,
        roles,
        row.accountId ? contextsByAccountId.get(row.accountId) : undefined,
        snapshot.ledger
      );
    });
  }

  async create(actorId: string, input: CreateOutboundLoanRepaymentDto) {
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少收款幂等凭据");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "收回金额");
    const evidenceReference = requiredTrimmedText(input.evidenceReference, "请填写核对文字依据");
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const note = optionalTrimmedText(input.note);
    const projectId = optionalTrimmedText(input.projectId);
    const scopeKey = optionalTrimmedText(input.scopeKey);
    const externalChannelLabel = optionalTrimmedText(input.externalChannelLabel);
    const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);

    const borrowerInput = normalizeBorrowerSelectionInput({
      borrowerKind: input.borrowerKind,
      borrowerBusinessPartyId: input.borrowerBusinessPartyId,
      borrowerUserId: input.borrowerUserId,
      borrowerName: input.borrowerName
    });
    const thirdPartyPayer = normalizeThirdPartyPayerFields({
      thirdPartyPayerEnabled: Boolean(input.thirdPartyPayerEnabled),
      actualPayerName: input.actualPayerName,
      thirdPartyPayerBasis: input.thirdPartyPayerBasis
    });

    const payloadFingerprint = sha256Hex({
      borrowerInput,
      projectId,
      amountYuan,
      receivedOn: input.receivedOn,
      receiptChannel: input.receiptChannel,
      openingTreatment: input.openingTreatment,
      scopeKey,
      externalChannelLabel,
      expectedRegistrationId,
      thirdPartyPayer,
      evidenceReference,
      evidenceFileId,
      note
    });

    let noticeQueued = false;
    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          noticeQueued = false;
          const replay = await tx.outboundLoanRepayment.findUnique({
            where: { idempotencyKey },
            include: REPAYMENT_DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.createdByUserId !== actorId ||
              replay.payloadFingerprint !== payloadFingerprint
            ) {
              throw new ConflictException("同一提交凭据不能用于不同的收回本金登记请求");
            }
            const roles = await this.activeRoles(tx, actorId);
            const [contexts, snapshot] = await Promise.all([
              replay.accountId
                ? this.loadAccountReversalContexts(tx, [replay.accountId], actorId, roles)
                : Promise.resolve(new Map()),
              loadSingleOutboundLoanRollingSnapshot(tx, replay.counterpartyKey)
            ]);
            return this.formatRowView(
              replay,
              actorId,
              roles,
              replay.accountId ? contexts.get(replay.accountId) : undefined,
              snapshot.ledger
            );
          }
          if (onlyReplay) {
            throw new ConflictException("收回本金登记状态未确认，请刷新页面核实");
          }

          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES.includes(role))) {
            throw new ForbiddenException("当前账号无权登记对外出借收回本金");
          }

          let projectNameSnapshot: string | null = null;
          if (projectId) {
            const project = await tx.project.findFirst({
              where: { id: projectId, isActive: true },
              select: { id: true, name: true }
            });
            if (!project) {
              throw new BadRequestException("所选关联项目不存在或已停用");
            }
            projectNameSnapshot = project.name;
          }

          const borrower = await resolveBorrowerIdentity(tx, borrowerInput);

          // Fixed lock order #1: lock counterpartyKey
          await acquireContributorLock(tx, borrower.counterpartyKey);

          let account: {
            id: string;
            scopeKey: string;
            kind: "public_cash" | "company";
            companyEntityId: string | null;
            company: { id: string; isActive: boolean; name: string } | null;
            publicCashCustody: { currentCustodianId: string } | null;
          } | null = null;

          if (input.receiptChannel !== "external_channel") {
            if (!scopeKey) {
              throw new BadRequestException("请选择实际收款的系统资金账户");
            }
            const found = await tx.registeredFundAccount.findUnique({
              where: { scopeKey },
              include: {
                company: { select: { id: true, isActive: true, name: true } },
                publicCashCustody: { select: { currentCustodianId: true } }
              }
            });
            if (!found || (found.kind === "company" && !found.company?.isActive)) {
              throw new ConflictException("所选系统资金账户不存在或已停用");
            }
            // Fixed lock order #3: lock RegisteredFundAccount
            await lockFundAccountsInOrder(tx, [found.id]);
            account = {
              id: found.id,
              scopeKey: found.scopeKey,
              kind: found.kind as "public_cash" | "company",
              companyEntityId: found.companyEntityId,
              company: found.company,
              publicCashCustody: found.publicCashCustody
            };
          }

          const isCustodian =
            account?.kind === "public_cash" &&
            resolvePublicCashCustodianFlag(
              roles,
              account.publicCashCustody?.currentCustodianId,
              actorId,
              false
            );

          const governance = resolveOutboundLoanRepaymentCreateGovernance({
            receiptChannel: input.receiptChannel,
            openingTreatment: input.openingTreatment,
            roles,
            isCustodian
          });

          if (governance.requiresPassword) {
            if (!input.confirmationPassword?.trim()) {
              throw new BadRequestException("直接确认生效必须输入本人当前密码二次确认");
            }
            await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);
          }

          let currentRegistration: RegistrationWithSources | null = null;
          let latestVersion = 0;

          if (account) {
            const snapshot = await this.loadAccountSnapshot(tx, account.id);
            currentRegistration = snapshot.current;
            latestVersion = snapshot.latestVersion;

            validateOutboundLoanRepaymentChannelAndDatePolicy({
              receiptChannel: input.receiptChannel,
              openingTreatment: input.openingTreatment,
              receivedOn: input.receivedOn,
              scopeKey,
              externalChannelLabel,
              expectedRegistrationId,
              systemAccountKind: account.kind,
              anchorAsOfDate: currentRegistration?.asOfDate ?? null,
              currentBalanceKnown: currentRegistration?.balanceYuan != null,
              hasPendingCorrection: snapshot.hasPendingCorrection
            });

            if (governance.directConfirm && input.openingTreatment === "post_opening_add") {
              if (!expectedRegistrationId) {
                throw new BadRequestException("核对后实收加余额必须核对最新余额登记版本");
              }
              if (!currentRegistration || currentRegistration.id !== expectedRegistrationId) {
                throw new ConflictException("所选资金账户余额登记版本已变化，请刷新后重试");
              }
            }
          } else {
            validateOutboundLoanRepaymentChannelAndDatePolicy({
              receiptChannel: input.receiptChannel,
              openingTreatment: input.openingTreatment,
              receivedOn: input.receivedOn,
              scopeKey,
              externalChannelLabel,
              expectedRegistrationId
            });
          }

          if (evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "对外出借收回本金"
            });
          }

          const recordId = randomUUID();
          const now = new Date();
          const code = await nextDailySequentialCode(
            tx.outboundLoanRepayment,
            `CJHK${chinaDateOnly(now).replaceAll("-", "")}-`,
            3
          );
          const accountNameSnapshot = account
            ? account.kind === "public_cash"
              ? "公共现金"
              : (account.company?.name ?? account.scopeKey)
            : null;
          const custodianUserId =
            account?.kind === "public_cash" && governance.actorTrack === "custodian"
              ? actorId
              : null;

          let registrationId: string | null = null;
          let sourceBatchId: string | null = null;

          if (governance.directConfirm && input.openingTreatment === "post_opening_add") {
            const added = await this.createPostOpeningAddRegistration(tx, {
              recordId,
              code,
              accountId: account!.id,
              currentRegistration: currentRegistration!,
              latestVersion,
              amountYuan,
              projectId,
              borrowerName: borrower.borrowerNameSnapshot,
              thirdPartyPayerEnabled: thirdPartyPayer.thirdPartyPayerEnabled,
              actualPayerName: thirdPartyPayer.actualPayerName,
              evidenceReference,
              actorId,
              now,
              idempotencyKey: `outbound-loan-repay-add:${recordId}`
            });
            registrationId = added.registrationId;
            sourceBatchId = added.sourceBatchId;
          }

          await tx.outboundLoanRepayment.create({
            data: {
              id: recordId,
              code,
              status: initialSixStateReviewStatus({ directConfirm: governance.directConfirm }),
              revision: 1,
              counterpartyKey: borrower.counterpartyKey,
              borrowerKind: borrower.borrowerKind,
              borrowerNameSnapshot: borrower.borrowerNameSnapshot,
              borrowerBusinessPartyId: borrower.borrowerBusinessPartyId,
              borrowerUserId: borrower.borrowerUserId,
              projectId,
              projectNameSnapshot,
              amountYuan,
              receivedOn: input.receivedOn,
              receiptChannel: input.receiptChannel,
              openingTreatment: input.openingTreatment,
              anchorAsOfDate: currentRegistration?.asOfDate ?? null,
              accountId: account?.id ?? null,
              scopeKey: account?.scopeKey ?? null,
              accountNameSnapshot,
              companyEntityId: account?.companyEntityId ?? null,
              externalChannelLabel,
              thirdPartyPayerEnabled: thirdPartyPayer.thirdPartyPayerEnabled,
              actualPayerName: thirdPartyPayer.actualPayerName,
              thirdPartyPayerBasis: thirdPartyPayer.thirdPartyPayerBasis,
              evidenceReference,
              evidenceFileId,
              note,
              custodianUserId,
              registrationId,
              sourceBatchId,
              createdByUserId: actorId,
              confirmedAt: governance.directConfirm ? now : null,
              confirmedByUserId: governance.directConfirm ? actorId : null,
              reviewNote: governance.directConfirm ? "本人经密码二次确认直接生效" : null,
              idempotencyKey,
              payloadFingerprint
            }
          });

          if (governance.directConfirm && input.openingTreatment === "post_opening_add") {
            await this.enforcePostOpeningAddConstraints(tx);
          }

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: governance.directConfirm
              ? "outbound_loan.repayment.create_confirmed"
              : "outbound_loan.repayment.submit",
            businessType: REPAYMENT_BUSINESS_TYPE,
            businessId: recordId,
            metadata: {
              code,
              counterpartyKey: borrower.counterpartyKey,
              receiptChannel: input.receiptChannel,
              openingTreatment: input.openingTreatment,
              amountYuan,
              thirdPartyPayerEnabled: thirdPartyPayer.thirdPartyPayerEnabled,
              actualPayerName: thirdPartyPayer.actualPayerName,
              registrationId,
              sourceBatchId
            }
          });

          if (!governance.directConfirm && this.reviewNotifications) {
            noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
              reviewKind: "outbound_loan_repayment",
              businessId: recordId,
              revision: 1,
              actorUserId: actorId
            });
          }

          const created = await tx.outboundLoanRepayment.findUniqueOrThrow({
            where: { id: recordId },
            include: REPAYMENT_DETAIL_INCLUDE
          });
          const [contexts, snapshot] = await Promise.all([
            created.accountId
              ? this.loadAccountReversalContexts(tx, [created.accountId], actorId, roles)
              : Promise.resolve(new Map()),
            loadSingleOutboundLoanRollingSnapshot(tx, created.counterpartyKey)
          ]);
          return this.formatRowView(
            created,
            actorId,
            roles,
            created.accountId ? contexts.get(created.accountId) : undefined,
            snapshot.ledger
          );
        },
        { label: "outbound_loan_repayment.create", rethrowRawOnExhausted: true }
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
      throw error;
    }
  }

  async confirm(actorId: string, recordId: string, input: ConfirmOutboundLoanRepaymentDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的收回本金单据编号");
    const reviewNote = requiredTrimmedText(input.reviewNote, "请填写财务主管复核意见");

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException("只有财务主管可以复核确认待审的收回本金登记单据");
        }

        const header = await tx.outboundLoanRepayment.findUnique({
          where: { id },
          select: { id: true, counterpartyKey: true, accountId: true }
        });
        if (!header) throw new NotFoundException("对外出借收回本金记录不存在");

        // Fixed lock order: #1 counterparty -> #2 OutboundLoanRepayment -> #3 RegisteredFundAccount
        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoanRepayment" WHERE id = ${id} FOR UPDATE`
        );
        if (header.accountId) {
          await lockFundAccountsInOrder(tx, [header.accountId]);
        }

        const existing = await tx.outboundLoanRepayment.findUniqueOrThrow({
          where: { id },
          include: REPAYMENT_DETAIL_INCLUDE
        });
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "confirm",
          "只有待财务主管复核状态的收回本金记录允许确认生效"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再确认");
        }

        const openingTreatment = existing.openingTreatment as OutboundLoanAddOpeningTreatment;
        const governance = resolveOutboundLoanRepaymentConfirmGovernance({
          openingTreatment,
          roles
        });

        if (governance.requiresPassword) {
          if (!input.confirmationPassword?.trim()) {
            throw new BadRequestException("确认增加当前余额的收回本金必须输入本人当前密码二次确认");
          }
          await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);
        }

        const now = new Date();
        let registrationId: string | null = null;
        let sourceBatchId: string | null = null;

        if (openingTreatment === "post_opening_add") {
          if (!existing.accountId) {
            throw new ConflictException("核对后实收加余额缺少系统资金账户");
          }
          const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);
          if (!expectedRegistrationId) {
            throw new BadRequestException("确认核对后实收加余额时必须核对最新余额登记版本");
          }

          const snapshot = await this.loadAccountSnapshot(tx, existing.accountId);
          if (snapshot.hasPendingCorrection) {
            throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再增加余额");
          }
          if (!snapshot.current || snapshot.current.balanceYuan === null) {
            throw new ConflictException("账户余额待核对（未知），暂不可确认增加当前余额");
          }
          if (snapshot.current.id !== expectedRegistrationId) {
            throw new ConflictException("资金登记版本已变化，请刷新后重新确认入账");
          }
          if (existing.receivedOn < snapshot.current.asOfDate) {
            throw new ConflictException(
              `实际收款日期（${existing.receivedOn}）早于该账户最新核对日期（${snapshot.current.asOfDate}），请退回由制单人作废后重录`
            );
          }
          if (existing.anchorAsOfDate !== snapshot.current.asOfDate) {
            throw new ConflictException("该资金账户最新核对基准日已更新，请退回由制单人重新核对并重提");
          }

          const added = await this.createPostOpeningAddRegistration(tx, {
            recordId: existing.id,
            code: existing.code,
            accountId: existing.accountId,
            currentRegistration: snapshot.current,
            latestVersion: snapshot.latestVersion,
            amountYuan: existing.amountYuan.toFixed(4),
            projectId: existing.projectId,
            borrowerName: existing.borrowerNameSnapshot,
            thirdPartyPayerEnabled: existing.thirdPartyPayerEnabled,
            actualPayerName: existing.actualPayerName,
            evidenceReference: existing.evidenceReference,
            actorId,
            now,
            idempotencyKey: `outbound-loan-repay-confirm:${existing.id}:${existing.revision}`
          });
          registrationId = added.registrationId;
          sourceBatchId = added.sourceBatchId;
        }

        await tx.outboundLoanRepayment.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            confirmedAt: now,
            confirmedByUserId: actorId,
            reviewNote,
            ...(registrationId ? { registrationId, sourceBatchId } : {})
          }
        });

        if (openingTreatment === "post_opening_add") {
          await this.enforcePostOpeningAddConstraints(tx);
        }

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.repayment.confirm",
          businessType: REPAYMENT_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            reviewNote,
            registrationId,
            sourceBatchId
          }
        });

        const updated = await tx.outboundLoanRepayment.findUniqueOrThrow({
          where: { id: existing.id },
          include: REPAYMENT_DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleOutboundLoanRollingSnapshot(tx, updated.counterpartyKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "outbound_loan_repayment.confirm", rethrowRawOnExhausted: true }
    );
  }

  async returnRecord(actorId: string, recordId: string, input: ReturnOutboundLoanRepaymentDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的收回本金单据编号");
    const returnReason = requiredTrimmedText(input.returnReason, "请填写退回原因");

    let noticeQueued = false;
    const result = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        noticeQueued = false;
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException("只有财务主管可以退回待复核的收回本金登记单据");
        }

        const header = await tx.outboundLoanRepayment.findUnique({
          where: { id },
          select: { id: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("对外出借收回本金记录不存在");

        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoanRepayment" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoanRepayment.findUniqueOrThrow({ where: { id } });
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "return",
          "只有待财务主管复核状态的收回本金记录可以退回"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再退回");
        }

        await tx.outboundLoanRepayment.update({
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
          action: "outbound_loan.repayment.return",
          businessType: REPAYMENT_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: { code: existing.code, revision: existing.revision, returnReason }
        });

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queueReturned(tx, {
            reviewKind: "outbound_loan_repayment",
            businessId: existing.id,
            revision: existing.revision,
            recipientUserId: existing.createdByUserId,
            actorUserId: actorId
          });
        }

        const updated = await tx.outboundLoanRepayment.findUniqueOrThrow({
          where: { id: existing.id },
          include: REPAYMENT_DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleOutboundLoanRollingSnapshot(tx, updated.counterpartyKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "outbound_loan_repayment.return", rethrowRawOnExhausted: true }
    );
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async withdraw(
    actorId: string,
    recordId: string,
    input: WithdrawOutboundLoanRepaymentDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的收回本金单据编号");
    const reason = optionalTrimmedText(input?.reason) ?? "发起人主动撤回";

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权撤回收回本金单据");
        }

        const header = await tx.outboundLoanRepayment.findUnique({
          where: { id },
          select: { id: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("对外出借收回本金记录不存在");

        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoanRepayment" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoanRepayment.findUniqueOrThrow({ where: { id } });
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可撤回待复核的收回本金记录");
        }
        const nextStatus = sixStateReviewStateAfterAction(existing.status, "withdraw", (state) =>
          state === "confirmed"
            ? "该收回本金记录已复核生效，不可撤回"
            : "只有待财务主管复核状态的收回本金记录可以撤回"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再撤回");
        }

        await tx.outboundLoanRepayment.update({
          where: { id: existing.id },
          data: {
            status: nextStatus
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.repayment.withdraw",
          businessType: REPAYMENT_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            previousStatus: existing.status,
            nextStatus,
            reason
          }
        });

        const updated = await tx.outboundLoanRepayment.findUniqueOrThrow({
          where: { id: existing.id },
          include: REPAYMENT_DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleOutboundLoanRollingSnapshot(tx, updated.counterpartyKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "outbound_loan_repayment.withdraw", rethrowRawOnExhausted: true }
    );
  }

  async saveDraft(
    actorId: string,
    recordId: string,
    input: SaveOutboundLoanRepaymentDraftDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的收回本金单据编号");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "收回金额");
    const evidenceReference = requiredTrimmedText(input.evidenceReference, "请填写核对文字依据");
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const note = optionalTrimmedText(input.note);
    const projectId = optionalTrimmedText(input.projectId);
    const scopeKey = optionalTrimmedText(input.scopeKey);
    const externalChannelLabel = optionalTrimmedText(input.externalChannelLabel);
    const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);

    const borrowerInput = normalizeBorrowerSelectionInput({
      borrowerKind: input.borrowerKind,
      borrowerBusinessPartyId: input.borrowerBusinessPartyId,
      borrowerUserId: input.borrowerUserId,
      borrowerName: input.borrowerName
    });
    const thirdPartyPayer = normalizeThirdPartyPayerFields({
      thirdPartyPayerEnabled: Boolean(input.thirdPartyPayerEnabled),
      actualPayerName: input.actualPayerName,
      thirdPartyPayerBasis: input.thirdPartyPayerBasis
    });

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权编辑收回本金草稿");
        }

        const header = await tx.outboundLoanRepayment.findUnique({
          where: { id },
          select: { id: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("对外出借收回本金记录不存在");

        const borrower = await resolveBorrowerIdentity(tx, borrowerInput);

        await acquireContributorLocksInOrder(tx, [
          header.counterpartyKey,
          borrower.counterpartyKey
        ]);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoanRepayment" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoanRepayment.findUniqueOrThrow({ where: { id } });
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以编辑收回本金草稿");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "edit_draft",
          "只有草稿状态的收回本金记录支持直接保存草稿"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再保存");
        }

        let projectNameSnapshot: string | null = null;
        if (projectId) {
          const project = await tx.project.findFirst({
            where: { id: projectId, isActive: true },
            select: { id: true, name: true }
          });
          if (!project) {
            throw new BadRequestException("所选关联项目不存在或已停用");
          }
          projectNameSnapshot = project.name;
        }

        let account: {
          id: string;
          scopeKey: string;
          kind: "public_cash" | "company";
          companyEntityId: string | null;
          company: { id: string; isActive: boolean; name: string } | null;
          publicCashCustody: { currentCustodianId: string } | null;
        } | null = null;

        if (input.receiptChannel !== "external_channel") {
          if (!scopeKey) {
            throw new BadRequestException("请选择实际收款的系统资金账户");
          }
          const found = await tx.registeredFundAccount.findUnique({
            where: { scopeKey },
            include: {
              company: { select: { id: true, isActive: true, name: true } },
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          });
          if (!found || (found.kind === "company" && !found.company?.isActive)) {
            throw new ConflictException("所选系统资金账户不存在或已停用");
          }
          await lockFundAccountsInOrder(tx, [found.id]);
          account = {
            id: found.id,
            scopeKey: found.scopeKey,
            kind: found.kind as "public_cash" | "company",
            companyEntityId: found.companyEntityId,
            company: found.company,
            publicCashCustody: found.publicCashCustody
          };
        }

        const isCustodian =
          account?.kind === "public_cash" &&
          resolvePublicCashCustodianFlag(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId,
            false
          );
        resolveOutboundLoanRepaymentCreateGovernance({
          receiptChannel: input.receiptChannel,
          openingTreatment: input.openingTreatment,
          roles,
          isCustodian
        });

        let currentRegistration: RegistrationWithSources | null = null;
        if (account) {
          const snapshot = await this.loadAccountSnapshot(tx, account.id);
          currentRegistration = snapshot.current;

          validateOutboundLoanRepaymentChannelAndDatePolicy({
            receiptChannel: input.receiptChannel,
            openingTreatment: input.openingTreatment,
            receivedOn: input.receivedOn,
            scopeKey,
            externalChannelLabel,
            expectedRegistrationId,
            systemAccountKind: account.kind,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            currentBalanceKnown: currentRegistration?.balanceYuan != null,
            hasPendingCorrection: snapshot.hasPendingCorrection,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as OutboundLoanAddOpeningTreatment
          });
        } else {
          validateOutboundLoanRepaymentChannelAndDatePolicy({
            receiptChannel: input.receiptChannel,
            openingTreatment: input.openingTreatment,
            receivedOn: input.receivedOn,
            scopeKey,
            externalChannelLabel,
            expectedRegistrationId,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as OutboundLoanAddOpeningTreatment
          });
        }

        if (evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "对外出借收回本金",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: { table: "OutboundLoanRepayment", id: existing.id }
          });
        }

        const nextRevision = existing.revision + 1;
        const payloadFingerprint = sha256Hex({
          draftOf: existing.id,
          revision: nextRevision,
          borrowerInput,
          projectId,
          amountYuan,
          receivedOn: input.receivedOn,
          receiptChannel: input.receiptChannel,
          openingTreatment: input.openingTreatment,
          scopeKey,
          externalChannelLabel,
          thirdPartyPayer,
          evidenceReference,
          evidenceFileId,
          note
        });
        const accountNameSnapshot = account
          ? account.kind === "public_cash"
            ? "公共现金"
            : (account.company?.name ?? account.scopeKey)
          : null;

        await tx.outboundLoanRepayment.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey,
            borrowerKind: borrower.borrowerKind,
            borrowerNameSnapshot: borrower.borrowerNameSnapshot,
            borrowerBusinessPartyId: borrower.borrowerBusinessPartyId,
            borrowerUserId: borrower.borrowerUserId,
            projectId,
            projectNameSnapshot,
            amountYuan,
            receivedOn: input.receivedOn,
            receiptChannel: input.receiptChannel,
            openingTreatment: input.openingTreatment,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            accountId: account?.id ?? null,
            scopeKey: account?.scopeKey ?? null,
            accountNameSnapshot,
            companyEntityId: account?.companyEntityId ?? null,
            externalChannelLabel,
            thirdPartyPayerEnabled: thirdPartyPayer.thirdPartyPayerEnabled,
            actualPayerName: thirdPartyPayer.actualPayerName,
            thirdPartyPayerBasis: thirdPartyPayer.thirdPartyPayerBasis,
            evidenceReference,
            evidenceFileId,
            note,
            payloadFingerprint
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.repayment.draft.save",
          businessType: REPAYMENT_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey
          }
        });

        const updated = await tx.outboundLoanRepayment.findUniqueOrThrow({
          where: { id: existing.id },
          include: REPAYMENT_DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleOutboundLoanRollingSnapshot(tx, updated.counterpartyKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "outbound_loan_repayment.save_draft", rethrowRawOnExhausted: true }
    );
  }

  async resubmit(actorId: string, recordId: string, input: ResubmitOutboundLoanRepaymentDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的收回本金单据编号");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "收回金额");
    const evidenceReference = requiredTrimmedText(input.evidenceReference, "请填写核对文字依据");
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const note = optionalTrimmedText(input.note);
    const projectId = optionalTrimmedText(input.projectId);
    const scopeKey = optionalTrimmedText(input.scopeKey);
    const externalChannelLabel = optionalTrimmedText(input.externalChannelLabel);
    const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);

    const borrowerInput = normalizeBorrowerSelectionInput({
      borrowerKind: input.borrowerKind,
      borrowerBusinessPartyId: input.borrowerBusinessPartyId,
      borrowerUserId: input.borrowerUserId,
      borrowerName: input.borrowerName
    });
    const thirdPartyPayer = normalizeThirdPartyPayerFields({
      thirdPartyPayerEnabled: Boolean(input.thirdPartyPayerEnabled),
      actualPayerName: input.actualPayerName,
      thirdPartyPayerBasis: input.thirdPartyPayerBasis
    });

    let noticeQueued = false;
    const result = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        noticeQueued = false;
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权修改重提收回本金单据");
        }

        const header = await tx.outboundLoanRepayment.findUnique({
          where: { id },
          select: { id: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("对外出借收回本金记录不存在");

        const borrower = await resolveBorrowerIdentity(tx, borrowerInput);

        // Fixed lock order: #1 sorted counterparty keys -> #2 OutboundLoanRepayment -> #3 RegisteredFundAccount
        await acquireContributorLocksInOrder(tx, [
          header.counterpartyKey,
          borrower.counterpartyKey
        ]);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoanRepayment" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoanRepayment.findUniqueOrThrow({ where: { id } });
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "resubmit",
          "只有草稿或已退回状态的收回本金记录允许修改重提"
        );
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以修改重提该收回本金记录");
        }
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        let projectNameSnapshot: string | null = null;
        if (projectId) {
          const project = await tx.project.findFirst({
            where: { id: projectId, isActive: true },
            select: { id: true, name: true }
          });
          if (!project) {
            throw new BadRequestException("所选关联项目不存在或已停用");
          }
          projectNameSnapshot = project.name;
        }

        let account: {
          id: string;
          scopeKey: string;
          kind: "public_cash" | "company";
          companyEntityId: string | null;
          company: { id: string; isActive: boolean; name: string } | null;
          publicCashCustody: { currentCustodianId: string } | null;
        } | null = null;

        if (input.receiptChannel !== "external_channel") {
          if (!scopeKey) {
            throw new BadRequestException("请选择实际收款的系统资金账户");
          }
          const found = await tx.registeredFundAccount.findUnique({
            where: { scopeKey },
            include: {
              company: { select: { id: true, isActive: true, name: true } },
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          });
          if (!found || (found.kind === "company" && !found.company?.isActive)) {
            throw new ConflictException("所选系统资金账户不存在或已停用");
          }
          await lockFundAccountsInOrder(tx, [found.id]);
          account = {
            id: found.id,
            scopeKey: found.scopeKey,
            kind: found.kind as "public_cash" | "company",
            companyEntityId: found.companyEntityId,
            company: found.company,
            publicCashCustody: found.publicCashCustody
          };
        }

        const isCustodian =
          account?.kind === "public_cash" &&
          resolvePublicCashCustodianFlag(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId,
            false
          );
        resolveOutboundLoanRepaymentCreateGovernance({
          receiptChannel: input.receiptChannel,
          openingTreatment: input.openingTreatment,
          roles,
          isCustodian
        });

        let currentRegistration: RegistrationWithSources | null = null;
        if (account) {
          const snapshot = await this.loadAccountSnapshot(tx, account.id);
          currentRegistration = snapshot.current;

          validateOutboundLoanRepaymentChannelAndDatePolicy({
            receiptChannel: input.receiptChannel,
            openingTreatment: input.openingTreatment,
            receivedOn: input.receivedOn,
            scopeKey,
            externalChannelLabel,
            expectedRegistrationId,
            systemAccountKind: account.kind,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            currentBalanceKnown: currentRegistration?.balanceYuan != null,
            hasPendingCorrection: snapshot.hasPendingCorrection,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as OutboundLoanAddOpeningTreatment
          });
        } else {
          validateOutboundLoanRepaymentChannelAndDatePolicy({
            receiptChannel: input.receiptChannel,
            openingTreatment: input.openingTreatment,
            receivedOn: input.receivedOn,
            scopeKey,
            externalChannelLabel,
            expectedRegistrationId,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as OutboundLoanAddOpeningTreatment
          });
        }

        if (evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "对外出借收回本金",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: { table: "OutboundLoanRepayment", id: existing.id }
          });
        }

        const nextRevision = existing.revision + 1;
        const payloadFingerprint = sha256Hex({
          resubmitOf: existing.id,
          revision: nextRevision,
          borrowerInput,
          projectId,
          amountYuan,
          receivedOn: input.receivedOn,
          receiptChannel: input.receiptChannel,
          openingTreatment: input.openingTreatment,
          scopeKey,
          externalChannelLabel,
          thirdPartyPayer,
          evidenceReference,
          evidenceFileId,
          note
        });
        const accountNameSnapshot = account
          ? account.kind === "public_cash"
            ? "公共现金"
            : (account.company?.name ?? account.scopeKey)
          : null;

        await tx.outboundLoanRepayment.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey,
            borrowerKind: borrower.borrowerKind,
            borrowerNameSnapshot: borrower.borrowerNameSnapshot,
            borrowerBusinessPartyId: borrower.borrowerBusinessPartyId,
            borrowerUserId: borrower.borrowerUserId,
            projectId,
            projectNameSnapshot,
            amountYuan,
            receivedOn: input.receivedOn,
            receiptChannel: input.receiptChannel,
            openingTreatment: input.openingTreatment,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            accountId: account?.id ?? null,
            scopeKey: account?.scopeKey ?? null,
            accountNameSnapshot,
            companyEntityId: account?.companyEntityId ?? null,
            externalChannelLabel,
            thirdPartyPayerEnabled: thirdPartyPayer.thirdPartyPayerEnabled,
            actualPayerName: thirdPartyPayer.actualPayerName,
            thirdPartyPayerBasis: thirdPartyPayer.thirdPartyPayerBasis,
            evidenceReference,
            evidenceFileId,
            note,
            ...CLEARED_SIX_STATE_RETURN_FIELDS,
            payloadFingerprint
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.repayment.resubmit",
          businessType: REPAYMENT_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            previousStatus: existing.status,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey
          }
        });

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
            reviewKind: "outbound_loan_repayment",
            businessId: existing.id,
            revision: nextRevision,
            actorUserId: actorId
          });
        }

        const updated = await tx.outboundLoanRepayment.findUniqueOrThrow({
          where: { id: existing.id },
          include: REPAYMENT_DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleOutboundLoanRollingSnapshot(tx, updated.counterpartyKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "outbound_loan_repayment.resubmit", rethrowRawOnExhausted: true }
    );
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async cancel(actorId: string, recordId: string, input: CancelOutboundLoanRepaymentDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的收回本金单据编号");

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权作废放弃收回本金单据");
        }

        const header = await tx.outboundLoanRepayment.findUnique({
          where: { id },
          select: { id: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("对外出借收回本金记录不存在");

        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoanRepayment" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoanRepayment.findUniqueOrThrow({ where: { id } });
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "cancel",
          "只有草稿或已退回状态的收回本金记录可以作废放弃"
        );
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以作废放弃该收回本金记录");
        }
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        const cancelReason =
          existing.status === "draft"
            ? (optionalTrimmedText(input.cancelReason) ?? "制单人主动放弃草稿")
            : requiredTrimmedText(input.cancelReason, "请填写作废放弃原因");

        await tx.outboundLoanRepayment.update({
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
          action: "outbound_loan.repayment.cancel",
          businessType: REPAYMENT_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            previousStatus: existing.status,
            revision: existing.revision,
            cancelReason
          }
        });

        const updated = await tx.outboundLoanRepayment.findUniqueOrThrow({
          where: { id: existing.id },
          include: REPAYMENT_DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleOutboundLoanRollingSnapshot(tx, updated.counterpartyKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "outbound_loan_repayment.cancel", rethrowRawOnExhausted: true }
    );
  }

  async reverse(actorId: string, recordId: string, input: ReverseOutboundLoanRepaymentDto) {
    const id = requiredTrimmedText(recordId, "请提供有效的收回本金单据编号");
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少冲销幂等凭据");
    const reason = requiredTrimmedText(input.reason, "请填写冲销原因");
    const confirmationPassword = input.confirmationPassword;
    const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);

    if (!confirmationPassword) {
      throw new BadRequestException("冲销作废必须输入本人当前密码二次确认");
    }

    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => OUTBOUND_LOAN_REVERSE_ROLES.includes(role))) {
            throw new ForbiddenException("仅公共现金在任保管人（综合部主管）或财务主管可以冲销收回本金记录");
          }

          const replay = await tx.outboundLoanRepayment.findUnique({
            where: { reversalIdempotencyKey: idempotencyKey },
            include: REPAYMENT_DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.id !== id ||
              replay.reversedByUserId !== actorId ||
              replay.reversalReason !== reason
            ) {
              throw new ConflictException("同一冲销凭据不能用于不同的冲销操作");
            }
            const [contexts, snapshot] = await Promise.all([
              replay.accountId
                ? this.loadAccountReversalContexts(tx, [replay.accountId], actorId, roles)
                : Promise.resolve(new Map()),
              loadSingleOutboundLoanRollingSnapshot(tx, replay.counterpartyKey)
            ]);
            return this.formatRowView(
              replay,
              actorId,
              roles,
              replay.accountId ? contexts.get(replay.accountId) : undefined,
              snapshot.ledger
            );
          }
          if (onlyReplay) {
            throw new ConflictException("冲销状态已变化，请刷新核对");
          }

          const header = await tx.outboundLoanRepayment.findUnique({
            where: { id },
            select: { id: true, counterpartyKey: true, accountId: true }
          });
          if (!header) throw new NotFoundException("对外出借收回本金记录不存在");

          // Fixed lock order: #1 counterparty -> #2 OutboundLoanRepayment -> #3 RegisteredFundAccount
          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoanRepayment" WHERE id = ${id} FOR UPDATE`
          );
          if (header.accountId) {
            await lockFundAccountsInOrder(tx, [header.accountId]);
          }

          const existing = await tx.outboundLoanRepayment.findUniqueOrThrow({
            where: { id },
            include: REPAYMENT_DETAIL_INCLUDE
          });
          if (existing.reversedAt !== null) {
            throw new ConflictException("该笔收回本金记录已冲销，请勿重复操作");
          }
          const nextStatus = sixStateReviewStateAfterAction(existing.status, "reverse", (state) =>
            state === "reversed"
              ? "该笔收回本金记录已冲销，请勿重复操作"
              : "只有已生效状态的收回本金记录可以冲销作废"
          );

          const receiptChannel = existing.receiptChannel as OutboundLoanFundingChannel;
          const isCustodian =
            receiptChannel === "public_cash" &&
            resolvePublicCashCustodianFlag(
              roles,
              existing.account?.publicCashCustody?.currentCustodianId,
              actorId,
              false
            );
          assertOutboundLoanReversalAuthority({
            channel: receiptChannel,
            roles,
            isCustodian,
            label: "对外出借收回本金"
          });

          await this.auth.confirmPassword(actorId, confirmationPassword, tx);

          const reversedAt = new Date();
          let reversalRegistrationId: string | null = null;

          if (existing.openingTreatment === "post_opening_add") {
            if (!expectedRegistrationId) {
              throw new BadRequestException("冲销核对后实收加余额记录必须核对最新余额登记版本");
            }
            if (!existing.accountId || !existing.registration || !existing.sourceBatchId) {
              throw new ConflictException("该笔实收加余额记录缺少原始入账登记或来源批次，不可冲销");
            }

            const [snapshot, allBatches, maxConfirmedCorrection] = await Promise.all([
              this.loadAccountSnapshot(tx, existing.accountId),
              tx.fundAccountSourceBatch.findMany({
                where: { registration: { accountId: existing.accountId } },
                select: { id: true, previousSourceBatchId: true }
              }),
              tx.fundAccountBalanceRegistration.aggregate({
                where: {
                  accountId: existing.accountId,
                  status: "confirmed",
                  kind: "correction"
                },
                _max: { version: true }
              })
            ]);

            if (!snapshot.current || snapshot.current.id !== expectedRegistrationId) {
              throw new ConflictException("资金账户余额登记版本已变化，请刷新后重新确认冲销");
            }

            const available =
              snapshot.current.balanceYuan !== null
                ? await availableRegisteredBalance(tx, snapshot.current)
                : null;

            const evalResult = evaluatePostOpeningReceiptReversal({
              currentConfirmed: snapshot.current,
              available,
              pendingReview: snapshot.hasPendingCorrection,
              lineageBatches: allBatches,
              originRegistrationVersion: existing.registration.version,
              maxConfirmedCorrectionVersion: maxConfirmedCorrection._max.version ?? null,
              sourceBatchId: existing.sourceBatchId,
              expectedDebitYuan: existing.amountYuan,
              receiptLabel: "对外出借收回本金"
            });
            if (!evalResult.reversible) {
              throw new ConflictException(evalResult.blockedReason);
            }

            // Bump RegisteredFundAccount.writeRevision so xmin matches txid_current()
            await tx.registeredFundAccount.update({
              where: { id: existing.accountId },
              data: { writeRevision: { increment: 1 } }
            });

            const current = snapshot.current;
            const nextBalanceYuan = new RegisteredBalanceDecimal(
              current.balanceYuan!.toFixed(4)
            ).minus(existing.amountYuan.toFixed(4));
            if (nextBalanceYuan.lt(0)) {
              throw new ConflictException("资金账户当前余额不足，无法冲销回扣该笔收款");
            }

            const reversalRegId = randomUUID();
            await tx.fundAccountBalanceRegistration.create({
              data: {
                id: reversalRegId,
                accountId: existing.accountId,
                previousRegistrationId: current.id,
                version: snapshot.latestVersion + 1,
                kind: "outbound_loan_repayment_reversal",
                status: "confirmed",
                balanceYuan: nextBalanceYuan,
                coveredExecutionIds: current.coveredExecutionIds,
                asOfDate: current.asOfDate,
                evidenceReference: `冲销 ${existing.code}：${reason}`,
                reconciliationNote: `冲销对外出借收回本金（${existing.code}）`,
                reason: `对外出借收回本金冲销（${existing.code}）：${reason}`,
                idempotencyKey: `outbound-loan-repay-rev:${idempotencyKey}`,
                payloadFingerprint: sha256Hex({
                  kind: "outbound_loan_repayment_reversal",
                  recordId: existing.id,
                  accountId: existing.accountId,
                  previousRegistrationId: current.id,
                  targetBatchId: evalResult.targetBatchId,
                  amountYuan: existing.amountYuan.toFixed(4),
                  reason,
                  idempotencyKey
                }),
                createdByUserId: actorId,
                confirmedByUserId: actorId,
                confirmedAt: reversedAt
              }
            });
            reversalRegistrationId = reversalRegId;

            await tx.fundAccountSourceBatch.createMany({
              data: current.sources.map((source) => ({
                registrationId: reversalRegId,
                lineNo: source.lineNo,
                previousSourceBatchId: source.id,
                sourceStatus: source.sourceStatus,
                sourceName: source.sourceName,
                projectStatus: source.projectStatus,
                projectId: source.projectId,
                amountYuan:
                  source.id === evalResult.targetBatchId
                    ? new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(
                        existing.amountYuan.toFixed(4)
                      )
                    : source.amountYuan
              }))
            });
          }

          await tx.outboundLoanRepayment.update({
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

          if (existing.openingTreatment === "post_opening_add") {
            await this.enforcePostOpeningReversalConstraints(tx);
          }

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "outbound_loan.repayment.reverse",
            businessType: REPAYMENT_BUSINESS_TYPE,
            businessId: existing.id,
            metadata: {
              code: existing.code,
              counterpartyKey: existing.counterpartyKey,
              amountYuan: existing.amountYuan.toFixed(4),
              reason,
              reversalRegistrationId
            }
          });

          const updated = await tx.outboundLoanRepayment.findUniqueOrThrow({
            where: { id: existing.id },
            include: REPAYMENT_DETAIL_INCLUDE
          });
          const [contexts, snapshot] = await Promise.all([
            updated.accountId
              ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
              : Promise.resolve(new Map()),
            loadSingleOutboundLoanRollingSnapshot(tx, updated.counterpartyKey)
          ]);
          return this.formatRowView(
            updated,
            actorId,
            roles,
            updated.accountId ? contexts.get(updated.accountId) : undefined,
            snapshot.ledger
          );
        },
        { label: "outbound_loan_repayment.reverse", rethrowRawOnExhausted: true }
      );

    try {
      return await run(false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return run(true);
      }
      throw error;
    }
  }

  // ===========================================================================
  // Internal Helpers
  // ===========================================================================

  private async activeRoles(tx: Tx, actorId: string): Promise<RoleKey[]> {
    return currentFundCompanyRoles(tx, actorId);
  }

  private async loadAccountSnapshot(tx: Tx, accountId: string) {
    const [current, latest, pendingCorrection] = await Promise.all([
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      }),
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId },
        orderBy: { version: "desc" },
        select: { version: true }
      }),
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId, status: "pending_review" },
        select: { id: true }
      })
    ]);
    return {
      current,
      latestVersion: latest?.version ?? 0,
      hasPendingCorrection: Boolean(pendingCorrection)
    };
  }

  private async createPostOpeningAddRegistration(
    tx: Tx,
    params: {
      recordId: string;
      code: string;
      accountId: string;
      currentRegistration: RegistrationWithSources;
      latestVersion: number;
      amountYuan: string;
      projectId: string | null;
      borrowerName: string;
      thirdPartyPayerEnabled: boolean;
      actualPayerName: string | null;
      evidenceReference: string;
      actorId: string;
      now: Date;
      idempotencyKey: string;
    }
  ): Promise<{ registrationId: string; sourceBatchId: string }> {
    // Bump RegisteredFundAccount.writeRevision so xmin matches txid_current() for predecessor trigger
    await tx.registeredFundAccount.update({
      where: { id: params.accountId },
      data: { writeRevision: { increment: 1 } }
    });

    const nextBalanceYuan = new RegisteredBalanceDecimal(
      params.currentRegistration.balanceYuan!.toFixed(4)
    ).plus(params.amountYuan);

    const registrationId = randomUUID();
    await tx.fundAccountBalanceRegistration.create({
      data: {
        id: registrationId,
        accountId: params.accountId,
        previousRegistrationId: params.currentRegistration.id,
        version: params.latestVersion + 1,
        kind: "outbound_loan_repayment",
        status: "confirmed",
        balanceYuan: nextBalanceYuan,
        coveredExecutionIds: params.currentRegistration.coveredExecutionIds,
        asOfDate: params.currentRegistration.asOfDate,
        evidenceReference: params.evidenceReference,
        reconciliationNote: `对外出借收回本金（${params.code} · ${params.borrowerName}）`,
        reason: `对外出借收回本金入账（${params.code} · ${params.borrowerName}）`,
        idempotencyKey: params.idempotencyKey,
        payloadFingerprint: sha256Hex({
          kind: "outbound_loan_repayment",
          recordId: params.recordId,
          code: params.code,
          accountId: params.accountId,
          previousRegistrationId: params.currentRegistration.id,
          amountYuan: params.amountYuan,
          projectId: params.projectId
        }),
        createdByUserId: params.actorId,
        confirmedByUserId: params.actorId,
        confirmedAt: params.now
      }
    });

    const maxLineNo = params.currentRegistration.sources.reduce(
      (max, source) => (source.lineNo > max ? source.lineNo : max),
      0
    );
    const sourceBatchId = randomUUID();
    await tx.fundAccountSourceBatch.create({
      data: {
        id: sourceBatchId,
        registrationId,
        lineNo: maxLineNo + 1,
        previousSourceBatchId: null,
        receivedTransferLineId: null,
        amountYuan: params.amountYuan,
        sourceStatus: "known",
        sourceName: buildRepaymentSourceBatchName({
          borrowerName: params.borrowerName,
          thirdPartyPayerEnabled: params.thirdPartyPayerEnabled,
          actualPayerName: params.actualPayerName
        }),
        projectStatus: params.projectId ? "project" : "pending",
        projectId: params.projectId
      }
    });

    if (params.currentRegistration.sources.length) {
      await tx.fundAccountSourceBatch.createMany({
        data: params.currentRegistration.sources.map((source) => ({
          registrationId,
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

    return { registrationId, sourceBatchId };
  }

  private async enforcePostOpeningAddConstraints(tx: Tx) {
    if (typeof tx.$executeRaw !== "function") return;
    await tx.$executeRaw(Prisma.sql`
      SET CONSTRAINTS
        public."FundAccountBalanceReg_outbound_loan_repay",
        public."OutboundLoanRepayment_add_check"
      IMMEDIATE
    `);
  }

  private async enforcePostOpeningReversalConstraints(tx: Tx) {
    if (typeof tx.$executeRaw !== "function") return;
    await tx.$executeRaw(Prisma.sql`
      SET CONSTRAINTS
        public."FundAccountBalanceReg_outbound_loan_repay_rev",
        public."OutboundLoanRepayment_reversal_check"
      IMMEDIATE
    `);
  }

  private async loadAccountReversalContexts(
    tx: Tx,
    accountIds: readonly string[],
    actorId: string,
    roles: readonly RoleKey[]
  ): Promise<Map<string, RepaymentAccountReversalContext>> {
    const uniqueIds = [...new Set(accountIds.filter(Boolean))];
    const map = new Map<string, RepaymentAccountReversalContext>();
    if (!uniqueIds.length) return map;

    const accounts = await tx.registeredFundAccount.findMany({
      where: { id: { in: uniqueIds } },
      include: { publicCashCustody: { select: { currentCustodianId: true } } }
    });

    await Promise.all(
      accounts.map(async (account) => {
        const [snapshot, allBatches, maxCorrection] = await Promise.all([
          this.loadAccountSnapshot(tx, account.id),
          tx.fundAccountSourceBatch.findMany({
            where: { registration: { accountId: account.id } },
            select: { id: true, previousSourceBatchId: true }
          }),
          tx.fundAccountBalanceRegistration.aggregate({
            where: { accountId: account.id, status: "confirmed", kind: "correction" },
            _max: { version: true }
          })
        ]);
        const available =
          snapshot.current && snapshot.current.balanceYuan !== null
            ? await availableRegisteredBalance(tx, snapshot.current)
            : null;
        const isCustodian =
          account.kind === "public_cash" &&
          resolvePublicCashCustodianFlag(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId,
            false
          );
        map.set(account.id, {
          currentConfirmed: snapshot.current,
          available,
          pendingReview: snapshot.hasPendingCorrection,
          maxConfirmedCorrectionVersion: maxCorrection._max.version ?? null,
          lineageBatches: allBatches,
          isCustodian
        });
      })
    );

    return map;
  }

  private formatRowView(
    row: RepaymentWithDetail,
    actorId: string,
    roles: readonly RoleKey[],
    ctx: RepaymentAccountReversalContext | undefined,
    ledger: OutboundLoanRollingLedger | undefined
  ) {
    const channel = row.receiptChannel as OutboundLoanFundingChannel;
    const isFinanceDirector = roles.includes("finance_director");
    let canReverse = false;
    let reversalBlockedReason: string | null = null;

    if (
      canSixStateReviewTransition(row.status, "reverse") &&
      canActorReverseOutboundLoanRecord({
        channel,
        roles,
        isCustodian: ctx?.isCustodian ?? false
      })
    ) {
      if (row.openingTreatment === "post_opening_add") {
        const evalResult = evaluatePostOpeningReceiptReversal({
          currentConfirmed: ctx?.currentConfirmed ?? null,
          available: ctx?.available ?? null,
          pendingReview: ctx?.pendingReview ?? true,
          lineageBatches: ctx?.lineageBatches ?? [],
          originRegistrationVersion: row.registration?.version ?? null,
          maxConfirmedCorrectionVersion: ctx?.maxConfirmedCorrectionVersion ?? null,
          sourceBatchId: row.sourceBatchId,
          expectedDebitYuan: row.amountYuan,
          receiptLabel: "对外出借收回本金"
        });
        canReverse = evalResult.reversible;
        reversalBlockedReason = evalResult.blockedReason;
      } else {
        canReverse = true;
      }
    }

    return {
      id: row.id,
      code: row.code,
      status: row.status,
      statusLabel: isSixStateReviewStatus(row.status)
        ? OUTBOUND_LOAN_DUAL_TRACK_STATUS_LABELS[row.status]
        : row.status,
      revision: row.revision,
      counterpartyKey: row.counterpartyKey,
      borrowerKind: row.borrowerKind,
      borrowerNameSnapshot: row.borrowerNameSnapshot,
      borrowerBusinessPartyId: row.borrowerBusinessPartyId,
      borrowerUserId: row.borrowerUserId,
      projectId: row.projectId,
      projectNameSnapshot: row.projectNameSnapshot,
      amountYuan: row.amountYuan.toFixed(4),
      receivedOn: row.receivedOn,
      receiptChannel: row.receiptChannel,
      receiptChannelLabel: OUTBOUND_LOAN_CHANNEL_LABELS[channel] ?? row.receiptChannel,
      openingTreatment: row.openingTreatment,
      openingTreatmentLabel:
        OUTBOUND_LOAN_ADD_TREATMENT_LABELS[
          row.openingTreatment as OutboundLoanAddOpeningTreatment
        ] ?? row.openingTreatment,
      anchorAsOfDate: row.anchorAsOfDate,
      accountId: row.accountId,
      scopeKey: row.scopeKey,
      accountNameSnapshot: row.accountNameSnapshot,
      companyEntityId: row.companyEntityId,
      externalChannelLabel: row.externalChannelLabel,
      thirdPartyPayerEnabled: row.thirdPartyPayerEnabled,
      actualPayerName: row.actualPayerName,
      thirdPartyPayerBasis: row.thirdPartyPayerBasis,
      evidenceReference: row.evidenceReference,
      evidenceFile: row.evidenceFile,
      note: row.note,
      registrationId: row.registrationId,
      sourceBatchId: row.sourceBatchId,
      reversalRegistrationId: row.reversalRegistrationId,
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
      borrowerRollingSummary: ledger?.summary ?? null,
      canConfirm: canSixStateReviewTransition(row.status, "confirm") && isFinanceDirector,
      canReturn: canSixStateReviewTransition(row.status, "return") && isFinanceDirector,
      canWithdraw:
        canSixStateReviewTransition(row.status, "withdraw") && row.createdByUserId === actorId,
      canEditDraft:
        canSixStateReviewTransition(row.status, "edit_draft") && row.createdByUserId === actorId,
      canResubmit:
        canSixStateReviewTransition(row.status, "resubmit") && row.createdByUserId === actorId,
      canCancel:
        canSixStateReviewTransition(row.status, "cancel") && row.createdByUserId === actorId,
      canReverse,
      reversalBlockedReason,
      currentAccountRegistrationId: ctx?.currentConfirmed?.id ?? null
    };
  }
}
