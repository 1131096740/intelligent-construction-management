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
  buildContributorKey,
  businessAmountFromLegacyCents,
  chinaDateOnly,
  normalizeBusinessAmount,
  normalizeContributorName,
  requiredPastChinaDate,
  tryBuildContributorKey,
  type PrincipalContributorKind,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import { isSerializationConflictError, runReadOnlyTransaction } from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import { FundReceiptReviewNotificationService } from "./fund-receipt-review-notification.service";
import { uploadMultipartPrivateFile, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import { availableRegisteredBalance, RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import { rejectedFundAdvanceWithoutWrite } from "./fund-account-advance-conflict";
import {
  acquireContributorLock,
  loadContributorAutocompleteSuggestions
} from "./contributor-rolling-ledger";
import { loadSingleInboundRollingSnapshotWithBilateralOffsets } from "../outbound-loan/inbound-bilateral-rolling-ledger";
import { nextDailySequentialCode } from "./fund-account-code";
import type {
  CancelFundAccountAdvanceDto,
  ConfirmFundAccountAdvanceDto,
  FundAdvanceContributorKind,
  FundAdvanceHistoricalRepaymentStatus,
  FundAdvanceStatus,
  ListFundAccountAdvancesQueryDto,
  RegisterCompanyOwnedFundReceiptDto,
  RegisterFundAccountAdvanceDto,
  ResubmitFundAccountAdvanceDto,
  ReturnFundAccountAdvanceDto,
  ReverseFundAccountAdvanceDto,
  UpdateFundAccountAdvanceDraftDto,
  WithdrawFundAccountAdvanceDto
} from "./fund-account-advance.dto";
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
  resolvePublicCashCustodianFlag,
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
import { assertPublicCashCustodian } from "./public-cash-custodian";
import { planRegisteredFundAdvance } from "./registered-fund-advance-plan";

type Tx = Prisma.TransactionClient;

const HISTORICAL_REPAYMENT_LABELS: Readonly<
  Record<FundAdvanceHistoricalRepaymentStatus, string>
> = {
  unrepaid: "未归还（全额挂待归还本金）",
  partial: "核对基准日前已部分归还（剩余挂待归还本金）",
  full: "核对基准日前已全额还清（仅留档不挂待还）"
};

const FUND_ADVANCE_STATUS_LABELS: Readonly<Record<FundAdvanceStatus, string>> = {
  ...FUND_RECEIPT_STATUS_LABELS,
  draft: "草稿"
};

const ADVANCE_DETAIL_INCLUDE = {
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
  evidenceFile: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
  registration: { select: { id: true, version: true, balanceYuan: true } },
  companyOwned: { select: { receiptId: true, companyId: true, observationId: true, ownershipEvidence: true } },
  createdBy: { select: { id: true, name: true } },
  confirmedBy: { select: { id: true, name: true } },
  returnedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  reversedBy: { select: { id: true, name: true } }
} as const;

type AdvanceRowWithRelations = Prisma.RegisteredFundAdvanceReceiptGetPayload<{
  include: typeof ADVANCE_DETAIL_INCLUDE;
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

@Injectable()
export class FundAccountAdvanceService {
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

  async contributorOptions(actorId: string) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前公司级岗位无权登记垫资到账");
      }
      const [companies, constructionEnterprises, existingContributors, projects, persistedAccounts] = await Promise.all([
        tx.companyEntity.findMany({
          where: { isActive: true },
          select: { id: true, name: true },
          orderBy: { name: "asc" }
        }),
        tx.businessParty.findMany({
          where: { type: "organization", status: "active" },
          select: { id: true, name: true },
          orderBy: { name: "asc" }
        }),
        loadContributorAutocompleteSuggestions(tx),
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
      const accounts = persistedAccounts.flatMap(account => {
        if (account.kind === "company" && !account.company?.isActive) return [];
        const latestConfirmed = account.registrations.find(row => row.status === "confirmed") ?? null;
        if (!latestConfirmed) return [];
        const pendingReview = account.registrations.some(row => row.status === "pending_review");
        const isCustodian =
          account.kind === "public_cash" &&
          isActivePublicCashCustodian(roles, account.publicCashCustody?.currentCustodianId, actorId);
        const treatment = allowedOpeningTreatmentsForActor({
          accountKind: account.kind as "public_cash" | "company",
          roles,
          isCustodian,
          currentBalanceKnown: latestConfirmed.balanceYuan !== null,
          hasPendingCorrection: pendingReview
        });
        if (!treatment.allowedOpeningTreatments.length) return [];
        return [{
          accountId: account.id,
          scopeKey: account.scopeKey,
          kind: account.kind as "public_cash" | "company",
          name: account.kind === "public_cash" ? "公共现金" : (account.company?.name ?? account.scopeKey),
          companyEntityId: account.companyEntityId,
          currentRegistrationId: latestConfirmed.id,
          asOfDate: latestConfirmed.asOfDate,
          balanceYuan: latestConfirmed.balanceYuan?.toFixed(4) ?? null,
          pendingReview,
          isCustodian,
          ...treatment
        }];
      });
      accounts.sort((a, b) =>
        a.kind === "public_cash" ? -1 : b.kind === "public_cash" ? 1 : a.name.localeCompare(b.name, "zh")
      );

      return {
        companies,
        constructionEnterprises,
        existingContributors,
        projects,
        accounts,
        canRegisterCompanyOwned: roles.includes("finance_director")
      };
    });
  }

  async companyOwnedBankOptions(actorId: string, companyId: string) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      if (!(await this.activeRoles(tx, actorId)).includes("finance_director")) {
        throw new ForbiddenException("公司自有本金由财务主管核对登记");
      }
      const rows = await tx.$queryRaw<Array<{ reference: string; occurredAt: Date; amountCents: bigint }>>`
        SELECT bank.reference, bank."occurredAt", bank."amountCents"
        FROM public."jg_registered_fund_verified_own_candidates"(${companyId}) bank
        ORDER BY bank."occurredAt" DESC, bank.reference LIMIT 50
      `;
      return rows.map(row => ({
        value: row.reference,
        occurredOn: chinaDateOnly(row.occurredAt),
        amountYuan: businessAmountFromLegacyCents(row.amountCents)
      }));
    });
  }

  async list(actorId: string, query: ListFundAccountAdvancesQueryDto) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看垫资与借款记录");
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
      const includeCompanyOwned = query.includeCompanyOwned !== "false";
      const statusWhere = query.status
        ? (!includeReversed && query.status === "reversed"
            ? { in: [] as string[] }
            : query.status)
        : (includeReversed ? undefined : { not: "reversed" });

      const rawRows = await tx.registeredFundAdvanceReceipt.findMany({
        where: withDraftOwnerOnlyWhere(
          {
            ...(accountIdFilter ? { accountId: accountIdFilter } : {}),
            ...(query.projectId?.trim() ? { projectId: query.projectId.trim() } : {}),
            ...(statusWhere !== undefined ? { status: statusWhere } : {}),
            ...(query.openingTreatment ? { openingTreatment: query.openingTreatment } : {}),
            ...(includeCompanyOwned ? {} : { companyOwned: null })
          },
          actorId,
          { ownerFields: ["createdByUserId"] }
        ) as Prisma.RegisteredFundAdvanceReceiptWhereInput,
        include: ADVANCE_DETAIL_INCLUDE,
        orderBy: [{ receivedOn: "desc" }, { createdAt: "desc" }],
        take: 200
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      });

      const accountIds = [...new Set(rows.map(row => row.accountId))];
      const receiptIds = rows.map(row => row.id);
      const [contextsByAccountId, activeReturnSourceIds] = await Promise.all([
        this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
        this.loadActivePrincipalReturnReceiptIds(tx, receiptIds)
      ]);

      return {
        items: rows.map(row =>
          this.formatRowView(
            row,
            actorId,
            roles,
            contextsByAccountId.get(row.accountId),
            activeReturnSourceIds.has(row.id)
          )
        )
      };
    });
  }

  async detail(actorId: string, receiptId: string) {
    const id = receiptId.trim();
    if (!id) throw new BadRequestException("请提供有效的垫资/借款记录编号");
    return runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看垫资与借款记录");
      }
      const row = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id },
        include: ADVANCE_DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("垫资/借款记录不存在");
      if (
        !canReadDraftRecord({
          status: row.status,
          actorUserId: actorId,
          ownerUserIds: [row.createdByUserId]
        })
      ) {
        throw new ForbiddenException("当前账号无权查看他人垫资/借款草稿");
      }

      const [contextsByAccountId, activeReturnSourceIds] = await Promise.all([
        this.loadAccountReversalContexts(tx, [row.accountId], actorId, roles),
        this.loadActivePrincipalReturnReceiptIds(tx, [row.id])
      ]);
      return this.formatRowView(
        row,
        actorId,
        roles,
        contextsByAccountId.get(row.accountId),
        activeReturnSourceIds.has(row.id)
      );
    });
  }

  async uploadEvidenceFile(actorId: string, file: DiskOrMemoryUploadedFile | undefined, idempotencyKey?: string) {
    if (!file) throw new BadRequestException("请选择要上传的垫资/借款凭证文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("只有综合部主管、出纳或财务主管可以上传垫资/借款凭证");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  register(actorId: string, input: RegisterFundAccountAdvanceDto) {
    return this.registerReceipt(actorId, { kind: "project_advance", ...this.normalize(input) });
  }

  registerCompanyOwned(actorId: string, input: RegisterCompanyOwnedFundReceiptDto) {
    const ownershipEvidence = input.ownershipEvidence.trim();
    const observationReference = input.observationReference.trim();
    if (!ownershipEvidence || !observationReference || !input.scopeKey.startsWith("company:")) {
      throw new BadRequestException("请选择公司银行入账，并填写自有本金权属的核对依据");
    }
    return this.registerReceipt(actorId, {
      kind: "company_owned",
      scopeKey: input.scopeKey,
      expectedRegistrationId: input.expectedRegistrationId,
      idempotencyKey: input.idempotencyKey,
      ownershipEvidence,
      observationReference
    });
  }

  async confirm(actorId: string, receiptId: string, input: ConfirmFundAccountAdvanceDto) {
    const id = receiptId.trim();
    const reviewNote = input.reviewNote?.trim() ?? "";
    if (!id || !reviewNote) throw new BadRequestException("请填写财务主管复核意见");

    return this.prisma.$transaction(async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.includes("finance_director")) {
        throw new ForbiddenException("只有财务主管可以复核确认待审的历史垫资/借款单据");
      }
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id },
        include: { companyOwned: { select: { receiptId: true } } }
      });
      if (!existing) throw new NotFoundException("垫资/借款记录不存在");
      if (existing.companyOwned) {
        throw new ConflictException("公司自有本金记录不可复核修改");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "confirm",
        "只有待财务主管复核状态的垫资/借款记录可以复核确认"
      );
      if (existing.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后再复核");
      }

      await tx.registeredFundAdvanceReceipt.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          confirmedAt: new Date(),
          confirmedByUserId: actorId,
          reviewNote
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.advance.confirm",
        businessType: "registered_fund_advance_receipt",
        businessId: existing.id,
        metadata: { code: existing.code, revision: existing.revision, reviewNote }
      });

      const updated = await tx.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: existing.id },
        include: ADVANCE_DETAIL_INCLUDE
      });
      const [contextsByAccountId, activeReturnSourceIds] = await Promise.all([
        this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles),
        this.loadActivePrincipalReturnReceiptIds(tx, [updated.id])
      ]);
      return this.formatRowView(
        updated,
        actorId,
        roles,
        contextsByAccountId.get(updated.accountId),
        activeReturnSourceIds.has(updated.id)
      );
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async returnRecord(actorId: string, receiptId: string, input: ReturnFundAccountAdvanceDto) {
    const id = receiptId.trim();
    const returnReason = input.returnReason?.trim() ?? "";
    if (!id || !returnReason) throw new BadRequestException("请填写退回原因");

    let noticeQueued = false;
    const result = await this.prisma.$transaction(async tx => {
      noticeQueued = false;
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.includes("finance_director")) {
        throw new ForbiddenException("只有财务主管可以退回待复核的历史垫资/借款单据");
      }
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id },
        include: { companyOwned: { select: { receiptId: true } } }
      });
      if (!existing) throw new NotFoundException("垫资/借款记录不存在");
      if (existing.companyOwned) {
        throw new ConflictException("公司自有本金记录不可退回修改");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "return",
        "只有待财务主管复核状态的垫资/借款记录可以退回"
      );
      if (existing.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后再处理");
      }

      await tx.registeredFundAdvanceReceipt.update({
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
        action: "fund_account.advance.return",
        businessType: "registered_fund_advance_receipt",
        businessId: existing.id,
        metadata: { code: existing.code, revision: existing.revision, returnReason }
      });

      if (this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queueReturned(tx, {
          reviewKind: "fund_advance_receipt",
          businessId: existing.id,
          revision: existing.revision,
          recipientUserId: existing.createdByUserId,
          actorUserId: actorId
        });
      }

      const updated = await tx.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: existing.id },
        include: ADVANCE_DETAIL_INCLUDE
      });
      const [contextsByAccountId, activeReturnSourceIds] = await Promise.all([
        this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles),
        this.loadActivePrincipalReturnReceiptIds(tx, [updated.id])
      ]);
      return this.formatRowView(
        updated,
        actorId,
        roles,
        contextsByAccountId.get(updated.accountId),
        activeReturnSourceIds.has(updated.id)
      );
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async withdraw(
    actorId: string,
    receiptId: string,
    input?: WithdrawFundAccountAdvanceDto
  ) {
    const id = receiptId.trim();
    if (!id) throw new BadRequestException("请提供有效的垫资/借款记录编号");
    const withdrawReason = input?.reason?.trim() || input?.note?.trim() || null;

    return this.prisma.$transaction(async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权撤回垫资/借款单据");
      }
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id },
        include: { companyOwned: { select: { receiptId: true } } }
      });
      if (!existing) throw new NotFoundException("垫资/借款记录不存在");
      if (existing.companyOwned) {
        throw new ConflictException("公司自有本金记录已通过银行核验锁定，不可撤回");
      }
      if (existing.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原提交人可以撤回待复核的垫资/借款记录");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "withdraw",
        "只有待财务主管复核状态的垫资/借款记录可以撤回"
      );
      if (
        input?.expectedRevision !== undefined &&
        existing.revision !== input.expectedRevision
      ) {
        throw new ConflictException("单据版本已变化，请刷新后再处理");
      }

      await tx.registeredFundAdvanceReceipt.update({
        where: { id: existing.id },
        data: { status: nextStatus }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.advance.withdraw",
        businessType: "registered_fund_advance_receipt",
        businessId: existing.id,
        metadata: {
          code: existing.code,
          revision: existing.revision,
          reason: withdrawReason
        }
      });

      const updated = await tx.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: existing.id },
        include: ADVANCE_DETAIL_INCLUDE
      });
      const [contextsByAccountId, activeReturnSourceIds] = await Promise.all([
        this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles),
        this.loadActivePrincipalReturnReceiptIds(tx, [updated.id])
      ]);
      return this.formatRowView(
        updated,
        actorId,
        roles,
        contextsByAccountId.get(updated.accountId),
        activeReturnSourceIds.has(updated.id)
      );
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async updateDraft(
    actorId: string,
    receiptId: string,
    input: UpdateFundAccountAdvanceDraftDto
  ) {
    const id = receiptId.trim();
    if (!id) throw new BadRequestException("请提供有效的垫资/借款记录编号");
    const normalized = this.normalizeDraft(input);

    return this.prisma.$transaction(async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权编辑垫资/借款草稿");
      }
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id },
        include: { companyOwned: { select: { receiptId: true } } }
      });
      if (!existing) throw new NotFoundException("垫资/借款记录不存在");
      if (existing.companyOwned) {
        throw new ConflictException("公司自有本金记录不可修改");
      }
      if (existing.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可以编辑草稿态的垫资/借款记录");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "edit_draft",
        "只有草稿状态的垫资/借款记录允许保存草稿修改"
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
          company: { select: { isActive: true, name: true } },
          publicCashCustody: { select: { currentCustodianId: true } }
        }
      });
      if (!account || (account.kind === "company" && !account.company?.isActive)) {
        throw rejectedFundAdvanceWithoutWrite("所选资金账户不可用");
      }
      const accountKind = account.kind as "public_cash" | "company";
      const isCustodian =
        accountKind === "public_cash" &&
        resolvePublicCashCustodianFlag(
          roles,
          account.publicCashCustody?.currentCustodianId,
          actorId,
          false
        );
      resolveReceiptCreateGovernance({
        accountKind,
        openingTreatment: "included_in_opening",
        roles,
        isCustodian,
        receiptLabel: "垫资/借款"
      });
      const current = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      if (!current) {
        throw rejectedFundAdvanceWithoutWrite("所选资金账户尚未完成期初登记");
      }

      validateReceiptOpeningDatePolicy({
        receivedOn: normalized.receivedOn,
        openingTreatment: normalized.openingTreatment,
        anchorAsOfDate: current.asOfDate,
        currentBalanceKnown: current.balanceYuan !== null,
        isResubmit: true,
        receiptLabel: "垫资/借款"
      });

      if (normalized.projectId && !await tx.project.findFirst({ where: { id: normalized.projectId, isActive: true }, select: { id: true } })) {
        throw new BadRequestException("所选项目不可用，请重新选择");
      }

      if (normalized.evidenceFileId) {
        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: normalized.evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "垫资/借款",
          keepExistingFileId: existing.evidenceFileId,
          excludeSelf: { table: "RegisteredFundAdvanceReceipt", id: existing.id }
        });
      }

      const contributor = await this.resolveContributor(tx, normalized);
      const fingerprint = createHash("sha256").update(JSON.stringify({
        draftOf: existing.id,
        revision: existing.revision,
        ...normalized
      })).digest("hex");

      await tx.registeredFundAdvanceReceipt.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          openingTreatment: "included_in_opening",
          anchorAsOfDate: current.asOfDate,
          revision: existing.revision,
          accountId: account.id,
          contributorKind: normalized.contributorKind,
          ...contributor,
          projectId: normalized.projectId,
          amountYuan: normalized.amountYuan,
          historicalRepaymentStatus: normalized.historicalRepaymentStatus,
          historicalRepaidYuan: normalized.historicalRepaidYuan,
          receivedOn: normalized.receivedOn,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note,
          payloadFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.advance.update_draft",
        businessType: "registered_fund_advance_receipt",
        businessId: existing.id,
        metadata: { code: existing.code, revision: existing.revision }
      });

      const updated = await tx.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: existing.id },
        include: ADVANCE_DETAIL_INCLUDE
      });
      const [contextsByAccountId, activeReturnSourceIds] = await Promise.all([
        this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles),
        this.loadActivePrincipalReturnReceiptIds(tx, [updated.id])
      ]);
      return this.formatRowView(
        updated,
        actorId,
        roles,
        contextsByAccountId.get(updated.accountId),
        activeReturnSourceIds.has(updated.id)
      );
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async resubmit(actorId: string, receiptId: string, input: ResubmitFundAccountAdvanceDto) {
    const id = receiptId.trim();
    if (!id) throw new BadRequestException("请提供有效的垫资/借款记录编号");
    const normalized = this.normalizeResubmit(input);

    let noticeQueued = false;
    const result = await this.prisma.$transaction(async tx => {
      noticeQueued = false;
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权修改重提垫资/借款单据");
      }
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id },
        include: { companyOwned: { select: { receiptId: true } } }
      });
      if (!existing) throw new NotFoundException("垫资/借款记录不存在");
      if (existing.companyOwned) {
        throw new ConflictException("公司自有本金记录不可修改");
      }
      if (existing.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可以修改重提垫资/借款记录");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "resubmit",
        "只有草稿或已退回状态的垫资/借款记录允许修改重提"
      );
      if (existing.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后重试");
      }

      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: normalized.scopeKey },
        include: {
          company: { select: { isActive: true, name: true } },
          publicCashCustody: { select: { currentCustodianId: true } }
        }
      });
      if (!account || (account.kind === "company" && !account.company?.isActive)) {
        throw rejectedFundAdvanceWithoutWrite("所选资金账户不可用");
      }
      const accountKind = account.kind as "public_cash" | "company";
      const isCustodian =
        accountKind === "public_cash" &&
        resolvePublicCashCustodianFlag(
          roles,
          account.publicCashCustody?.currentCustodianId,
          actorId,
          false
        );
      resolveReceiptCreateGovernance({
        accountKind,
        openingTreatment: "included_in_opening",
        roles,
        isCustodian,
        receiptLabel: "垫资/借款"
      });
      const current = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      if (!current) {
        throw rejectedFundAdvanceWithoutWrite("所选资金账户尚未完成期初登记");
      }

      validateReceiptOpeningDatePolicy({
        receivedOn: normalized.receivedOn,
        openingTreatment: normalized.openingTreatment,
        anchorAsOfDate: current.asOfDate,
        currentBalanceKnown: current.balanceYuan !== null,
        isResubmit: true,
        receiptLabel: "垫资/借款"
      });

      if (normalized.projectId && !await tx.project.findFirst({ where: { id: normalized.projectId, isActive: true }, select: { id: true } })) {
        throw new BadRequestException("所选项目不可用，请重新选择");
      }

      if (normalized.evidenceFileId) {
        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: normalized.evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "垫资/借款",
          keepExistingFileId: existing.evidenceFileId,
          excludeSelf: { table: "RegisteredFundAdvanceReceipt", id: existing.id }
        });
      }

      const contributor = await this.resolveContributor(tx, normalized);
      const nextRevision = existing.revision + 1;
      const fingerprint = createHash("sha256").update(JSON.stringify({
        resubmitOf: existing.id,
        revision: nextRevision,
        ...normalized
      })).digest("hex");

      await tx.registeredFundAdvanceReceipt.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          openingTreatment: "included_in_opening",
          anchorAsOfDate: current.asOfDate,
          revision: nextRevision,
          accountId: account.id,
          contributorKind: normalized.contributorKind,
          ...contributor,
          projectId: normalized.projectId,
          amountYuan: normalized.amountYuan,
          historicalRepaymentStatus: normalized.historicalRepaymentStatus,
          historicalRepaidYuan: normalized.historicalRepaidYuan,
          receivedOn: normalized.receivedOn,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note,
          ...CLEARED_SIX_STATE_RETURN_FIELDS,
          payloadFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.advance.resubmit",
        businessType: "registered_fund_advance_receipt",
        businessId: existing.id,
        metadata: { code: existing.code, revision: nextRevision, previousStatus: existing.status }
      });

      if (this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
          reviewKind: "fund_advance_receipt",
          businessId: existing.id,
          revision: nextRevision,
          actorUserId: actorId
        });
      }

      const updated = await tx.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: existing.id },
        include: ADVANCE_DETAIL_INCLUDE
      });
      const [contextsByAccountId, activeReturnSourceIds] = await Promise.all([
        this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles),
        this.loadActivePrincipalReturnReceiptIds(tx, [updated.id])
      ]);
      return this.formatRowView(
        updated,
        actorId,
        roles,
        contextsByAccountId.get(updated.accountId),
        activeReturnSourceIds.has(updated.id)
      );
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async cancel(actorId: string, receiptId: string, input?: CancelFundAccountAdvanceDto) {
    const id = receiptId.trim();
    if (!id) throw new BadRequestException("请提供有效的垫资/借款记录编号");
    const rawCancelReason = input?.cancelReason?.trim() || input?.reason?.trim() || "";

    return this.prisma.$transaction(async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权作废放弃垫资/借款单据");
      }
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id },
        include: { companyOwned: { select: { receiptId: true } } }
      });
      if (!existing) throw new NotFoundException("垫资/借款记录不存在");
      if (existing.companyOwned) {
        throw new ConflictException("公司自有本金记录不可作废");
      }
      if (existing.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可以作废放弃垫资/借款记录");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "cancel",
        "只有草稿或已退回状态的垫资/借款记录可以作废放弃"
      );
      if (
        input?.expectedRevision !== undefined &&
        existing.revision !== input.expectedRevision
      ) {
        throw new ConflictException("单据版本已变化，请刷新后再处理");
      }

      const cancelReason =
        rawCancelReason ||
        (existing.status === "draft" ? "发起人放弃草稿" : "发起人作废放弃");

      await tx.registeredFundAdvanceReceipt.update({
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
        action: "fund_account.advance.cancel",
        businessType: "registered_fund_advance_receipt",
        businessId: existing.id,
        metadata: {
          code: existing.code,
          revision: existing.revision,
          previousStatus: existing.status,
          cancelReason
        }
      });

      const updated = await tx.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: existing.id },
        include: ADVANCE_DETAIL_INCLUDE
      });
      const [contextsByAccountId, activeReturnSourceIds] = await Promise.all([
        this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles),
        this.loadActivePrincipalReturnReceiptIds(tx, [updated.id])
      ]);
      return this.formatRowView(
        updated,
        actorId,
        roles,
        contextsByAccountId.get(updated.accountId),
        activeReturnSourceIds.has(updated.id)
      );
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async reverse(actorId: string, receiptId: string, input: ReverseFundAccountAdvanceDto) {
    const id = receiptId.trim();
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

    const fingerprint = createHash("sha256").update(JSON.stringify({
      id,
      reason,
      expectedRegistrationId,
      idempotencyKey
    })).digest("hex");

    const run = (onlyReplay: boolean) => this.prisma.$transaction(async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.includes("comprehensive_director") && !roles.includes("finance_director")) {
        throw new ForbiddenException("仅公共现金在任保管人（综合部主管）或财务主管可以冲销垫资/借款记录");
      }

      const replay = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { reversalIdempotencyKey: idempotencyKey },
        include: { reversalRegistration: { select: { balanceYuan: true } } }
      });
      if (replay) {
        if (replay.id !== id || replay.reversedByUserId !== actorId || replay.reversalReason !== reason) {
          throw new ConflictException("同一冲销凭据不能用于不同的冲销操作");
        }
        return {
          id: replay.id,
          code: replay.code,
          status: "reversed" as const,
          openingTreatment: replay.openingTreatment as FundReceiptOpeningTreatment,
          reversedAt: replay.reversedAt!.toISOString(),
          reversalRegistrationId: replay.reversalRegistrationId,
          registeredBalanceYuan: replay.reversalRegistration?.balanceYuan?.toFixed(4) ?? null
        };
      }
      if (onlyReplay) throw new ConflictException("冲销状态已变化，请刷新核对");

      // Acquire locks in canonical global order:
      // RegisteredPrincipalContributorLock -> RegisteredPrincipalReturnSource -> RegisteredFundAdvanceReceipt
      const headerForLock = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id },
        select: {
          contributorKey: true,
          contributorKind: true,
          contributorId: true,
          contributorNameSnapshot: true
        }
      });
      const lockContributorKey =
        headerForLock?.contributorKey ??
        (headerForLock && headerForLock.contributorKind !== "unknown"
          ? tryBuildContributorKey({
              contributorKind: headerForLock.contributorKind as PrincipalContributorKind,
              contributorId: headerForLock.contributorId,
              contributorName: headerForLock.contributorNameSnapshot
            })
          : null);
      if (lockContributorKey) {
        await acquireContributorLock(tx, lockContributorKey);
      }
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO public."RegisteredPrincipalReturnSource" ("kind", "sourceId", "writeRevision")
        VALUES ('advance_receipt', ${id}, 1)
        ON CONFLICT ("kind", "sourceId") DO UPDATE
        SET "writeRevision" = "RegisteredPrincipalReturnSource"."writeRevision" + 1
      `);
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM public."RegisteredFundAdvanceReceipt" WHERE id = ${id} FOR UPDATE
      `);

      const existing = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id },
        include: {
          companyOwned: { select: { receiptId: true } },
          registration: { select: { id: true, version: true } },
          account: {
            include: {
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          }
        }
      });
      if (!existing) throw new NotFoundException("垫资/借款记录不存在");
      if (existing.companyOwned) {
        throw new ConflictException("公司自有本金记录已通过银行核验锁定，不可修改或冲销");
      }
      if (existing.status !== "reversed" && existing.reversedAt !== null) {
        throw new ConflictException("该笔垫资/借款记录已冲销，请勿重复操作");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "reverse",
        (status) =>
          status === "reversed"
            ? "该笔垫资/借款记录已冲销，请勿重复操作"
            : "只有已生效的垫资/借款记录可以执行冲销作废"
      );

      const accountKind = existing.account.kind as "public_cash" | "company";
      const isCustodian =
        accountKind === "public_cash" &&
        isActivePublicCashCustodian(roles, existing.account.publicCashCustody?.currentCustodianId, actorId);
      assertReceiptReversalAuthority({
        accountKind,
        roles,
        isCustodian,
        receiptLabel: "垫资/借款"
      });

      await this.auth.confirmPassword(actorId, confirmationPassword, tx);

      const activeApplication = await tx.registeredPrincipalReturnApplication.findFirst({
        where: {
          sourceKind: "advance_receipt",
          sourceId: existing.id,
          status: { notIn: ["rejected", "withdrawn", "abandoned", "draft"] }
        },
        select: { id: true }
      });
      if (activeApplication) {
        throw rejectedFundAdvanceWithoutWrite("该笔垫资已发起有效本金归还申请，不能直接冲销");
      }

      const contributorKey =
        lockContributorKey ??
        existing.contributorKey ??
        (existing.contributorKind !== "unknown"
          ? tryBuildContributorKey({
              contributorKind: existing.contributorKind as PrincipalContributorKind,
              contributorId: existing.contributorId,
              contributorName: existing.contributorNameSnapshot
            })
          : null);
      const existingEffectivePrincipal =
        existing.historicalRepaymentStatus === "full"
          ? new RegisteredBalanceDecimal(0)
          : RegisteredBalanceDecimal.max(
              new RegisteredBalanceDecimal(0),
              new RegisteredBalanceDecimal(existing.amountYuan.toFixed(4)).minus(
                existing.historicalRepaidYuan.toFixed(4)
              )
            );
      if (contributorKey && existingEffectivePrincipal.gt(0)) {
        const activeBilateralOffsets =
          typeof tx.loanBilateralOffsetRecord?.findMany === "function"
            ? await tx.loanBilateralOffsetRecord.findMany({
                where: {
                  counterpartyKey: contributorKey,
                  status: { in: ["confirmed", "pending_review"] },
                  reversedAt: null
                },
                select: { id: true, status: true, amountYuan: true }
              })
            : [];
        const activeBilateralTotal = activeBilateralOffsets.reduce(
          (sum, row) => sum.plus(row.amountYuan.toFixed(4)),
          new RegisteredBalanceDecimal(0)
        );
        const backfillClient = tx as unknown as {
          principalRepaymentBackfillRecord?: {
            findMany?: (args: Record<string, unknown>) => Promise<
              Array<{ id: string; status?: string; reversedAt?: Date | null; amountYuan: Prisma.Decimal }>
            >;
          };
        };
        const confirmedBackfills =
          typeof backfillClient.principalRepaymentBackfillRecord?.findMany === "function"
            ? await backfillClient.principalRepaymentBackfillRecord.findMany({
                where: {
                  contributorKey,
                  status: "confirmed",
                  reversedAt: null
                },
                select: { id: true, status: true, reversedAt: true, amountYuan: true }
              })
            : [];
        const confirmedBackfillTotal = confirmedBackfills
          .filter((row) => (row.status === undefined || row.status === "confirmed") && !row.reversedAt)
          .reduce(
            (sum, row) => sum.plus(row.amountYuan.toFixed(4)),
            new RegisteredBalanceDecimal(0)
          );

        if (activeBilateralTotal.gt(0) || confirmedBackfillTotal.gt(0)) {
          const snapshot = await loadSingleInboundRollingSnapshotWithBilateralOffsets(
            tx,
            contributorKey
          );
          const remainingPrincipalAfter = new RegisteredBalanceDecimal(
            snapshot.ledger.summary.totalPrincipalYuan
          ).minus(existingEffectivePrincipal);
          const formalOccupied = new RegisteredBalanceDecimal(
            snapshot.ledger.summary.totalFormalOccupiedYuan
          );
          // totalBackfillRepaidYuan in snapshot.ledger.summary already combines confirmed backfills + confirmed bilateral offsets.
          const confirmedBackfillAndBilateral = new RegisteredBalanceDecimal(
            snapshot.ledger.summary.totalBackfillRepaidYuan
          );
          const pendingBilateral = new RegisteredBalanceDecimal(
            snapshot.bilateralSummary.totalPendingYuan
          );
          const requiredCoverageWithBilateral = formalOccupied
            .plus(confirmedBackfillAndBilateral)
            .plus(pendingBilateral);

          if (activeBilateralTotal.gt(0) && remainingPrincipalAfter.lt(requiredCoverageWithBilateral)) {
            throw rejectedFundAdvanceWithoutWrite(
              "该出资方存在已确认或待复核的同人双向显式互抵记录，冲销本笔垫资后剩余有效借入本金将不足以覆盖既有归还占用、补录已还与双向互抵金额合计，请先冲销或退回对应记录后再操作"
            );
          }
          if (
            confirmedBackfillTotal.gt(0) &&
            formalOccupied.gt(0) &&
            remainingPrincipalAfter.lt(formalOccupied.plus(confirmedBackfillTotal))
          ) {
            throw rejectedFundAdvanceWithoutWrite(
              "该出资方存在已确认本金归还补录与正式归还申请占用，冲销本笔垫资后剩余有效借入本金将不足以覆盖既有归还合计，请先处理对应归还记录后再操作"
            );
          }
        }
      }

      const reversedAt = new Date();
      let reversalRegistrationId: string | null = null;
      let registeredBalanceYuan: string | null = null;

      if (existing.openingTreatment === "post_opening_add") {
        if (!expectedRegistrationId) {
          throw new BadRequestException("冲销核对后实收垫资必须核对最新余额登记版本");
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
          throw rejectedFundAdvanceWithoutWrite("请先完成该账户的余额更正复核");
        }
        if (!current || current.balanceYuan === null) {
          throw rejectedFundAdvanceWithoutWrite("资金账户余额待核对，暂不可冲销");
        }
        if (current.id !== expectedRegistrationId) {
          throw rejectedFundAdvanceWithoutWrite("资金登记版本已变化，请刷新后重新确认冲销");
        }

        const originVersion = existing.registration?.version ?? null;
        if (originVersion !== null && await hasSubsequentConfirmedCorrection(tx, existing.accountId, originVersion)) {
          throw rejectedFundAdvanceWithoutWrite(POST_OPENING_CORRECTION_BLOCKED_MESSAGE);
        }

        const [available, allBatches] = await Promise.all([
          availableRegisteredBalance(tx, current),
          tx.fundAccountSourceBatch.findMany({
            where: { registration: { accountId: existing.accountId } },
            select: { id: true, previousSourceBatchId: true }
          })
        ]);
        const debitYuan = new RegisteredBalanceDecimal(existing.amountYuan.toFixed(4));
        const evaluation = evaluatePostOpeningReceiptReversal({
          currentConfirmed: current,
          available,
          pendingReview: false,
          lineageBatches: allBatches,
          originRegistrationVersion: originVersion,
          maxConfirmedCorrectionVersion: null,
          sourceBatchId: existing.sourceBatchId,
          expectedDebitYuan: debitYuan,
          receiptLabel: "垫资/借款"
        });
        if (!evaluation.reversible) {
          throw rejectedFundAdvanceWithoutWrite(evaluation.blockedReason);
        }

        const nextBalanceYuan = new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).minus(debitYuan);
        if (nextBalanceYuan.lt(0)) {
          throw rejectedFundAdvanceWithoutWrite("冲销后资金余额不能为负，请先核对资金流水");
        }

        const reversalRegistration = await tx.fundAccountBalanceRegistration.create({
          data: {
            accountId: existing.accountId,
            previousRegistrationId: current.id,
            version: latest!.version + 1,
            kind: "advance_reversal",
            status: "confirmed",
            balanceYuan: nextBalanceYuan,
            coveredExecutionIds: current.coveredExecutionIds,
            asOfDate: current.asOfDate,
            evidenceReference: `冲销 ${existing.code}：${reason}`,
            reconciliationNote: `冲销垫资/借款登记（${existing.code}）`,
            reason: `垫资/借款冲销（${existing.code}）：${reason}`,
            idempotencyKey: `fund-advance-rev:${idempotencyKey}`,
            payloadFingerprint: fingerprint,
            createdByUserId: actorId,
            confirmedByUserId: actorId,
            confirmedAt: reversedAt
          }
        });

        await tx.fundAccountSourceBatch.createMany({
          data: current.sources.map(source => ({
            registrationId: reversalRegistration.id,
            lineNo: source.lineNo,
            previousSourceBatchId: source.id,
            sourceStatus: source.sourceStatus,
            sourceName: source.sourceName,
            projectStatus: source.projectStatus,
            projectId: source.projectId,
            amountYuan: source.id === evaluation.targetBatchId
              ? new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(debitYuan)
              : source.amountYuan
          }))
        });

        reversalRegistrationId = reversalRegistration.id;
        registeredBalanceYuan = reversalRegistration.balanceYuan!.toFixed(4);
      }

      const updated = await tx.registeredFundAdvanceReceipt.update({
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
        action: "fund_account.advance.reverse",
        businessType: "registered_fund_advance_receipt",
        businessId: updated.id,
        metadata: {
          code: updated.code,
          openingTreatment: updated.openingTreatment,
          accountId: updated.accountId,
          projectId: updated.projectId,
          amountYuan: updated.amountYuan.toFixed(4),
          reversalReason: reason,
          reversalRegistrationId
        }
      });

      if (reversalRegistrationId) {
        await tx.$executeRaw`
          SET CONSTRAINTS public."FundAccountBalanceRegistration_advance_reversal",
            public."RegisteredFundAdvanceReceipt_reversal_check" IMMEDIATE
        `;
      } else {
        await tx.$executeRaw`
          SET CONSTRAINTS public."RegisteredFundAdvanceReceipt_reversal_check" IMMEDIATE
        `;
      }

      return {
        id: updated.id,
        code: updated.code,
        status: "reversed" as const,
        openingTreatment: updated.openingTreatment as FundReceiptOpeningTreatment,
        reversedAt: reversedAt.toISOString(),
        reversalRegistrationId,
        registeredBalanceYuan
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    try {
      return await run(false);
    } catch (error) {
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) ||
        isSerializationConflictError(error)
      ) {
        return run(true);
      }
      throw error;
    }
  }

  private async registerReceipt(actorId: string, command: (
    | ({ kind: "project_advance" } & ReturnType<FundAccountAdvanceService["normalize"]>)
    | ({ kind: "company_owned" } & RegisterCompanyOwnedFundReceiptDto)
  )) {
    const fingerprintInput =
      command.kind === "project_advance"
        ? {
            kind: command.kind,
            scopeKey: command.scopeKey,
            expectedRegistrationId: command.expectedRegistrationId,
            openingTreatment: command.openingTreatment,
            idempotencyKey: command.idempotencyKey,
            amountYuan: command.amountYuan,
            historicalRepaymentStatus: command.historicalRepaymentStatus,
            historicalRepaidYuan: command.historicalRepaidYuan,
            contributorKind: command.contributorKind,
            contributorId: command.contributorId,
            contributorName: command.contributorName,
            projectId: command.projectId,
            receivedOn: command.receivedOn,
            evidenceReference: command.evidenceReference,
            evidenceFileId: command.evidenceFileId,
            note: command.note
          }
        : command;
    const fingerprint = createHash("sha256").update(JSON.stringify(fingerprintInput)).digest("hex");

    let noticeQueued = false;
    const run = (onlyReplay: boolean) => this.prisma.$transaction(async tx => {
      noticeQueued = false;
      const roles = await this.activeRoles(tx, actorId);
      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: command.scopeKey },
        include: {
          company: { select: { isActive: true, name: true } },
          publicCashCustody: { select: { currentCustodianId: true } }
        }
      });
      if (command.kind === "company_owned") {
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException("公司自有本金由财务主管核对登记");
        }
      } else {
        if (!roles.some(role => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前公司级岗位无权登记垫资/借款");
        }
      }

      const replay = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { idempotencyKey: command.idempotencyKey },
        include: { registration: { select: { balanceYuan: true } } }
      });
      if (replay) {
        if (replay.createdByUserId !== actorId || replay.accountId !== account?.id || replay.payloadFingerprint !== fingerprint) {
          throw new ConflictException("同一提交凭据不能用于不同的垫资到账");
        }
        return this.receiptView(replay, replay.registration?.balanceYuan ?? null);
      }
      if (onlyReplay) throw new ConflictException("登记状态已变化，请保留原提交凭据核对");
      if (!account) throw rejectedFundAdvanceWithoutWrite("账户余额待核对，请先登记或确认余额后再办理垫资到账");
      if (account.kind === "company" && !account.company?.isActive) {
        throw rejectedFundAdvanceWithoutWrite("所选公司已停用，不能登记新的垫资到账");
      }

      const openingTreatment: FundReceiptOpeningTreatment =
        command.kind === "company_owned" ? "post_opening_add" : command.openingTreatment;
      const accountKind = account.kind as "public_cash" | "company";
      const isCustodian =
        accountKind === "public_cash" &&
        resolvePublicCashCustodianFlag(
          roles,
          account.publicCashCustody?.currentCustodianId,
          actorId,
          command.kind === "project_advance" && openingTreatment === "post_opening_add"
        );

      const governance =
        command.kind === "company_owned"
          ? { directConfirm: true, requiresPassword: false, actorTrack: "finance_director" as const }
          : resolveReceiptCreateGovernance({
              accountKind,
              openingTreatment,
              roles,
              isCustodian,
              receiptLabel: "垫资/借款"
            });

      const current = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: true }
      });
      if (!current) {
        throw rejectedFundAdvanceWithoutWrite("账户余额待核对，请先登记或确认余额后再办理垫资到账");
      }

      if (command.kind === "project_advance") {
        validateReceiptOpeningDatePolicy({
          receivedOn: command.receivedOn,
          openingTreatment,
          anchorAsOfDate: current.asOfDate,
          currentBalanceKnown: current.balanceYuan !== null,
          receiptLabel: "垫资/借款",
          onBalanceUnknownError: rejectedFundAdvanceWithoutWrite
        });

        if (governance.requiresPassword) {
          if (!command.confirmationPassword?.trim()) {
            throw new BadRequestException("直接生效历史垫资/借款补录必须输入本人当前密码二次确认");
          }
          await this.auth.confirmPassword(actorId, command.confirmationPassword, tx);
        }
      }

      const ownership =
        command.kind === "company_owned"
          ? await this.companyBankInflow(tx, command, account.companyEntityId!)
          : null;
      const request =
        command.kind === "project_advance"
          ? command
          : {
              ...command,
              openingTreatment: "post_opening_add" as const,
              projectId: null,
              contributorKind: "company" as const,
              contributorId: account.companyEntityId,
              contributorName: null,
              evidenceReference: command.ownershipEvidence,
              evidenceFileId: null,
              note: null,
              receivedOn: chinaDateOnly(ownership!.occurredAt),
              amountYuan: businessAmountFromLegacyCents(ownership!.amountCents)!,
              historicalRepaymentStatus: "unrepaid" as const,
              historicalRepaidYuan: "0.0000"
            };

      if (command.kind === "company_owned" && request.receivedOn < current.asOfDate) {
        throw rejectedFundAdvanceWithoutWrite(
          `公司自有本金银行入账日期（${request.receivedOn}）早于该账户最近余额核对日期（${current.asOfDate}），该笔到账已包含在当前核对余额内，不可重复入账`
        );
      }

      if (request.projectId && !await tx.project.findFirst({ where: { id: request.projectId, isActive: true }, select: { id: true } })) {
        throw new BadRequestException("所选项目不可用，请重新选择");
      }

      if (request.evidenceFileId) {
        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: request.evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "垫资/借款"
        });
      }

      const contributor = await this.resolveContributor(tx, request);
      const code = await this.nextCode(tx, request.receivedOn);
      const now = new Date();
      let anchorAsOfDate = current.asOfDate;
      let registrationId: string | null = null;
      let sourceBatchId: string | null = null;
      let registeredBalanceYuan: Prisma.Decimal | null = null;

      if (openingTreatment === "post_opening_add") {
        if (!request.expectedRegistrationId) {
          throw new BadRequestException("核对后实收垫资必须核对最新余额登记版本");
        }
        await tx.registeredFundAccount.update({
          where: { id: account.id },
          data: { writeRevision: { increment: 1 } }
        });
        if (account.kind === "public_cash") {
          await assertPublicCashCustodian(tx, account.id, actorId);
        }
        const lockedCurrent = await tx.fundAccountBalanceRegistration.findFirst({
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
          throw rejectedFundAdvanceWithoutWrite("请先完成该账户的余额更正复核");
        }
        if (!lockedCurrent) {
          throw rejectedFundAdvanceWithoutWrite("账户余额待核对，请先登记或确认余额后再办理垫资到账");
        }
        if (command.kind === "project_advance") {
          validateReceiptOpeningDatePolicy({
            receivedOn: request.receivedOn,
            openingTreatment: "post_opening_add",
            anchorAsOfDate: lockedCurrent.asOfDate,
            currentBalanceKnown: lockedCurrent.balanceYuan !== null,
            receiptLabel: "垫资/借款",
            onBalanceUnknownError: rejectedFundAdvanceWithoutWrite
          });
        } else if (request.receivedOn < lockedCurrent.asOfDate) {
          throw rejectedFundAdvanceWithoutWrite(
            `公司自有本金银行入账日期（${request.receivedOn}）早于该账户最近余额核对日期（${lockedCurrent.asOfDate}），该笔到账已包含在当前核对余额内，不可重复入账`
          );
        }
        const plan = planRegisteredFundAdvance(lockedCurrent, request.expectedRegistrationId, {
          ...request,
          ...contributor
        });
        const registration = await tx.fundAccountBalanceRegistration.create({
          data: {
            accountId: account.id,
            previousRegistrationId: plan.previousRegistrationId,
            version: latest!.version + 1,
            kind: "advance_receipt",
            status: "confirmed",
            balanceYuan: plan.balanceYuan,
            coveredExecutionIds: plan.coveredExecutionIds,
            asOfDate: lockedCurrent.asOfDate,
            evidenceReference: request.evidenceReference,
            reconciliationNote: "追加已确认的到账本金",
            reason: ownership ? "公司自有本金到账" : "项目垫资到账",
            idempotencyKey: `fund-advance:${request.idempotencyKey}`,
            payloadFingerprint: fingerprint,
            createdByUserId: actorId,
            confirmedByUserId: actorId,
            confirmedAt: now
          }
        });
        const original = await tx.fundAccountSourceBatch.create({
          data: { ...plan.originalSource, registrationId: registration.id }
        });
        if (plan.sources.length) {
          await tx.fundAccountSourceBatch.createMany({
            data: plan.sources.map(source => ({ ...source, registrationId: registration.id }))
          });
        }
        anchorAsOfDate = lockedCurrent.asOfDate;
        registrationId = registration.id;
        sourceBatchId = original.id;
        registeredBalanceYuan = registration.balanceYuan;
      }

      const status = initialSixStateReviewStatus({
        directConfirm: governance.directConfirm
      });
      const reviewNote =
        openingTreatment === "included_in_opening" && governance.directConfirm
          ? governance.actorTrack === "custodian"
            ? "公共现金在任保管人经密码二次确认直接生效历史垫资/借款补录"
            : "财务主管经密码二次确认直接生效历史垫资/借款补录"
          : null;

      const receipt = await tx.registeredFundAdvanceReceipt.create({
        data: {
          code,
          status,
          openingTreatment,
          anchorAsOfDate,
          revision: 1,
          ...contributor,
          contributorKind: request.contributorKind,
          accountId: account.id,
          registrationId,
          sourceBatchId,
          projectId: request.projectId,
          amountYuan: request.amountYuan,
          historicalRepaymentStatus: request.historicalRepaymentStatus,
          historicalRepaidYuan: request.historicalRepaidYuan,
          receivedOn: request.receivedOn,
          evidenceReference: request.evidenceReference,
          evidenceFileId: request.evidenceFileId,
          note: request.note,
          custodianUserId: account.kind === "public_cash" && isCustodian ? actorId : null,
          createdByUserId: actorId,
          confirmedAt: governance.directConfirm ? now : null,
          confirmedByUserId: governance.directConfirm ? actorId : null,
          reviewNote,
          idempotencyKey: request.idempotencyKey,
          payloadFingerprint: fingerprint
        }
      });

      if (ownership && command.kind === "company_owned") {
        await tx.registeredFundCompanyOwnedReceipt.create({
          data: {
            receiptId: receipt.id,
            companyId: account.companyEntityId!,
            observationId: ownership.id,
            ownershipEvidence: command.ownershipEvidence
          }
        });
      }

      const auditAction = ownership
        ? "fund_account.company_owned.receipt"
        : openingTreatment === "post_opening_add"
          ? "fund_account.advance.receipt"
          : governance.directConfirm
            ? "fund_account.advance.create_direct_confirm"
            : "fund_account.advance.submit";

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: auditAction,
        businessType: "registered_fund_advance_receipt",
        businessId: receipt.id,
        metadata: {
          code: receipt.code,
          status: receipt.status,
          openingTreatment: receipt.openingTreatment,
          anchorAsOfDate: receipt.anchorAsOfDate,
          accountId: account.id,
          projectId: receipt.projectId,
          amountYuan: request.amountYuan,
          historicalRepaymentStatus: request.historicalRepaymentStatus,
          historicalRepaidYuan: request.historicalRepaidYuan,
          evidenceFileId: request.evidenceFileId,
          directConfirm: governance.directConfirm
        }
      });

      if (registrationId) {
        await tx.$executeRaw`
          SET CONSTRAINTS public."FundAccountBalanceRegistration_advance_receipt",
            public."RegisteredFundAdvanceReceipt_registration" IMMEDIATE
        `;
      }
      if (receipt.status === "pending_review" && this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
          reviewKind: "fund_advance_receipt",
          businessId: receipt.id,
          revision: receipt.revision,
          actorUserId: actorId
        });
      }

      return this.receiptView(receipt, registeredBalanceYuan);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    try {
      const result = await run(false);
      if (noticeQueued) void this.reviewNotifications?.afterCommit();
      return result;
    } catch (error) {
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) ||
        isSerializationConflictError(error)
      ) {
        const result = await run(true);
        if (noticeQueued) void this.reviewNotifications?.afterCommit();
        return result;
      }
      throw error;
    }
  }

  private async companyBankInflow(tx: Tx, input: RegisterCompanyOwnedFundReceiptDto, companyId: string) {
    const [observation] = await tx.$queryRaw<Array<{ id: string; occurredAt: Date; amountCents: bigint }>>`
      SELECT bank.id, bank."occurredAt", bank."amountCents"
      FROM public."jg_registered_fund_verified_own_candidates"(${companyId}) bank
      WHERE bank.reference = ${input.observationReference}
    `;
    if (!observation) {
      throw rejectedFundAdvanceWithoutWrite("该银行入账未核验、不属于该公司或已被认领，请核对原记录");
    }
    return observation;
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

    await Promise.all(accounts.map(async account => {
      const currentConfirmed = account.registrations[0] ?? null;
      const [pendingReviewCount, latestCorrection, lineageBatches, available] = await Promise.all([
        tx.fundAccountBalanceRegistration.count({
          where: { accountId: account.id, status: "pending_review" }
        }),
        tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id, status: "confirmed", kind: "correction" },
          orderBy: { version: "desc" },
          select: { version: true }
        }),
        tx.fundAccountSourceBatch.findMany({
          where: { registration: { accountId: account.id } },
          select: { id: true, previousSourceBatchId: true }
        }),
        currentConfirmed ? availableRegisteredBalance(tx, currentConfirmed) : Promise.resolve(null)
      ]);
      const isCustodian =
        account.kind === "public_cash" &&
        isActivePublicCashCustodian(roles, account.publicCashCustody?.currentCustodianId, actorId);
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
    }));

    return result;
  }

  private async loadActivePrincipalReturnReceiptIds(
    tx: Tx,
    receiptIds: readonly string[]
  ): Promise<Set<string>> {
    if (!receiptIds.length) return new Set();
    const rows = await tx.registeredPrincipalReturnApplication.findMany({
      where: {
        sourceKind: "advance_receipt",
        sourceId: { in: [...receiptIds] },
        status: { notIn: ["rejected", "withdrawn", "abandoned", "draft"] }
      },
      select: { sourceId: true }
    });
    return new Set(rows.map(row => row.sourceId));
  }

  private formatRowView(
    row: AdvanceRowWithRelations,
    actorId: string,
    roles: readonly RoleKey[],
    context: AccountReversalContext | undefined,
    hasActivePrincipalReturn: boolean
  ) {
    const status = row.status as FundAdvanceStatus;
    const openingTreatment = row.openingTreatment as FundReceiptOpeningTreatment;
    const historicalRepaymentStatus = row.historicalRepaymentStatus as FundAdvanceHistoricalRepaymentStatus;
    const isCompanyOwned = Boolean(row.companyOwned);
    const isFinanceDirector = roles.includes("finance_director");
    const isCreator = row.createdByUserId === actorId;
    const accountKind = row.account.kind as "public_cash" | "company";
    const hasReverseRole = canActorReverseReceipt({
      accountKind,
      roles,
      isCustodian: context?.isCustodian ?? false
    });

    let reversible = false;
    let reverseBlockedReason: string | null = null;
    if (isCompanyOwned) {
      reverseBlockedReason = "公司自有本金记录已通过银行核验锁定，不可修改或冲销";
    } else if (status === "reversed") {
      reverseBlockedReason = "该笔记录已冲销";
    } else if (status !== "confirmed") {
      reverseBlockedReason = "仅已生效记录支持冲销作废";
    } else if (!hasReverseRole) {
      reverseBlockedReason =
        accountKind === "public_cash"
          ? "公共现金垫资/借款仅允许当前在任保管人（综合部主管）或财务主管冲销作废"
          : "公司资金账户垫资/借款仅允许财务主管冲销作废";
    } else if (hasActivePrincipalReturn) {
      reverseBlockedReason = "该笔垫资已发起有效本金归还申请，不能直接冲销";
    } else if (openingTreatment === "included_in_opening") {
      reversible = true;
    } else {
      const evaluation = evaluatePostOpeningReceiptReversal({
        currentConfirmed: context?.currentConfirmed ?? null,
        available: context?.available ?? null,
        pendingReview: context?.pendingReview ?? false,
        lineageBatches: context?.lineageBatches ?? [],
        originRegistrationVersion: row.registration?.version ?? null,
        maxConfirmedCorrectionVersion: context?.maxConfirmedCorrectionVersion ?? null,
        sourceBatchId: row.sourceBatchId,
        expectedDebitYuan: new RegisteredBalanceDecimal(row.amountYuan.toFixed(4)),
        receiptLabel: "垫资/借款"
      });
      reversible = evaluation.reversible;
      reverseBlockedReason = evaluation.blockedReason;
    }

    const remainingPrincipal = new RegisteredBalanceDecimal(row.amountYuan.toFixed(4)).minus(
      row.historicalRepaidYuan.toFixed(4)
    );

    return {
      id: row.id,
      code: row.code,
      status,
      statusLabel: FUND_ADVANCE_STATUS_LABELS[status] ?? status,
      openingTreatment,
      openingTreatmentLabel: FUND_RECEIPT_OPENING_TREATMENT_LABELS[openingTreatment] ?? openingTreatment,
      anchorAsOfDate: row.anchorAsOfDate,
      revision: row.revision,
      accountId: row.accountId,
      scopeKey: row.account.scopeKey,
      accountKind,
      accountName: accountKind === "public_cash" ? "公共现金" : (row.account.company?.name ?? row.account.scopeKey),
      companyEntityId: row.account.companyEntityId,
      registrationId: row.registrationId,
      currentAccountRegistrationId: context?.currentConfirmed?.id ?? null,
      sourceBatchId: row.sourceBatchId,
      isCompanyOwned,
      contributorKind: row.contributorKind as FundAdvanceContributorKind,
      contributorKey:
        (row as { contributorKey?: string | null }).contributorKey ??
        (row.contributorKind !== "unknown"
          ? tryBuildContributorKey({
              contributorKind: row.contributorKind as PrincipalContributorKind,
              contributorId: row.contributorId,
              contributorName: row.contributorNameSnapshot
            })
          : null),
      contributorId: row.contributorId,
      contributorNameSnapshot: row.contributorNameSnapshot,
      project: row.project,
      projectId: row.projectId,
      amountYuan: row.amountYuan.toFixed(4),
      historicalRepaymentStatus,
      historicalRepaymentStatusLabel: HISTORICAL_REPAYMENT_LABELS[historicalRepaymentStatus] ?? historicalRepaymentStatus,
      historicalRepaidYuan: row.historicalRepaidYuan.toFixed(4),
      remainingPrincipalYuan: remainingPrincipal.gt(0) ? remainingPrincipal.toFixed(4) : "0.0000",
      receivedOn: row.receivedOn,
      evidenceReference: row.evidenceReference,
      evidenceFile: row.evidenceFile,
      note: row.note,
      summary: row.note?.trim() || row.evidenceReference?.trim() || null,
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
      canConfirm: !isCompanyOwned && canSixStateReviewTransition(status, "confirm") && isFinanceDirector,
      canReturn: !isCompanyOwned && canSixStateReviewTransition(status, "return") && isFinanceDirector,
      canWithdraw: !isCompanyOwned && canSixStateReviewTransition(status, "withdraw") && isCreator,
      canEditDraft: !isCompanyOwned && canSixStateReviewTransition(status, "edit_draft") && isCreator,
      canResubmit: !isCompanyOwned && canSixStateReviewTransition(status, "resubmit") && isCreator,
      canCancel: !isCompanyOwned && canSixStateReviewTransition(status, "cancel") && isCreator,
      canReverse: !isCompanyOwned && canSixStateReviewTransition(status, "reverse") && hasReverseRole,
      reversible,
      reverseBlockedReason
    };
  }

  private receiptView(
    receipt: Pick<
      Prisma.RegisteredFundAdvanceReceiptGetPayload<Record<never, never>>,
      | "id"
      | "code"
      | "status"
      | "openingTreatment"
      | "anchorAsOfDate"
      | "revision"
      | "registrationId"
      | "sourceBatchId"
      | "amountYuan"
      | "historicalRepaymentStatus"
      | "historicalRepaidYuan"
      | "idempotencyKey"
      | "contributorKey"
    >,
    balance: Prisma.Decimal | null
  ) {
    return {
      id: receipt.id,
      code: receipt.code,
      status: receipt.status as FundReceiptStatus,
      openingTreatment: receipt.openingTreatment as FundReceiptOpeningTreatment,
      anchorAsOfDate: receipt.anchorAsOfDate,
      revision: receipt.revision,
      idempotencyKey: receipt.idempotencyKey,
      contributorKey: (receipt as { contributorKey?: string | null }).contributorKey ?? null,
      registrationId: receipt.registrationId,
      sourceBatchId: receipt.sourceBatchId,
      amountYuan: receipt.amountYuan.toFixed(4),
      historicalRepaymentStatus: receipt.historicalRepaymentStatus as FundAdvanceHistoricalRepaymentStatus,
      historicalRepaidYuan: receipt.historicalRepaidYuan.toFixed(4),
      registeredBalanceYuan: balance ? balance.toFixed(4) : null
    };
  }

  private activeRoles(tx: Tx, actorId: string) {
    return this.roles.resolveActiveRoleScopesInTransaction(tx, actorId).catch(() => {
      throw new ForbiddenException("当前账号缺少有效公司级资金岗位");
    });
  }

  private normalizeCommonAdvanceFields(input: {
    scopeKey: string;
    openingTreatment: FundReceiptOpeningTreatment;
    contributorKind: FundAdvanceContributorKind;
    contributorId?: string | null;
    contributorName?: string | null;
    projectId?: string | null;
    amountYuan: string;
    historicalRepaymentStatus?: FundAdvanceHistoricalRepaymentStatus;
    historicalRepaidYuan?: string | null;
    receivedOn: string;
    evidenceReference: string;
    evidenceFileId?: string | null;
    note?: string | null;
  }) {
    const evidenceReference = input.evidenceReference.trim();
    if (!evidenceReference) throw new BadRequestException("请填写实际到账核对依据");
    let amountYuan: string | null;
    try {
      amountYuan = normalizeBusinessAmount(input.amountYuan);
      requiredPastChinaDate(input.receivedOn, "到账日期");
    } catch {
      throw new BadRequestException("请核对实际到账日期和四位精度的到账金额");
    }
    if (!amountYuan || amountYuan === "0.0000") {
      throw new BadRequestException("到账金额必须大于零");
    }

    const contributorId = input.contributorId?.trim() || null;
    const contributorName = normalizeContributorName(input.contributorName) || null;
    switch (input.contributorKind) {
      case "company":
      case "construction_enterprise":
        if (!contributorId || contributorName) throw new BadRequestException("请从资料中选择实际出资单位");
        break;
      case "person":
      case "other":
        if (contributorId || !contributorName) throw new BadRequestException("请填写实际出资方姓名或名称");
        break;
      case "unknown":
        if (contributorId || contributorName) throw new BadRequestException("出资方待核对时请勿填写未经核对的姓名或单位");
        if (input.openingTreatment === "included_in_opening") {
          throw new BadRequestException("未归还的历史垫资需计入「待归还本金」，必须明确实际出资方，不能选择「出资方待核对」");
        }
        break;
    }

    if (
      (input.historicalRepaymentStatus !== undefined && input.historicalRepaymentStatus !== "unrepaid") ||
      (input.historicalRepaidYuan !== undefined &&
        input.historicalRepaidYuan !== null &&
        input.historicalRepaidYuan.trim() !== "" &&
        normalizeBusinessAmount(input.historicalRepaidYuan) !== "0.0000")
    ) {
      throw new BadRequestException("新建或重提垫资/借款单不再填写接管前已归还信息，请通过「已归还本金补录」单独登记");
    }

    const historicalRepaymentStatus: FundAdvanceHistoricalRepaymentStatus = "unrepaid";
    const historicalRepaidYuan = "0.0000";

    return {
      scopeKey: input.scopeKey.trim(),
      openingTreatment: input.openingTreatment,
      amountYuan,
      historicalRepaymentStatus,
      historicalRepaidYuan,
      contributorKind: input.contributorKind,
      contributorId,
      contributorName,
      projectId: input.projectId?.trim() || null,
      receivedOn: input.receivedOn,
      evidenceReference,
      evidenceFileId: input.evidenceFileId?.trim() || null,
      note: input.note?.trim() || null
    };
  }

  private normalize(input: RegisterFundAccountAdvanceDto) {
    const openingTreatment: FundReceiptOpeningTreatment = input.openingTreatment ?? "post_opening_add";
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;
    if (openingTreatment === "post_opening_add" && !expectedRegistrationId) {
      throw new BadRequestException("核对后实收垫资必须核对最新余额登记版本");
    }
    return {
      expectedRegistrationId,
      idempotencyKey: input.idempotencyKey.trim(),
      confirmationPassword: input.confirmationPassword,
      ...this.normalizeCommonAdvanceFields({
        ...input,
        openingTreatment
      })
    };
  }

  private normalizeResubmit(input: ResubmitFundAccountAdvanceDto) {
    const openingTreatment: FundReceiptOpeningTreatment = input.openingTreatment ?? "included_in_opening";
    return this.normalizeCommonAdvanceFields({
      ...input,
      openingTreatment
    });
  }

  private normalizeDraft(input: UpdateFundAccountAdvanceDraftDto) {
    const openingTreatment: FundReceiptOpeningTreatment = input.openingTreatment ?? "included_in_opening";
    return this.normalizeCommonAdvanceFields({
      ...input,
      openingTreatment
    });
  }

  private async lockRecordForUpdate(tx: Tx, id: string): Promise<void> {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM public."RegisteredFundAdvanceReceipt" WHERE id = ${id} FOR UPDATE
      `);
    }
  }

  private async resolveContributor(
    tx: Tx,
    request: {
      contributorKind: FundAdvanceContributorKind;
      contributorId: string | null;
      contributorName: string | null;
    }
  ) {
    switch (request.contributorKind) {
      case "unknown":
        return { contributorId: null, contributorNameSnapshot: null, contributorKey: null };
      case "person":
      case "other": {
        const normalizedName = normalizeContributorName(request.contributorName);
        return {
          contributorId: randomUUID(),
          contributorNameSnapshot: normalizedName,
          contributorKey: buildContributorKey({
            contributorKind: request.contributorKind,
            contributorName: normalizedName
          })
        };
      }
      case "company": {
        const company = await tx.companyEntity.findFirst({
          where: { id: request.contributorId!, isActive: true },
          select: { id: true, name: true }
        });
        if (!company) throw new BadRequestException("所选出资公司不可用，请重新选择");
        return {
          contributorId: company.id,
          contributorNameSnapshot: company.name,
          contributorKey: buildContributorKey({
            contributorKind: "company",
            contributorId: company.id
          })
        };
      }
      case "construction_enterprise": {
        const party = await tx.businessParty.findFirst({
          where: { id: request.contributorId!, type: "organization", status: "active" },
          select: { id: true, name: true }
        });
        if (!party) throw new BadRequestException("所选出资单位不可用，请重新选择");
        return {
          contributorId: party.id,
          contributorNameSnapshot: party.name,
          contributorKey: buildContributorKey({
            contributorKind: "construction_enterprise",
            contributorId: party.id
          })
        };
      }
    }
  }

  private async nextCode(tx: Tx, receivedOn: string): Promise<string> {
    const dayTag = receivedOn.replaceAll("-", "") || chinaDateOnly().replaceAll("-", "");
    const prefix = `DZJK-${dayTag}-`;
    return nextDailySequentialCode(tx.registeredFundAdvanceReceipt, prefix);
  }
}
