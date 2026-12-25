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
  buildContributorKey,
  chinaDateOnly,
  normalizeBusinessAmount,
  parseContributorKey,
  requiredPastChinaDate,
  type ContributorRollingPrincipalLedger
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
import { availableRegisteredBalance, RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import {
  acquireContributorLock,
  acquireContributorLocksInOrder,
  loadContributorAutocompleteSuggestions
} from "./contributor-rolling-ledger";
import {
  loadInboundRollingDataWithBilateralOffsets as loadAllContributorRollingData,
  loadSingleInboundRollingSnapshotWithBilateralOffsets as loadSingleContributorRollingSnapshot
} from "../outbound-loan/inbound-bilateral-rolling-ledger";
import { nextDailySequentialCode } from "./fund-account-code";
import { currentFundCompanyRoles } from "./fund-account-duty";
import {
  assertFundVoucherFileBindable,
  resolvePublicCashCustodianFlag
} from "./fund-receipt-opening-policy";
import type {
  AvailableBalanceSnapshot,
  ConfirmedRegistrationSnapshot,
  LineageBatchEdge
} from "./fund-source-batch-occupancy";
import {
  allowedPrincipalBackfillExternalChannel,
  allowedPrincipalBackfillOptionsForAccount,
  assertPrincipalBackfillReversalAuthority,
  canActorReversePrincipalBackfill,
  evaluatePostOpeningPrincipalBackfillReversal,
  normalizeContributorSelection,
  normalizePositivePrincipalAmountYuan,
  normalizePrincipalSourceAllocations,
  normalizeThirdPartyPayeeFields,
  PRINCIPAL_REPAYMENT_CHANNEL_LABELS,
  PRINCIPAL_REPAYMENT_OPENING_TREATMENT_LABELS,
  PRINCIPAL_REPAYMENT_READ_ROLES,
  PRINCIPAL_REPAYMENT_STATUS_LABELS,
  PRINCIPAL_REPAYMENT_WRITE_ROLES,
  resolvePrincipalBackfillConfirmGovernance,
  resolvePrincipalBackfillCreateGovernance,
  validatePrincipalBackfillChannelAndDatePolicy,
  type NormalizedPrincipalAllocationLine
} from "./principal-repayment-backfill-policy";
import {
  CancelPrincipalRepaymentBackfillDto,
  ConfirmPrincipalRepaymentBackfillDto,
  ContributorPrincipalPreviewQueryDto,
  CreatePrincipalRepaymentBackfillDto,
  ListPrincipalRepaymentBackfillsQueryDto,
  ResubmitPrincipalRepaymentBackfillDto,
  ReturnPrincipalRepaymentBackfillDto,
  ReversePrincipalRepaymentBackfillDto,
  UpdatePrincipalRepaymentBackfillDraftDto,
  WithdrawPrincipalRepaymentBackfillDto,
  type PrincipalRepaymentContributorKind,
  type PrincipalRepaymentOpeningTreatment,
  type PrincipalRepaymentPaymentChannel
} from "./principal-repayment-backfill.dto";

const BACKFILL_STATUS_LABELS: Readonly<Record<string, string>> = {
  ...PRINCIPAL_REPAYMENT_STATUS_LABELS,
  draft: "草稿"
};

type Tx = Prisma.TransactionClient;

const DETAIL_INCLUDE = {
  account: {
    select: {
      id: true,
      scopeKey: true,
      kind: true,
      companyEntityId: true,
      company: { select: { name: true } },
      publicCashCustody: { select: { currentCustodianId: true } }
    }
  },
  companyEntity: { select: { id: true, name: true } },
  evidenceFile: {
    select: {
      id: true,
      originalName: true,
      mimeType: true,
      sizeBytes: true
    }
  },
  registration: {
    select: {
      id: true,
      version: true,
      kind: true,
      balanceYuan: true,
      asOfDate: true
    }
  },
  reversalRegistration: {
    select: {
      id: true,
      version: true,
      kind: true,
      balanceYuan: true,
      asOfDate: true
    }
  },
  sourceAllocations: {
    include: {
      sourceBatch: {
        select: {
          id: true,
          lineNo: true,
          sourceStatus: true,
          sourceName: true,
          projectStatus: true,
          projectId: true,
          amountYuan: true
        }
      }
    },
    orderBy: { id: "asc" as const }
  },
  createdBy: { select: { id: true, name: true } },
  confirmedBy: { select: { id: true, name: true } },
  returnedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  reversedBy: { select: { id: true, name: true } }
} satisfies Prisma.PrincipalRepaymentBackfillRecordInclude;

type BackfillWithDetail = Prisma.PrincipalRepaymentBackfillRecordGetPayload<{
  include: typeof DETAIL_INCLUDE;
}>;

type RegistrationWithSources = Prisma.FundAccountBalanceRegistrationGetPayload<{
  include: { sources: true };
}>;

interface AccountReversalContext {
  currentConfirmed: ConfirmedRegistrationSnapshot | null;
  available: AvailableBalanceSnapshot | null;
  pendingReview: boolean;
  maxConfirmedCorrectionVersion: number | null;
  lineageBatches: LineageBatchEdge[];
  isCustodian: boolean;
}

@Injectable()
export class PrincipalRepaymentBackfillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    @Optional() private readonly files?: FileService
  ) {}

  async options(actorId: string) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => PRINCIPAL_REPAYMENT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权登记或复核已归还本金补录");
      }

      const [
        companies,
        constructionEnterprises,
        existingContributors,
        persistedAccounts,
        rollingData
      ] = await Promise.all([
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
        loadAllContributorRollingData(tx)
      ]);

      const accounts = [];
      for (const account of persistedAccounts) {
        if (account.kind === "company" && !account.company?.isActive) continue;
        const latestConfirmed = account.registrations.find((row) => row.status === "confirmed") ?? null;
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
        const governance = allowedPrincipalBackfillOptionsForAccount({
          accountKind,
          roles,
          isCustodian,
          currentBalanceKnown: latestConfirmed.balanceYuan !== null,
          hasPendingCorrection
        });
        if (!governance.allowedOpeningTreatments.length) continue;

        const available =
          latestConfirmed.balanceYuan !== null
            ? await availableRegisteredBalance(tx, latestConfirmed)
            : null;
        const pendingBatchIds = new Set(
          (available?.pendingAllocations ?? []).flatMap((p) => p.candidateSourceIds)
        );
        const hasAmbiguousHold = Boolean(
          available?.heldTransferAllocations.some((hold) => hold.candidateSourceIds.length !== 1)
        );

        accounts.push({
          accountId: account.id,
          scopeKey: account.scopeKey,
          kind: accountKind,
          name: accountKind === "public_cash" ? "公共现金" : account.company?.name ?? account.scopeKey,
          companyEntityId: account.companyEntityId,
          currentRegistrationId: latestConfirmed.id,
          asOfDate: latestConfirmed.asOfDate,
          balanceYuan: available?.balanceYuan?.toFixed(4) ?? latestConfirmed.balanceYuan?.toFixed(4) ?? null,
          hasPendingCorrection,
          hasAmbiguousHold,
          isCustodian,
          ...governance,
          sources: (available?.sources ?? []).map((source) => ({
            id: source.id,
            lineNo: source.lineNo,
            sourceStatus: source.sourceStatus,
            sourceName: source.sourceName,
            projectStatus: source.projectStatus,
            projectId: source.projectId,
            amountYuan: source.amountYuan.toFixed(4),
            isPendingAllocated: pendingBatchIds.has(source.id)
          }))
        });
      }

      accounts.sort((a, b) =>
        a.kind === "public_cash" ? -1 : b.kind === "public_cash" ? 1 : a.name.localeCompare(b.name, "zh")
      );

      const contributorSummaries = [...rollingData.ledgersByContributorKey.values()].map(
        (ledger) => {
          const meta = rollingData.contributorMetaByKey.get(ledger.contributorKey);
          const parsed = parseContributorKey(ledger.contributorKey);
          const fallbackName =
            parsed.contributorKind === "person" || parsed.contributorKind === "other"
              ? parsed.value
              : ledger.contributorKey;
          const fallbackId =
            parsed.contributorKind === "company" || parsed.contributorKind === "construction_enterprise"
              ? parsed.value
              : null;
          const bilateralSummary = rollingData.bilateralSummaryByContributorKey.get(ledger.contributorKey);
          return {
            contributorKind: meta?.contributorKind ?? parsed.contributorKind,
            contributorName: meta?.contributorName ?? fallbackName,
            contributorId: meta?.contributorId ?? fallbackId,
            ...ledger.summary,
            totalBilateralOffsetYuan: bilateralSummary?.totalConfirmedYuan ?? "0.0000",
            confirmedBilateralOffsetCount: bilateralSummary?.confirmedCount ?? 0
          };
        }
      );

      return {
        companies,
        constructionEnterprises,
        existingContributors,
        accounts,
        externalChannel: allowedPrincipalBackfillExternalChannel(roles),
        contributorSummaries
      };
    });
  }

  async contributorPreview(actorId: string, query: ContributorPrincipalPreviewQueryDto) {
    const contributorKey = query.contributorKey?.trim();
    if (!contributorKey) {
      throw new BadRequestException("请提供有效的原出资方标识");
    }
    let parsedKind: string;
    try {
      parsedKind = parseContributorKey(contributorKey).contributorKind;
    } catch {
      throw new BadRequestException("原出资方标识格式不正确");
    }
    if (!parsedKind) {
      throw new BadRequestException("原出资方标识格式不正确");
    }

    let proposedAmountYuan: string | null = null;
    if (query.amountYuan !== undefined && query.amountYuan.trim() !== "") {
      proposedAmountYuan = normalizePositivePrincipalAmountYuan(query.amountYuan, "预计归还金额");
    }

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => PRINCIPAL_REPAYMENT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看出资方垫资/借款本金明细");
      }

      const snapshot = await loadSingleContributorRollingSnapshot(tx, contributorKey, {
        excludeBackfillId: query.excludeBackfillId?.trim() || null,
        proposedAmountYuan
      });

      return {
        contributorKey,
        ledger: snapshot.ledger,
        preview: snapshot.preview
      };
    });
  }

  async uploadEvidenceFile(
    actorId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的已归还本金凭证文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => PRINCIPAL_REPAYMENT_WRITE_ROLES.includes(role))) {
        throw new ForbiddenException("只有综合部主管、出纳或财务主管可以上传已归还本金凭证");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async list(actorId: string, query: ListPrincipalRepaymentBackfillsQueryDto) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => PRINCIPAL_REPAYMENT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看已归还本金补录记录");
      }

      const includeReversed = query.includeReversed !== "false";
      const statusFilter: Prisma.PrincipalRepaymentBackfillRecordWhereInput = query.status
        ? query.status === "reversed" && !includeReversed
          ? { status: { in: [] } }
          : { status: query.status }
        : includeReversed
          ? {}
          : { status: { not: "reversed" } };

      const keyword = query.keyword?.trim();
      const where: Prisma.PrincipalRepaymentBackfillRecordWhereInput = {
        ...statusFilter,
        ...(query.paymentChannel ? { paymentChannel: query.paymentChannel } : {}),
        ...(query.openingTreatment ? { openingTreatment: query.openingTreatment } : {}),
        ...(query.scopeKey?.trim() ? { scopeKey: query.scopeKey.trim() } : {}),
        ...(query.contributorKey?.trim() ? { contributorKey: query.contributorKey.trim() } : {}),
        ...(keyword
          ? {
              OR: [
                { code: { contains: keyword, mode: "insensitive" } },
                { contributorNameSnapshot: { contains: keyword, mode: "insensitive" } },
                { actualPayeeName: { contains: keyword, mode: "insensitive" } },
                { evidenceReference: { contains: keyword, mode: "insensitive" } },
                { externalChannelLabel: { contains: keyword, mode: "insensitive" } }
              ]
            }
          : {})
      };

      const rawRows = await tx.principalRepaymentBackfillRecord.findMany({
        where: withDraftOwnerOnlyWhere(
          where as Record<string, unknown>,
          actorId,
          { ownerFields: ["createdByUserId"] }
        ) as Prisma.PrincipalRepaymentBackfillRecordWhereInput,
        include: DETAIL_INCLUDE,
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
        loadAllContributorRollingData(tx)
      ]);

      return {
        items: rows.map((row) =>
          this.formatRowView(
            row,
            actorId,
            roles,
            row.accountId ? contextsByAccountId.get(row.accountId) : undefined,
            rollingData.ledgersByContributorKey.get(row.contributorKey)
          )
        ),
        readOnly: !roles.some((role) => PRINCIPAL_REPAYMENT_WRITE_ROLES.includes(role))
      };
    });
  }

  async detail(actorId: string, recordId: string) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的已归还本金补录单据编号");

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => PRINCIPAL_REPAYMENT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看已归还本金补录详情");
      }

      const row = await tx.principalRepaymentBackfillRecord.findUnique({
        where: { id },
        include: DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("已归还本金补录记录不存在");
      if (
        !canReadDraftRecord({
          status: row.status,
          actorUserId: actorId,
          ownerUserIds: [row.createdByUserId]
        })
      ) {
        throw new ForbiddenException("当前账号无权查看他人已归还本金补录草稿");
      }

      const [contextsByAccountId, snapshot] = await Promise.all([
        row.accountId ? this.loadAccountReversalContexts(tx, [row.accountId], actorId, roles) : Promise.resolve(new Map()),
        loadSingleContributorRollingSnapshot(tx, row.contributorKey)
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

  async create(actorId: string, input: CreatePrincipalRepaymentBackfillDto) {
    const normalized = this.normalizeCreateInput(input);
    const payloadFingerprint = this.buildPayloadFingerprint(normalized);

    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          const replay = await tx.principalRepaymentBackfillRecord.findUnique({
            where: { idempotencyKey: normalized.idempotencyKey },
            include: DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.createdByUserId !== actorId ||
              replay.payloadFingerprint !== payloadFingerprint
            ) {
              throw new ConflictException("同一提交凭据不能用于不同的已归还本金补录请求");
            }
            const [roles, contexts, snapshot] = await Promise.all([
              this.activeRoles(tx, actorId),
              replay.accountId
                ? this.loadAccountReversalContexts(tx, [replay.accountId], actorId, [])
                : Promise.resolve(new Map()),
              loadSingleContributorRollingSnapshot(tx, replay.contributorKey)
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
            throw new ConflictException("补录单据状态未确认，请刷新页面核实");
          }

          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => PRINCIPAL_REPAYMENT_WRITE_ROLES.includes(role))) {
            throw new ForbiddenException("当前账号无权录入已归还本金补录");
          }

          const contributor = await this.resolveContributor(tx, normalized.contributor);

          // Fixed lock order #1: lock contributor BEFORE account / records
          await acquireContributorLock(tx, contributor.contributorKey);

          let account: {
            id: string;
            scopeKey: string;
            kind: "public_cash" | "company";
            companyEntityId: string | null;
            company: { id: string; isActive: boolean; name: string } | null;
            publicCashCustody: { currentCustodianId: string } | null;
          } | null = null;

          if (normalized.paymentChannel !== "external_channel") {
            const found = await tx.registeredFundAccount.findUnique({
              where: { scopeKey: normalized.scopeKey! },
              include: {
                company: { select: { id: true, isActive: true, name: true } },
                publicCashCustody: { select: { currentCustodianId: true } }
              }
            });
            if (!found || (found.kind === "company" && !found.company?.isActive)) {
              throw new ConflictException("所选系统资金账户不存在或已停用");
            }
            // Fixed lock order #3: lock RegisteredFundAccount
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${found.id} FOR UPDATE`
            );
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

          const governance = resolvePrincipalBackfillCreateGovernance({
            paymentChannel: normalized.paymentChannel,
            openingTreatment: normalized.openingTreatment,
            roles,
            isCustodian
          });

          if (governance.requiresPassword) {
            if (!input.confirmationPassword) {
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

            validatePrincipalBackfillChannelAndDatePolicy({
              paymentChannel: normalized.paymentChannel,
              openingTreatment: normalized.openingTreatment,
              paidOn: normalized.paidOn,
              scopeKey: normalized.scopeKey,
              externalChannelLabel: normalized.externalChannelLabel,
              expectedRegistrationId: normalized.expectedRegistrationId,
              sourceAllocations: normalized.sourceAllocations,
              amountYuan: normalized.amountYuan,
              systemAccountKind: account.kind,
              anchorAsOfDate: currentRegistration?.asOfDate ?? null,
              currentBalanceKnown: currentRegistration?.balanceYuan != null,
              hasPendingCorrection: snapshot.hasPendingCorrection
            });

            if (normalized.openingTreatment === "post_opening_deduct") {
              if (!currentRegistration || currentRegistration.id !== normalized.expectedRegistrationId) {
                throw new ConflictException("所选资金账户余额登记版本已变化，请刷新后重试");
              }
              await this.assertSourceAllocationsAvailable(
                tx,
                currentRegistration,
                normalized.amountYuan,
                normalized.normalizedAllocations
              );
            }
          } else {
            validatePrincipalBackfillChannelAndDatePolicy({
              paymentChannel: normalized.paymentChannel,
              openingTreatment: normalized.openingTreatment,
              paidOn: normalized.paidOn,
              scopeKey: normalized.scopeKey,
              externalChannelLabel: normalized.externalChannelLabel,
              expectedRegistrationId: normalized.expectedRegistrationId,
              sourceAllocations: normalized.sourceAllocations,
              amountYuan: normalized.amountYuan
            });
          }

          if (normalized.evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: normalized.evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "已归还本金补录"
            });
          }

          const recordId = randomUUID();
          const code = await this.nextCode(tx);
          const now = new Date();
          const accountNameSnapshot = account
            ? account.kind === "public_cash"
              ? "公共现金"
              : account.company?.name ?? account.scopeKey
            : null;
          const custodianUserId =
            account?.kind === "public_cash" && governance.actorTrack === "custodian" ? actorId : null;

          let registrationId: string | null = null;
          if (governance.directConfirm && normalized.openingTreatment === "post_opening_deduct") {
            const deduction = await this.createPostOpeningDeductionRegistration(tx, {
              recordId,
              code,
              accountId: account!.id,
              currentRegistration: currentRegistration!,
              latestVersion,
              amountYuan: normalized.amountYuan,
              allocations: normalized.normalizedAllocations,
              evidenceReference: normalized.evidenceReference,
              actorId,
              now,
              idempotencyKey: `pr-backfill-deduct:${recordId}`
            });
            registrationId = deduction.registrationId;
          }

          await tx.principalRepaymentBackfillRecord.create({
            data: {
              id: recordId,
              code,
              status: initialSixStateReviewStatus({
                directConfirm: governance.directConfirm
              }),
              revision: 1,
              contributorKey: contributor.contributorKey,
              contributorKind: contributor.contributorKind,
              contributorId: contributor.contributorId,
              contributorNameSnapshot: contributor.contributorNameSnapshot,
              amountYuan: normalized.amountYuan,
              paidOn: normalized.paidOn,
              paymentChannel: normalized.paymentChannel,
              openingTreatment: normalized.openingTreatment,
              anchorAsOfDate: currentRegistration?.asOfDate ?? null,
              accountId: account?.id ?? null,
              scopeKey: account?.scopeKey ?? null,
              accountNameSnapshot,
              companyEntityId: account?.companyEntityId ?? null,
              externalChannelLabel: normalized.externalChannelLabel,
              thirdPartyPayeeEnabled: normalized.thirdPartyPayee.thirdPartyPayeeEnabled,
              actualPayeeName: normalized.thirdPartyPayee.actualPayeeName,
              thirdPartyPayeeBasis: normalized.thirdPartyPayee.thirdPartyPayeeBasis,
              evidenceReference: normalized.evidenceReference,
              evidenceFileId: normalized.evidenceFileId,
              note: normalized.note,
              custodianUserId,
              registrationId,
              createdByUserId: actorId,
              confirmedAt: governance.directConfirm ? now : null,
              confirmedByUserId: governance.directConfirm ? actorId : null,
              reviewNote: governance.directConfirm ? "本人直接确认入账" : null,
              idempotencyKey: normalized.idempotencyKey,
              payloadFingerprint
            }
          });

          if (governance.directConfirm && normalized.openingTreatment === "post_opening_deduct") {
            await tx.principalRepaymentBackfillSourceAllocation.createMany({
              data: normalized.normalizedAllocations.map((line) => ({
                id: randomUUID(),
                backfillId: recordId,
                sourceBatchId: line.sourceBatchId,
                amountYuan: line.amountYuan
              }))
            });
            await this.enforcePostOpeningDeductConstraints(tx);
          }

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: governance.directConfirm
              ? "fund_account.principal_repayment_backfill.create_confirmed"
              : "fund_account.principal_repayment_backfill.submit",
            businessType: "principal_repayment_backfill_record",
            businessId: recordId,
            metadata: {
              code,
              contributorKey: contributor.contributorKey,
              paymentChannel: normalized.paymentChannel,
              openingTreatment: normalized.openingTreatment,
              amountYuan: normalized.amountYuan,
              thirdPartyPayeeEnabled: normalized.thirdPartyPayee.thirdPartyPayeeEnabled,
              registrationId
            }
          });

          const created = await tx.principalRepaymentBackfillRecord.findUniqueOrThrow({
            where: { id: recordId },
            include: DETAIL_INCLUDE
          });
          const [contexts, snapshot] = await Promise.all([
            created.accountId
              ? this.loadAccountReversalContexts(tx, [created.accountId], actorId, roles)
              : Promise.resolve(new Map()),
            loadSingleContributorRollingSnapshot(tx, created.contributorKey)
          ]);
          return this.formatRowView(
            created,
            actorId,
            roles,
            created.accountId ? contexts.get(created.accountId) : undefined,
            snapshot.ledger
          );
        },
        { label: "principal_repayment_backfill.create", rethrowRawOnExhausted: true }
      );

    try {
      return await run(false);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return run(true);
      }
      throw error;
    }
  }

  async confirm(actorId: string, recordId: string, input: ConfirmPrincipalRepaymentBackfillDto) {
    const id = recordId.trim();
    const reviewNote = input.reviewNote?.trim() ?? "";
    if (!id || !reviewNote) {
      throw new BadRequestException("请提供有效的单据编号和复核意见");
    }

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException("只有财务主管可以复核确认待审的已归还本金补录单据");
        }
        const header = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id },
          select: { id: true, contributorKey: true, accountId: true }
        });
        if (!header) throw new NotFoundException("已归还本金补录记录不存在");

        // Fixed lock order: contributor -> backfill record -> account
        await acquireContributorLock(tx, header.contributorKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."PrincipalRepaymentBackfillRecord" WHERE id = ${id} FOR UPDATE`
        );
        if (header.accountId) {
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${header.accountId} FOR UPDATE`
          );
        }

        const existing = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id },
          include: DETAIL_INCLUDE
        });
        if (!existing) throw new NotFoundException("已归还本金补录记录不存在");
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "confirm",
          "只有待财务主管复核状态的补录记录允许确认生效"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再确认");
        }

        const openingTreatment = existing.openingTreatment as PrincipalRepaymentOpeningTreatment;
        const governance = resolvePrincipalBackfillConfirmGovernance({
          openingTreatment,
          roles
        });
        if (governance.requiresPassword) {
          if (!input.confirmationPassword) {
            throw new BadRequestException("确认扣减当前余额的本金补录必须输入本人当前密码二次确认");
          }
          await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);
        }

        const now = new Date();
        let registrationId: string | null = null;
        let normalizedAllocations: NormalizedPrincipalAllocationLine[] = [];

        if (openingTreatment === "post_opening_deduct") {
          if (!existing.accountId) {
            throw new ConflictException("核对后扣减余额补录缺少系统资金账户");
          }
          const expectedRegistrationId = input.expectedRegistrationId?.trim() || "";
          if (!expectedRegistrationId) {
            throw new BadRequestException("确认核对后扣减余额时必须核对最新余额登记版本");
          }
          normalizedAllocations = normalizePrincipalSourceAllocations(
            input.sourceAllocations,
            existing.amountYuan.toFixed(4)
          );

          const snapshot = await this.loadAccountSnapshot(tx, existing.accountId);
          if (snapshot.hasPendingCorrection) {
            throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再扣减余额");
          }
          if (!snapshot.current || snapshot.current.balanceYuan === null) {
            throw new ConflictException("账户余额待核对（未知），暂不可确认扣减当前余额");
          }
          if (snapshot.current.id !== expectedRegistrationId) {
            throw new ConflictException("资金登记版本已变化，请刷新后重新确认扣减");
          }
          if (existing.paidOn < snapshot.current.asOfDate) {
            throw new ConflictException(
              `实际付款日期（${existing.paidOn}）早于该账户最新核对日期（${snapshot.current.asOfDate}），请退回由制单人作废后重录`
            );
          }
          if (existing.anchorAsOfDate !== snapshot.current.asOfDate) {
            throw new ConflictException("该资金账户最新核对基准日已更新，请退回由制单人重新核对并重提");
          }

          await this.assertSourceAllocationsAvailable(
            tx,
            snapshot.current,
            existing.amountYuan.toFixed(4),
            normalizedAllocations
          );

          const deduction = await this.createPostOpeningDeductionRegistration(tx, {
            recordId: existing.id,
            code: existing.code,
            accountId: existing.accountId,
            currentRegistration: snapshot.current,
            latestVersion: snapshot.latestVersion,
            amountYuan: existing.amountYuan.toFixed(4),
            allocations: normalizedAllocations,
            evidenceReference: existing.evidenceReference,
            actorId,
            now,
            idempotencyKey: `pr-backfill-confirm:${existing.id}:${existing.revision}`
          });
          registrationId = deduction.registrationId;
        }

        await tx.principalRepaymentBackfillRecord.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            confirmedAt: now,
            confirmedByUserId: actorId,
            reviewNote,
            ...(registrationId ? { registrationId } : {})
          }
        });

        if (openingTreatment === "post_opening_deduct") {
          await tx.principalRepaymentBackfillSourceAllocation.createMany({
            data: normalizedAllocations.map((line) => ({
              id: randomUUID(),
              backfillId: existing.id,
              sourceBatchId: line.sourceBatchId,
              amountYuan: line.amountYuan
            }))
          });
          await this.enforcePostOpeningDeductConstraints(tx);
        }

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.principal_repayment_backfill.confirm",
          businessType: "principal_repayment_backfill_record",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            reviewNote,
            registrationId
          }
        });

        const updated = await tx.principalRepaymentBackfillRecord.findUniqueOrThrow({
          where: { id: existing.id },
          include: DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleContributorRollingSnapshot(tx, updated.contributorKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "principal_repayment_backfill.confirm", rethrowRawOnExhausted: true }
    );
  }

  async returnRecord(actorId: string, recordId: string, input: ReturnPrincipalRepaymentBackfillDto) {
    const id = recordId.trim();
    const returnReason = input.returnReason?.trim() ?? "";
    if (!id || !returnReason) {
      throw new BadRequestException("请提供有效的单据编号和退回原因");
    }

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException("只有财务主管可以退回待复核的已归还本金补录单据");
        }

        const header = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id },
          select: { id: true, contributorKey: true }
        });
        if (!header) throw new NotFoundException("已归还本金补录记录不存在");

        await acquireContributorLock(tx, header.contributorKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."PrincipalRepaymentBackfillRecord" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id },
          include: DETAIL_INCLUDE
        });
        if (!existing) throw new NotFoundException("已归还本金补录记录不存在");
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "return",
          "只有待财务主管复核状态的补录记录可以退回"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再退回");
        }

        await tx.principalRepaymentBackfillRecord.update({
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
          action: "fund_account.principal_repayment_backfill.return",
          businessType: "principal_repayment_backfill_record",
          businessId: existing.id,
          metadata: { code: existing.code, revision: existing.revision, returnReason }
        });

        const updated = await tx.principalRepaymentBackfillRecord.findUniqueOrThrow({
          where: { id: existing.id },
          include: DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleContributorRollingSnapshot(tx, updated.contributorKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "principal_repayment_backfill.return", rethrowRawOnExhausted: true }
    );
  }

  async withdraw(
    actorId: string,
    recordId: string,
    input: WithdrawPrincipalRepaymentBackfillDto = {}
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的已归还本金补录单据编号");

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        const header = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id },
          select: { id: true, contributorKey: true }
        });
        if (!header) throw new NotFoundException("已归还本金补录记录不存在");

        await acquireContributorLock(tx, header.contributorKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."PrincipalRepaymentBackfillRecord" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("已归还本金补录记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原提交人可以撤回待复核的已归还本金补录单据");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "withdraw",
          "只有待财务主管复核状态的补录记录允许撤回"
        );

        const reason = input.reason?.trim() || input.note?.trim() || null;

        await tx.principalRepaymentBackfillRecord.update({
          where: { id: existing.id },
          data: {
            status: nextStatus
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.principal_repayment_backfill.withdraw",
          businessType: "principal_repayment_backfill_record",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            reason
          }
        });

        const updated = await tx.principalRepaymentBackfillRecord.findUniqueOrThrow({
          where: { id: existing.id },
          include: DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleContributorRollingSnapshot(tx, updated.contributorKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "principal_repayment_backfill.withdraw", rethrowRawOnExhausted: true }
    );
  }

  async updateDraft(
    actorId: string,
    recordId: string,
    input: UpdatePrincipalRepaymentBackfillDraftDto
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的已归还本金补录单据编号");
    const normalized = this.normalizeCommonFields(input);

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => PRINCIPAL_REPAYMENT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权编辑已归还本金补录草稿");
        }

        const header = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id },
          select: { id: true, contributorKey: true }
        });
        if (!header) throw new NotFoundException("已归还本金补录记录不存在");

        const contributor = await this.resolveContributor(tx, normalized.contributor);
        await acquireContributorLocksInOrder(tx, [header.contributorKey, contributor.contributorKey]);

        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."PrincipalRepaymentBackfillRecord" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("已归还本金补录记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以编辑已归还本金补录草稿");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "edit_draft",
          "只有草稿状态的补录记录允许编辑保存草稿"
        );
        if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        let account: {
          id: string;
          scopeKey: string;
          kind: "public_cash" | "company";
          companyEntityId: string | null;
          company: { id: string; isActive: boolean; name: string } | null;
          publicCashCustody: { currentCustodianId: string } | null;
        } | null = null;

        if (normalized.paymentChannel !== "external_channel") {
          const found = await tx.registeredFundAccount.findUnique({
            where: { scopeKey: normalized.scopeKey! },
            include: {
              company: { select: { id: true, isActive: true, name: true } },
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          });
          if (!found || (found.kind === "company" && !found.company?.isActive)) {
            throw new ConflictException("所选系统资金账户不存在或已停用");
          }
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${found.id} FOR UPDATE`
          );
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

        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: normalized.paymentChannel,
          openingTreatment: normalized.openingTreatment,
          roles,
          isCustodian
        });

        let currentRegistration: Awaited<ReturnType<typeof this.loadAccountSnapshot>>["current"] = null;
        if (account) {
          const snapshot = await this.loadAccountSnapshot(tx, account.id);
          currentRegistration = snapshot.current;

          validatePrincipalBackfillChannelAndDatePolicy({
            paymentChannel: normalized.paymentChannel,
            openingTreatment: normalized.openingTreatment,
            paidOn: normalized.paidOn,
            scopeKey: normalized.scopeKey,
            externalChannelLabel: normalized.externalChannelLabel,
            expectedRegistrationId: normalized.expectedRegistrationId,
            sourceAllocations: normalized.sourceAllocations,
            amountYuan: normalized.amountYuan,
            systemAccountKind: account.kind,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            currentBalanceKnown: currentRegistration?.balanceYuan != null,
            hasPendingCorrection: snapshot.hasPendingCorrection,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as PrincipalRepaymentOpeningTreatment
          });

          if (normalized.openingTreatment === "post_opening_deduct") {
            if (!currentRegistration || currentRegistration.id !== normalized.expectedRegistrationId) {
              throw new ConflictException("所选资金账户余额登记版本已变化，请刷新后重试");
            }
            await this.assertSourceAllocationsAvailable(
              tx,
              currentRegistration,
              normalized.amountYuan,
              normalized.normalizedAllocations
            );
          }
        } else {
          validatePrincipalBackfillChannelAndDatePolicy({
            paymentChannel: normalized.paymentChannel,
            openingTreatment: normalized.openingTreatment,
            paidOn: normalized.paidOn,
            scopeKey: normalized.scopeKey,
            externalChannelLabel: normalized.externalChannelLabel,
            expectedRegistrationId: normalized.expectedRegistrationId,
            sourceAllocations: normalized.sourceAllocations,
            amountYuan: normalized.amountYuan,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as PrincipalRepaymentOpeningTreatment
          });
        }

        if (normalized.evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: normalized.evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "已归还本金补录",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: { table: "PrincipalRepaymentBackfillRecord", id: existing.id }
          });
        }

        const payloadFingerprint = this.buildPayloadFingerprint({
          draftOf: existing.id,
          revision: existing.revision,
          ...normalized
        });
        const accountNameSnapshot = account
          ? account.kind === "public_cash"
            ? "公共现金"
            : account.company?.name ?? account.scopeKey
          : null;

        if (typeof tx.principalRepaymentBackfillSourceAllocation?.deleteMany === "function") {
          await tx.principalRepaymentBackfillSourceAllocation.deleteMany({
            where: { backfillId: existing.id }
          });
        }
        if (
          normalized.openingTreatment === "post_opening_deduct" &&
          normalized.normalizedAllocations.length > 0 &&
          typeof tx.principalRepaymentBackfillSourceAllocation?.createMany === "function"
        ) {
          await tx.principalRepaymentBackfillSourceAllocation.createMany({
            data: normalized.normalizedAllocations.map((line) => ({
              id: randomUUID(),
              backfillId: existing.id,
              sourceBatchId: line.sourceBatchId,
              amountYuan: line.amountYuan
            }))
          });
        }

        await tx.principalRepaymentBackfillRecord.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            contributorKey: contributor.contributorKey,
            contributorKind: contributor.contributorKind,
            contributorId: contributor.contributorId,
            contributorNameSnapshot: contributor.contributorNameSnapshot,
            amountYuan: normalized.amountYuan,
            paidOn: normalized.paidOn,
            paymentChannel: normalized.paymentChannel,
            openingTreatment: normalized.openingTreatment,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            accountId: account?.id ?? null,
            scopeKey: account?.scopeKey ?? null,
            accountNameSnapshot,
            companyEntityId: account?.companyEntityId ?? null,
            externalChannelLabel: normalized.externalChannelLabel,
            thirdPartyPayeeEnabled: normalized.thirdPartyPayee.thirdPartyPayeeEnabled,
            actualPayeeName: normalized.thirdPartyPayee.actualPayeeName,
            thirdPartyPayeeBasis: normalized.thirdPartyPayee.thirdPartyPayeeBasis,
            evidenceReference: normalized.evidenceReference,
            evidenceFileId: normalized.evidenceFileId,
            note: normalized.note,
            payloadFingerprint
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.principal_repayment_backfill.update_draft",
          businessType: "principal_repayment_backfill_record",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            contributorKey: contributor.contributorKey,
            allocationCount: normalized.normalizedAllocations.length
          }
        });

        const updated = await tx.principalRepaymentBackfillRecord.findUniqueOrThrow({
          where: { id: existing.id },
          include: DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleContributorRollingSnapshot(tx, updated.contributorKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "principal_repayment_backfill.update_draft", rethrowRawOnExhausted: true }
    );
  }

  async resubmit(actorId: string, recordId: string, input: ResubmitPrincipalRepaymentBackfillDto) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的已归还本金补录单据编号");
    const normalized = this.normalizeResubmitInput(input);

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => PRINCIPAL_REPAYMENT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权修改重提已归还本金补录单据");
        }

        const header = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id },
          select: { id: true, contributorKey: true }
        });
        if (!header) throw new NotFoundException("已归还本金补录记录不存在");

        const contributor = await this.resolveContributor(tx, normalized.contributor);
        // Lock old and new contributor keys in sorted order before locking the record & account
        await acquireContributorLocksInOrder(tx, [header.contributorKey, contributor.contributorKey]);

        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."PrincipalRepaymentBackfillRecord" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("已归还本金补录记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以修改重提补录记录");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "resubmit",
          "只有草稿或已退回状态的补录记录允许修改重提"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        let account: {
          id: string;
          scopeKey: string;
          kind: "public_cash" | "company";
          companyEntityId: string | null;
          company: { id: string; isActive: boolean; name: string } | null;
          publicCashCustody: { currentCustodianId: string } | null;
        } | null = null;

        if (normalized.paymentChannel !== "external_channel") {
          const found = await tx.registeredFundAccount.findUnique({
            where: { scopeKey: normalized.scopeKey! },
            include: {
              company: { select: { id: true, isActive: true, name: true } },
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          });
          if (!found || (found.kind === "company" && !found.company?.isActive)) {
            throw new ConflictException("所选系统资金账户不存在或已停用");
          }
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${found.id} FOR UPDATE`
          );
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

        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: normalized.paymentChannel,
          openingTreatment: normalized.openingTreatment,
          roles,
          isCustodian
        });

        let currentRegistration: Awaited<ReturnType<typeof this.loadAccountSnapshot>>["current"] = null;
        if (account) {
          const snapshot = await this.loadAccountSnapshot(tx, account.id);
          currentRegistration = snapshot.current;

          validatePrincipalBackfillChannelAndDatePolicy({
            paymentChannel: normalized.paymentChannel,
            openingTreatment: normalized.openingTreatment,
            paidOn: normalized.paidOn,
            scopeKey: normalized.scopeKey,
            externalChannelLabel: normalized.externalChannelLabel,
            expectedRegistrationId: normalized.expectedRegistrationId,
            sourceAllocations: normalized.sourceAllocations,
            amountYuan: normalized.amountYuan,
            systemAccountKind: account.kind,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            currentBalanceKnown: currentRegistration?.balanceYuan != null,
            hasPendingCorrection: snapshot.hasPendingCorrection,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as PrincipalRepaymentOpeningTreatment
          });

          if (normalized.openingTreatment === "post_opening_deduct") {
            if (!currentRegistration || currentRegistration.id !== normalized.expectedRegistrationId) {
              throw new ConflictException("所选资金账户余额登记版本已变化，请刷新后重试");
            }
            await this.assertSourceAllocationsAvailable(
              tx,
              currentRegistration,
              normalized.amountYuan,
              normalized.normalizedAllocations
            );
          }
        } else {
          validatePrincipalBackfillChannelAndDatePolicy({
            paymentChannel: normalized.paymentChannel,
            openingTreatment: normalized.openingTreatment,
            paidOn: normalized.paidOn,
            scopeKey: normalized.scopeKey,
            externalChannelLabel: normalized.externalChannelLabel,
            expectedRegistrationId: normalized.expectedRegistrationId,
            sourceAllocations: normalized.sourceAllocations,
            amountYuan: normalized.amountYuan,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as PrincipalRepaymentOpeningTreatment
          });
        }

        if (normalized.evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: normalized.evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "已归还本金补录",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: { table: "PrincipalRepaymentBackfillRecord", id: existing.id }
          });
        }

        const nextRevision = existing.revision + 1;
        const payloadFingerprint = this.buildPayloadFingerprint({
          resubmitOf: existing.id,
          revision: nextRevision,
          ...normalized
        });
        const accountNameSnapshot = account
          ? account.kind === "public_cash"
            ? "公共现金"
            : account.company?.name ?? account.scopeKey
          : null;

        if (typeof tx.principalRepaymentBackfillSourceAllocation?.deleteMany === "function") {
          await tx.principalRepaymentBackfillSourceAllocation.deleteMany({
            where: { backfillId: existing.id }
          });
        }

        await tx.principalRepaymentBackfillRecord.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            revision: nextRevision,
            contributorKey: contributor.contributorKey,
            contributorKind: contributor.contributorKind,
            contributorId: contributor.contributorId,
            contributorNameSnapshot: contributor.contributorNameSnapshot,
            amountYuan: normalized.amountYuan,
            paidOn: normalized.paidOn,
            paymentChannel: normalized.paymentChannel,
            openingTreatment: normalized.openingTreatment,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            accountId: account?.id ?? null,
            scopeKey: account?.scopeKey ?? null,
            accountNameSnapshot,
            companyEntityId: account?.companyEntityId ?? null,
            externalChannelLabel: normalized.externalChannelLabel,
            thirdPartyPayeeEnabled: normalized.thirdPartyPayee.thirdPartyPayeeEnabled,
            actualPayeeName: normalized.thirdPartyPayee.actualPayeeName,
            thirdPartyPayeeBasis: normalized.thirdPartyPayee.thirdPartyPayeeBasis,
            evidenceReference: normalized.evidenceReference,
            evidenceFileId: normalized.evidenceFileId,
            note: normalized.note,
            ...CLEARED_SIX_STATE_RETURN_FIELDS,
            payloadFingerprint
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "fund_account.principal_repayment_backfill.resubmit",
          businessType: "principal_repayment_backfill_record",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: nextRevision,
            contributorKey: contributor.contributorKey
          }
        });

        const updated = await tx.principalRepaymentBackfillRecord.findUniqueOrThrow({
          where: { id: existing.id },
          include: DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleContributorRollingSnapshot(tx, updated.contributorKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "principal_repayment_backfill.resubmit", rethrowRawOnExhausted: true }
    );
  }

  async cancel(
    actorId: string,
    recordId: string,
    input: CancelPrincipalRepaymentBackfillDto = {}
  ) {
    const id = recordId.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的单据编号");
    }
    const cancelReason =
      input.cancelReason?.trim() ||
      input.reason?.trim() ||
      input.note?.trim() ||
      "发起人放弃补录草稿";

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => PRINCIPAL_REPAYMENT_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权作废放弃已归还本金补录单据");
        }

        const header = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id },
          select: { id: true, contributorKey: true }
        });
        if (!header) throw new NotFoundException("已归还本金补录记录不存在");

        await acquireContributorLock(tx, header.contributorKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."PrincipalRepaymentBackfillRecord" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.principalRepaymentBackfillRecord.findUnique({
          where: { id }
        });
        if (!existing) throw new NotFoundException("已归还本金补录记录不存在");
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以作废放弃补录记录");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "cancel",
          "只有草稿或已退回状态的补录记录可以作废放弃"
        );
        if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        if (typeof tx.principalRepaymentBackfillSourceAllocation?.deleteMany === "function") {
          await tx.principalRepaymentBackfillSourceAllocation.deleteMany({
            where: { backfillId: existing.id }
          });
        }

        await tx.principalRepaymentBackfillRecord.update({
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
          action: "fund_account.principal_repayment_backfill.cancel",
          businessType: "principal_repayment_backfill_record",
          businessId: existing.id,
          metadata: { code: existing.code, revision: existing.revision, cancelReason }
        });

        const updated = await tx.principalRepaymentBackfillRecord.findUniqueOrThrow({
          where: { id: existing.id },
          include: DETAIL_INCLUDE
        });
        const [contexts, snapshot] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadSingleContributorRollingSnapshot(tx, updated.contributorKey)
        ]);
        return this.formatRowView(
          updated,
          actorId,
          roles,
          updated.accountId ? contexts.get(updated.accountId) : undefined,
          snapshot.ledger
        );
      },
      { label: "principal_repayment_backfill.cancel", rethrowRawOnExhausted: true }
    );
  }

  async reverse(actorId: string, recordId: string, input: ReversePrincipalRepaymentBackfillDto) {
    const id = recordId.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    const reason = input.reason.trim();
    const confirmationPassword = input.confirmationPassword;
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;

    if (!id || !idempotencyKey || !reason) {
      throw new BadRequestException("请提供有效的补录单据编号、冲销凭据与冲销原因");
    }
    if (!confirmationPassword) {
      throw new BadRequestException("冲销作废必须输入本人当前密码二次确认");
    }

    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.includes("comprehensive_director") && !roles.includes("finance_director")) {
            throw new ForbiddenException("仅公共现金在任保管人（综合部主管）或财务主管可以冲销已归还本金补录记录");
          }

          const replay = await tx.principalRepaymentBackfillRecord.findUnique({
            where: { reversalIdempotencyKey: idempotencyKey },
            include: DETAIL_INCLUDE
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
              loadSingleContributorRollingSnapshot(tx, replay.contributorKey)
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

          const header = await tx.principalRepaymentBackfillRecord.findUnique({
            where: { id },
            select: { id: true, contributorKey: true, accountId: true }
          });
          if (!header) throw new NotFoundException("已归还本金补录记录不存在");

          // Fixed lock order: contributor -> backfill record -> account
          await acquireContributorLock(tx, header.contributorKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."PrincipalRepaymentBackfillRecord" WHERE id = ${id} FOR UPDATE`
          );
          if (header.accountId) {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${header.accountId} FOR UPDATE`
            );
          }

          const existing = await tx.principalRepaymentBackfillRecord.findUnique({
            where: { id },
            include: {
              ...DETAIL_INCLUDE,
              account: {
                select: {
                  id: true,
                  scopeKey: true,
                  kind: true,
                  companyEntityId: true,
                  company: { select: { name: true } },
                  publicCashCustody: { select: { currentCustodianId: true } }
                }
              },
              registration: {
                select: {
                  id: true,
                  version: true,
                  kind: true,
                  balanceYuan: true,
                  asOfDate: true,
                  sources: {
                    select: { id: true, previousSourceBatchId: true }
                  }
                }
              }
            }
          });
          if (!existing) throw new NotFoundException("已归还本金补录记录不存在");
          if (existing.status !== "reversed" && existing.reversedAt !== null) {
            throw new ConflictException("该笔已归还本金补录记录已冲销，请勿重复操作");
          }
          const nextStatus = sixStateReviewStateAfterAction(
            existing.status,
            "reverse",
            (status) =>
              status === "reversed"
                ? "该笔已归还本金补录记录已冲销，请勿重复操作"
                : "只有已生效状态的已归还本金补录记录可以冲销作废"
          );

          const paymentChannel = existing.paymentChannel as PrincipalRepaymentPaymentChannel;
          const isCustodian =
            paymentChannel === "public_cash" &&
            resolvePublicCashCustodianFlag(
              roles,
              existing.account?.publicCashCustody?.currentCustodianId,
              actorId,
              false
            );
          assertPrincipalBackfillReversalAuthority({
            paymentChannel,
            roles,
            isCustodian
          });

          await this.auth.confirmPassword(actorId, confirmationPassword, tx);

          const reversedAt = new Date();
          let reversalRegistrationId: string | null = null;

          if (existing.openingTreatment === "post_opening_deduct") {
            if (!expectedRegistrationId) {
              throw new BadRequestException("冲销核对后扣减余额补录必须核对最新余额登记版本");
            }
            if (!existing.accountId || !existing.registration) {
              throw new ConflictException("该笔核对后扣减补录缺少原始资金登记凭证，不可冲销");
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
            if (existing.registration.version == null) {
              throw new ConflictException("该笔扣余额补录缺少原余额登记版本，暂不可冲销");
            }
            const available =
              snapshot.current.balanceYuan !== null
                ? await availableRegisteredBalance(tx, snapshot.current)
                : null;

            const evalResult = evaluatePostOpeningPrincipalBackfillReversal({
              currentConfirmed: snapshot.current,
              available,
              pendingReview: snapshot.hasPendingCorrection,
              lineageBatches: allBatches,
              originRegistrationVersion: existing.registration.version,
              maxConfirmedCorrectionVersion: maxConfirmedCorrection._max.version ?? null,
              allocations: existing.sourceAllocations.map((alloc) => ({
                sourceBatchId: alloc.sourceBatchId,
                amountYuan: alloc.amountYuan.toFixed(4)
              }))
            });
            if (!evalResult.reversible) {
              throw new ConflictException(evalResult.blockedReason);
            }

            const current = snapshot.current;
            const restoreByCurrentBatchId = evalResult.restoreCreditsByBatchId;

            await tx.registeredFundAccount.update({
              where: { id: existing.accountId },
              data: { writeRevision: { increment: 1 } }
            });

            const nextBalanceYuan = new RegisteredBalanceDecimal(
              current.balanceYuan!.toFixed(4)
            ).plus(existing.amountYuan.toFixed(4));

            const reversalFingerprint = createHash("sha256")
              .update(
                JSON.stringify({
                  action: "principal_repayment_backfill_reversal",
                  recordId: existing.id,
                  accountId: existing.accountId,
                  previousRegistrationId: current.id,
                  amountYuan: existing.amountYuan.toFixed(4),
                  reason,
                  idempotencyKey
                })
              )
              .digest("hex");

            const reversalReg = await tx.fundAccountBalanceRegistration.create({
              data: {
                accountId: existing.accountId,
                previousRegistrationId: current.id,
                version: snapshot.latestVersion + 1,
                kind: "principal_repayment_backfill_reversal",
                status: "confirmed",
                balanceYuan: nextBalanceYuan,
                coveredExecutionIds: current.coveredExecutionIds,
                asOfDate: current.asOfDate,
                evidenceReference: `冲销 ${existing.code}：${reason}`,
                reconciliationNote: `冲销已归还本金补录（${existing.code}）`,
                reason: `已归还本金补录冲销（${existing.code}）：${reason}`,
                idempotencyKey: `pr-backfill-rev:${idempotencyKey}`,
                payloadFingerprint: reversalFingerprint,
                createdByUserId: actorId,
                confirmedByUserId: actorId,
                confirmedAt: reversedAt
              }
            });
            reversalRegistrationId = reversalReg.id;

            await tx.fundAccountSourceBatch.createMany({
              data: current.sources.map((source) => ({
                registrationId: reversalReg.id,
                lineNo: source.lineNo,
                previousSourceBatchId: source.id,
                sourceStatus: source.sourceStatus,
                sourceName: source.sourceName,
                projectStatus: source.projectStatus,
                projectId: source.projectId,
                amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).plus(
                  restoreByCurrentBatchId.get(source.id) ?? "0"
                )
              }))
            });
          }

          await tx.principalRepaymentBackfillRecord.update({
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

          if (existing.openingTreatment === "post_opening_deduct") {
            await this.enforcePostOpeningReversalConstraints(tx);
          }

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "fund_account.principal_repayment_backfill.reverse",
            businessType: "principal_repayment_backfill_record",
            businessId: existing.id,
            metadata: {
              code: existing.code,
              contributorKey: existing.contributorKey,
              reason,
              reversalRegistrationId
            }
          });

          const updated = await tx.principalRepaymentBackfillRecord.findUniqueOrThrow({
            where: { id: existing.id },
            include: DETAIL_INCLUDE
          });
          const [contexts, snapshot] = await Promise.all([
            updated.accountId
              ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
              : Promise.resolve(new Map()),
            loadSingleContributorRollingSnapshot(tx, updated.contributorKey)
          ]);
          return this.formatRowView(
            updated,
            actorId,
            roles,
            updated.accountId ? contexts.get(updated.accountId) : undefined,
            snapshot.ledger
          );
        },
        { label: "principal_repayment_backfill.reverse", rethrowRawOnExhausted: true }
      );

    try {
      return await run(false);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return run(true);
      }
      throw error;
    }
  }

  private async activeRoles(tx: Tx, userId: string) {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { isActive: true } });
    if (!user?.isActive) {
      throw new ForbiddenException("当前账号已停用，无权执行该操作");
    }
    return currentFundCompanyRoles(tx, userId);
  }

  private normalizeCreateInput(input: CreatePrincipalRepaymentBackfillDto) {
    const idempotencyKey = input.idempotencyKey?.trim() ?? "";
    if (!idempotencyKey) throw new BadRequestException("提交凭据缺失，请保留输入后重试");
    return {
      idempotencyKey,
      ...this.normalizeCommonFields(input)
    };
  }

  private normalizeResubmitInput(input: ResubmitPrincipalRepaymentBackfillDto) {
    return this.normalizeCommonFields(input);
  }

  private normalizeCommonFields(
    input: Omit<ResubmitPrincipalRepaymentBackfillDto, "expectedRevision">
  ) {
    const amountYuan = normalizePositivePrincipalAmountYuan(input.amountYuan, "实际归还金额");
    const contributor = normalizeContributorSelection({
      contributorKind: input.contributorKind,
      contributorId: input.contributorId,
      contributorName: input.contributorName
    });
    const thirdPartyPayee = normalizeThirdPartyPayeeFields({
      thirdPartyPayeeEnabled: input.thirdPartyPayeeEnabled,
      actualPayeeName: input.actualPayeeName,
      thirdPartyPayeeBasis: input.thirdPartyPayeeBasis
    });
    const evidenceReference = input.evidenceReference?.trim() ?? "";
    if (!evidenceReference) {
      throw new BadRequestException("请填写实际付款核对依据");
    }
    const evidenceFileId = input.evidenceFileId?.trim() || null;
    const note = input.note?.trim() || null;
    const paidOn = input.paidOn?.trim() ?? "";

    try {
      requiredPastChinaDate(paidOn, "实际付款日期");
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "请填写真实的实际付款日期"
      );
    }

    let scopeKey = input.scopeKey?.trim() || null;
    let externalChannelLabel = input.externalChannelLabel?.trim() || null;
    let expectedRegistrationId = input.expectedRegistrationId?.trim() || null;
    let normalizedAllocations: NormalizedPrincipalAllocationLine[] = [];

    if (input.paymentChannel === "external_channel") {
      const extCheck = validatePrincipalBackfillChannelAndDatePolicy({
        paymentChannel: input.paymentChannel,
        openingTreatment: input.openingTreatment,
        paidOn,
        scopeKey,
        externalChannelLabel,
        expectedRegistrationId,
        sourceAllocations: input.sourceAllocations,
        amountYuan
      });
      scopeKey = extCheck.scopeKey;
      externalChannelLabel = extCheck.externalChannelLabel;
      expectedRegistrationId = extCheck.expectedRegistrationId;
      normalizedAllocations = extCheck.normalizedAllocations;
    } else {
      if (!scopeKey) {
        throw new BadRequestException("请选择实际付款的系统资金账户");
      }
      if (externalChannelLabel) {
        throw new BadRequestException("选择系统资金账户付款时，请勿填写外部渠道说明");
      }
      if (input.openingTreatment === "post_opening_deduct") {
        if (!expectedRegistrationId) {
          throw new BadRequestException("核对后扣减余额实付必须核对最新余额登记版本");
        }
        normalizedAllocations = normalizePrincipalSourceAllocations(
          input.sourceAllocations,
          amountYuan
        );
      } else {
        if (input.sourceAllocations?.length) {
          throw new BadRequestException("已含当前核对余额的历史付款补录不可扣减资金来源批次");
        }
        expectedRegistrationId = null;
      }
    }

    return {
      amountYuan,
      paidOn,
      paymentChannel: input.paymentChannel,
      openingTreatment: input.openingTreatment,
      scopeKey,
      externalChannelLabel,
      expectedRegistrationId,
      normalizedAllocations,
      sourceAllocations: input.sourceAllocations,
      contributor,
      thirdPartyPayee,
      evidenceReference,
      evidenceFileId,
      note
    };
  }

  private buildPayloadFingerprint(payload: unknown): string {
    return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  }

  private async resolveContributor(
    tx: Tx,
    selection: ReturnType<typeof normalizeContributorSelection>
  ): Promise<{
    contributorKey: string;
    contributorKind: PrincipalRepaymentContributorKind;
    contributorId: string | null;
    contributorNameSnapshot: string;
  }> {
    if (selection.contributorKind === "company") {
      const company = await tx.companyEntity.findFirst({
        where: { id: selection.contributorId!, isActive: true },
        select: { id: true, name: true }
      });
      if (!company) {
        throw new ConflictException("所选我方公司主体不存在或已停用");
      }
      return {
        contributorKey: buildContributorKey({
          contributorKind: "company",
          contributorId: company.id
        }),
        contributorKind: "company",
        contributorId: company.id,
        contributorNameSnapshot: company.name
      };
    }

    if (selection.contributorKind === "construction_enterprise") {
      const party = await tx.businessParty.findFirst({
        where: { id: selection.contributorId!, type: "organization", status: "active" },
        select: { id: true, name: true }
      });
      if (!party) {
        throw new ConflictException("所选施工企业/单位不存在或已停用");
      }
      return {
        contributorKey: buildContributorKey({
          contributorKind: "construction_enterprise",
          contributorId: party.id
        }),
        contributorKind: "construction_enterprise",
        contributorId: party.id,
        contributorNameSnapshot: party.name
      };
    }

    return {
      contributorKey: selection.directContributorKey!,
      contributorKind: selection.contributorKind,
      contributorId: null,
      contributorNameSnapshot: selection.contributorName!
    };
  }

  private async loadAccountSnapshot(tx: Tx, accountId: string) {
    const registrations = await tx.fundAccountBalanceRegistration.findMany({
      where: { accountId },
      orderBy: { version: "desc" },
      take: 10,
      include: { sources: { orderBy: { lineNo: "asc" } } }
    });
    const current = registrations.find((row) => row.status === "confirmed") ?? null;
    const latestVersion = registrations[0]?.version ?? 0;
    const hasPendingCorrection = registrations.some(
      (row) => row.status === "pending_review" && row.kind === "correction"
    );
    return { current, latestVersion, hasPendingCorrection };
  }

  private async assertSourceAllocationsAvailable(
    tx: Tx,
    current: RegistrationWithSources,
    amountYuan: string,
    allocations: readonly NormalizedPrincipalAllocationLine[]
  ): Promise<void> {
    const available = await availableRegisteredBalance(tx, current);
    if (
      available.balanceYuan === null ||
      available.balanceYuan.lt(amountYuan) ||
      available.heldTransferAllocations.some((hold) => hold.candidateSourceIds.length !== 1)
    ) {
      throw new ConflictException("所选资金账户可用余额不足或存在未决划转占用");
    }
    for (const line of allocations) {
      const source = available.sources.find((candidate) => candidate.id === line.sourceBatchId);
      if (
        !source ||
        source.amountYuan.lt(line.amountYuan) ||
        available.pendingAllocations.some((pending) =>
          pending.candidateSourceIds.includes(line.sourceBatchId)
        )
      ) {
        throw new ConflictException("所选资金来源批次余额不足或存在待核对占用");
      }
    }
  }

  private async createPostOpeningDeductionRegistration(
    tx: Tx,
    params: {
      recordId: string;
      code: string;
      accountId: string;
      currentRegistration: RegistrationWithSources;
      latestVersion: number;
      amountYuan: string;
      allocations: readonly NormalizedPrincipalAllocationLine[];
      evidenceReference: string;
      actorId: string;
      now: Date;
      idempotencyKey: string;
    }
  ): Promise<{ registrationId: string }> {
    await tx.registeredFundAccount.update({
      where: { id: params.accountId },
      data: { writeRevision: { increment: 1 } }
    });

    const nextBalanceYuan = new RegisteredBalanceDecimal(
      params.currentRegistration.balanceYuan!.toFixed(4)
    ).minus(params.amountYuan);
    if (nextBalanceYuan.lt(0)) {
      throw new ConflictException("扣减后账户资金余额不能为负，请核对当前可用余额");
    }

    const regFingerprint = this.buildPayloadFingerprint({
      kind: "principal_repayment_backfill",
      recordId: params.recordId,
      accountId: params.accountId,
      previousRegistrationId: params.currentRegistration.id,
      amountYuan: params.amountYuan,
      allocations: params.allocations
    });

    const registration = await tx.fundAccountBalanceRegistration.create({
      data: {
        accountId: params.accountId,
        previousRegistrationId: params.currentRegistration.id,
        version: params.latestVersion + 1,
        kind: "principal_repayment_backfill",
        status: "confirmed",
        balanceYuan: nextBalanceYuan,
        coveredExecutionIds: params.currentRegistration.coveredExecutionIds,
        asOfDate: params.currentRegistration.asOfDate,
        evidenceReference: params.evidenceReference,
        reconciliationNote: `已归还本金补录（${params.code}）`,
        reason: `已归还本金补录扣款（${params.code}）`,
        idempotencyKey: params.idempotencyKey,
        payloadFingerprint: regFingerprint,
        createdByUserId: params.actorId,
        confirmedByUserId: params.actorId,
        confirmedAt: params.now
      }
    });

    const debitsByBatch = new Map(
      params.allocations.map((line) => [line.sourceBatchId, line.amountYuan])
    );
    await tx.fundAccountSourceBatch.createMany({
      data: params.currentRegistration.sources.map((source) => ({
        registrationId: registration.id,
        lineNo: source.lineNo,
        previousSourceBatchId: source.id,
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId,
        amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(
          debitsByBatch.get(source.id) ?? "0"
        )
      }))
    });

    return { registrationId: registration.id };
  }

  private async enforcePostOpeningDeductConstraints(tx: Tx): Promise<void> {
    if (typeof tx.$executeRaw !== "function") return;
    await tx.$executeRaw(Prisma.sql`
      SET CONSTRAINTS
        public."FundAccountBalanceReg_pr_backfill_deduct",
        public."PrincipalRepaymentBackfill_deduct_check",
        public."PrincipalRepaymentBackfillAlloc_deduct_check",
        public."FundAccountBalanceRegistration_conserve",
        public."FundAccountSourceBatch_conserve",
        public."FundAccountBalanceRegistration_payment_capacity",
        public."FundAccountBalanceRegistration_transfer_capacity"
      IMMEDIATE
    `);
  }

  private async enforcePostOpeningReversalConstraints(tx: Tx): Promise<void> {
    if (typeof tx.$executeRaw !== "function") return;
    await tx.$executeRaw(Prisma.sql`
      SET CONSTRAINTS
        public."FundAccountBalanceReg_pr_backfill_reversal",
        public."PrincipalRepaymentBackfill_reversal_check",
        public."FundAccountBalanceRegistration_conserve",
        public."FundAccountSourceBatch_conserve"
      IMMEDIATE
    `);
  }

  private async nextCode(tx: Tx): Promise<string> {
    const today = chinaDateOnly().replaceAll("-", "");
    return nextDailySequentialCode(tx.principalRepaymentBackfillRecord, `HKBL-${today}-`);
  }

  private async loadAccountReversalContexts(
    tx: Tx,
    accountIds: readonly string[],
    actorId: string,
    roles: readonly import("@jiangkong/shared-domain").RoleKey[]
  ): Promise<Map<string, AccountReversalContext>> {
    const uniqueIds = [...new Set(accountIds.filter(Boolean))];
    if (!uniqueIds.length) return new Map();

    const accounts = await tx.registeredFundAccount.findMany({
      where: { id: { in: uniqueIds } },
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

    const result = new Map<string, AccountReversalContext>();
    for (const acc of accounts) {
      const currentConfirmed = acc.registrations[0] ?? null;
      const [pendingReviewCount, latestCorrection, lineageBatches, available] = await Promise.all([
        tx.fundAccountBalanceRegistration.count({
          where: { accountId: acc.id, status: "pending_review" }
        }),
        tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: acc.id, status: "confirmed", kind: "correction" },
          orderBy: { version: "desc" },
          select: { version: true }
        }),
        tx.fundAccountSourceBatch.findMany({
          where: { registration: { accountId: acc.id } },
          select: { id: true, previousSourceBatchId: true }
        }),
        currentConfirmed ? availableRegisteredBalance(tx, currentConfirmed) : Promise.resolve(null)
      ]);

      const isCustodian =
        acc.kind === "public_cash" &&
        resolvePublicCashCustodianFlag(
          roles,
          acc.publicCashCustody?.currentCustodianId,
          actorId,
          false
        );

      result.set(acc.id, {
        currentConfirmed,
        available,
        pendingReview: pendingReviewCount > 0,
        maxConfirmedCorrectionVersion: latestCorrection?.version ?? null,
        lineageBatches,
        isCustodian
      });
    }
    return result;
  }

  private formatRowView(
    row: BackfillWithDetail,
    actorId: string,
    roles: readonly import("@jiangkong/shared-domain").RoleKey[],
    accountContext?: AccountReversalContext,
    contributorLedger?: ContributorRollingPrincipalLedger
  ) {
    const channel = row.paymentChannel as PrincipalRepaymentPaymentChannel;
    const treatment = row.openingTreatment as PrincipalRepaymentOpeningTreatment;
    const status = row.status;
    const isFinanceDirector = roles.includes("finance_director");

    let canReverse = false;
    let reversalBlockedReason: string | null = null;
    if (canSixStateReviewTransition(status, "reverse")) {
      const hasRole = canActorReversePrincipalBackfill({
        paymentChannel: channel,
        roles,
        isCustodian: accountContext?.isCustodian ?? false
      });
      if (!hasRole) {
        reversalBlockedReason =
          channel === "public_cash"
            ? "仅在任公共现金保管人或财务主管可执行冲销"
            : "仅财务主管可执行冲销";
      } else if (treatment === "post_opening_deduct") {
        if (row.registration?.version == null) {
          canReverse = false;
          reversalBlockedReason = "该笔扣余额补录缺少原余额登记版本，暂不可冲销";
        } else {
          const evalRes = evaluatePostOpeningPrincipalBackfillReversal({
            currentConfirmed: accountContext?.currentConfirmed ?? null,
            available: accountContext?.available ?? null,
            pendingReview: accountContext?.pendingReview ?? false,
            lineageBatches: accountContext?.lineageBatches ?? [],
            originRegistrationVersion: row.registration.version,
            maxConfirmedCorrectionVersion: accountContext?.maxConfirmedCorrectionVersion ?? null,
            allocations: row.sourceAllocations.map((alloc) => ({
              sourceBatchId: alloc.sourceBatchId,
              amountYuan: alloc.amountYuan.toFixed(4)
            }))
          });
          canReverse = evalRes.reversible;
          reversalBlockedReason = evalRes.reversible ? null : evalRes.blockedReason;
        }
      } else {
        canReverse = true;
      }
    }

    return {
      id: row.id,
      code: row.code,
      status,
      statusLabel: BACKFILL_STATUS_LABELS[status] ?? status,
      revision: row.revision,
      contributorKey: row.contributorKey,
      contributorKind: row.contributorKind,
      contributorId: row.contributorId,
      contributorNameSnapshot: row.contributorNameSnapshot,
      amountYuan: normalizeBusinessAmount(row.amountYuan.toFixed(4)),
      paidOn: row.paidOn,
      paymentChannel: channel,
      paymentChannelLabel: PRINCIPAL_REPAYMENT_CHANNEL_LABELS[channel] ?? channel,
      openingTreatment: treatment,
      openingTreatmentLabel:
        PRINCIPAL_REPAYMENT_OPENING_TREATMENT_LABELS[treatment] ?? treatment,
      anchorAsOfDate: row.anchorAsOfDate,
      accountId: row.accountId,
      scopeKey: row.scopeKey,
      accountName: row.accountNameSnapshot,
      companyEntityId: row.companyEntityId,
      externalChannelLabel: row.externalChannelLabel,
      thirdPartyPayeeEnabled: row.thirdPartyPayeeEnabled,
      actualPayeeName: row.actualPayeeName,
      thirdPartyPayeeBasis: row.thirdPartyPayeeBasis,
      evidenceReference: row.evidenceReference,
      evidenceFileId: row.evidenceFileId,
      evidenceFile: row.evidenceFile,
      note: row.note,
      registrationId: row.registrationId,
      registrationVersion: row.registration?.version ?? null,
      reversalRegistrationId: row.reversalRegistrationId,
      reversalRegistrationVersion: row.reversalRegistration?.version ?? null,
      sourceAllocations: row.sourceAllocations.map((alloc) => ({
        id: alloc.id,
        sourceBatchId: alloc.sourceBatchId,
        amountYuan: alloc.amountYuan.toFixed(4),
        sourceBatch: alloc.sourceBatch
          ? {
              ...alloc.sourceBatch,
              amountYuan: alloc.sourceBatch.amountYuan.toFixed(4)
            }
          : null
      })),
      createdByUserId: row.createdByUserId,
      createdByName: row.createdBy.name,
      createdAt: row.createdAt.toISOString(),
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      confirmedByUserId: row.confirmedByUserId,
      confirmedByName: row.confirmedBy?.name ?? null,
      reviewNote: row.reviewNote,
      returnedAt: row.returnedAt?.toISOString() ?? null,
      returnedByUserId: row.returnedByUserId,
      returnedByName: row.returnedBy?.name ?? null,
      returnReason: row.returnReason,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelledByUserId: row.cancelledByUserId,
      cancelledByName: row.cancelledBy?.name ?? null,
      cancelReason: row.cancelReason,
      reversedAt: row.reversedAt?.toISOString() ?? null,
      reversedByUserId: row.reversedByUserId,
      reversedByName: row.reversedBy?.name ?? null,
      reversalReason: row.reversalReason,
      canConfirm: canSixStateReviewTransition(status, "confirm") && isFinanceDirector,
      canReturn: canSixStateReviewTransition(status, "return") && isFinanceDirector,
      canWithdraw: canSixStateReviewTransition(status, "withdraw") && row.createdByUserId === actorId,
      canEditDraft: canSixStateReviewTransition(status, "edit_draft") && row.createdByUserId === actorId,
      canResubmit: canSixStateReviewTransition(status, "resubmit") && row.createdByUserId === actorId,
      canCancel: canSixStateReviewTransition(status, "cancel") && row.createdByUserId === actorId,
      canReverse,
      reversalBlockedReason,
      currentAccountRegistrationId: accountContext?.currentConfirmed?.id ?? null,
      contributorSummary: contributorLedger?.summary ?? null
    };
  }
}
