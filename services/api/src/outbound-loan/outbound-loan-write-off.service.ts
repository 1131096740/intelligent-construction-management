import {
  canReadDraftRecord,
  filterVisibleDraftRecords,
  withDraftOwnerOnlyWhere
} from "../common/draft-visibility";
import {
  chinaDateOnly,
  type OutboundLoanFundingChannel,
  type OutboundLoanOriginKind,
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
import { activeScopedApprovalDelegatorIds } from "../approval/active-approval-delegations";
import {
  resolveApprovalReviewIdentity,
  type FrozenApprovalNode
} from "../approval/approval-review-identity";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import {
  snapshotApprovalSignature,
  withApprovalIdentity
} from "../approval/approval-signature-snapshot";
import {
  activeApprovalNodeIndexes,
  isParallelApprovalRound,
  isSerialApprovalRound
} from "../approval/parallel-approval-protocol";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawBeforeFirstApprovalFromLoaded
} from "../approval/approval-withdrawal-guard";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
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
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import {
  normalizePositiveOutboundLoanAmountYuan,
  OUTBOUND_LOAN_CHANNEL_LABELS,
  OUTBOUND_LOAN_LEDGER_READ_ROLES,
  outboundLoanApprovalDuties
} from "./outbound-loan-policy";
import {
  acquireContributorLock,
  acquireContributorLocksInOrder,
  loadAllOutboundLoanRollingData,
  loadSingleOutboundLoanRollingSnapshot
} from "./outbound-loan-rolling-ledger";
import {
  appendOutboundLoanWriteOffOperatingFactInTransaction,
  writeOffAmountYuanToCents
} from "./outbound-loan-write-off-operating";
import {
  AbandonOutboundLoanWriteOffDto,
  ActOutboundLoanWriteOffDto,
  CreateOutboundLoanWriteOffDto,
  ListOutboundLoanWriteOffsQueryDto,
  ResubmitOutboundLoanWriteOffDto,
  UpdateOutboundLoanWriteOffDraftDto,
  type OutboundLoanWriteOffRecordStatus
} from "./outbound-loan-write-off.dto";

type Tx = Prisma.TransactionClient;

export const OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE = "outbound_loan_write_off";
export const OUTBOUND_LOAN_WRITE_OFF_APPROVAL_FLOW_TYPE = "outbound_loan_write_off.approve";
export const OUTBOUND_LOAN_WRITE_OFF_REVIEW_ACTION = "outbound_loan_write_off.review";

export const OUTBOUND_LOAN_WRITE_OFF_INITIATE_ROLES: readonly RoleKey[] = [
  "finance_director",
  "finance_staff",
  "comprehensive_director"
];

export const OUTBOUND_LOAN_WRITE_OFF_STATUS_LABELS: Readonly<
  Record<OutboundLoanWriteOffRecordStatus, string>
> = {
  draft: "草稿",
  abandoned: "已放弃",
  approval_pending: "审批中",
  approved: "已核销生效",
  rejected: "已驳回",
  withdrawn: "已撤回"
};

const WRITE_OFF_DETAIL_INCLUDE = {
  outboundLoan: {
    select: {
      id: true,
      code: true,
      entryMode: true,
      borrowerKind: true,
      borrowerNameSnapshot: true,
      counterpartyKey: true,
      projectId: true,
      projectNameSnapshot: true,
      amountYuan: true,
      disbursedOn: true
    }
  },
  outboundLoanDisbursement: {
    select: {
      id: true,
      code: true,
      paidOn: true,
      amountYuan: true,
      fundingChannel: true,
      companyEntityId: true,
      accountNameSnapshot: true
    }
  },
  project: { select: { id: true, name: true } },
  sourceCompanyEntity: { select: { id: true, name: true } },
  evidenceFile: {
    select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
  },
  requestedBy: { select: { id: true, name: true } },
  approvedBy: { select: { id: true, name: true } }
} satisfies Prisma.OutboundLoanWriteOffInclude;

type WriteOffWithDetail = Prisma.OutboundLoanWriteOffGetPayload<{
  include: typeof WRITE_OFF_DETAIL_INCLUDE;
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

function translateWriteOffConstraintError(error: unknown): never {
  if (error && typeof error === "object" && "message" in error) {
    const msg = String((error as { message?: unknown }).message ?? "");
    if (msg.includes("outbound loan write-off exceeds origin principal capacity")) {
      throw new ConflictException("坏账核销金额超过该笔出借来源的剩余本金上限");
    }
    if (msg.includes("outbound loan write-off exceeds counterparty remaining recoverable principal")) {
      throw new ConflictException("坏账核销金额超过该借款人当前剩余可收回本金总额");
    }
    if (msg.includes("terminal outbound loan write-off record is permanently immutable")) {
      throw new ConflictException("该坏账核销申请已终结，不可修改");
    }
    if (msg.includes("已绑定") || msg.includes("FileObject") || msg.includes("evidenceFileId")) {
      throw new ConflictException("所选坏账核销佐证附件已被其他单据占用，请重新上传");
    }
  }
  throw error;
}

export async function resolveOutboundLoanWriteOffReviewIdentity(
  tx: Tx,
  actorId: string,
  projectId: string | null,
  roundId: string,
  nodeIndex: number,
  node: FrozenApprovalNode,
  directHolderOnly = false
) {
  const actorRow = await tx.user.findUnique({
    where: { id: actorId },
    select: { isActive: true }
  });
  if (!actorRow?.isActive) return null;

  const resolver = new CompanyRoleResolverService(tx as never);
  const loadScope = async (userId: string) => {
    const globalRoleKeys = await currentFundCompanyRoles(tx, userId);
    const projectRoleSet = new Set<RoleKey>();
    if (projectId) {
      try {
        const fromPositions = await resolver.resolveActiveRoleScopesInTransaction(
          tx,
          userId,
          projectId
        );
        for (const r of fromPositions) projectRoleSet.add(r);
      } catch {
        // user may only be assigned via ProjectMember
      }
      if (typeof tx.projectMember?.findMany === "function") {
        const members = await tx.projectMember.findMany({
          where: { userId, projectId },
          select: { positionKey: true }
        });
        for (const m of members) {
          if (m.positionKey) projectRoleSet.add(m.positionKey as RoleKey);
        }
      }
    }
    return {
      globalRoleKeys,
      projectRoleKeys: [...projectRoleSet]
    };
  };

  const actorRoleScopes = await loadScope(actorId);
  const eligibleRoles = (scopes: { globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[] }) => [
    ...new Set([
      ...scopes.globalRoleKeys.filter((role) => role !== "project_manager"),
      ...scopes.projectRoleKeys.filter((role) => role === "project_manager")
    ])
  ];
  const roles = eligibleRoles(actorRoleScopes);
  if (roles.length === 1 && roles[0] === "super_admin") return null;

  const delegatorIds = directHolderOnly
    ? []
    : await activeScopedApprovalDelegatorIds(tx, actorId, {
        actionKey: OUTBOUND_LOAN_WRITE_OFF_REVIEW_ACTION,
        resourceType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE,
        resourceId: `${roundId}:${nodeIndex}`
      });
  const activeDelegators = await Promise.all(
    delegatorIds.map(async (userId) => {
      const roleScopes = await loadScope(userId);
      return { userId, roleKeys: eligibleRoles(roleScopes), roleScopes };
    })
  );

  const identity = resolveApprovalReviewIdentity({
    node,
    actorUserId: actorId,
    actorRoleKeys: roles,
    actorRoleScopes,
    activeDelegators
  });
  return identity ? { identity, roles } : null;
}

@Injectable()
export class OutboundLoanWriteOffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    @Optional() private readonly files?: FileService
  ) {}

  async options(actorId: string) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => OUTBOUND_LOAN_WRITE_OFF_INITIATE_ROLES.includes(role))) {
        throw new ForbiddenException("仅财务主管、出纳或综合部主管可发起坏账核销申请");
      }

      const rollingData = await loadAllOutboundLoanRollingData(tx);
      const eligibleOrigins = [];

      for (const ledger of rollingData.ledgersByCounterpartyKey.values()) {
        const meta = rollingData.metaByCounterpartyKey.get(ledger.counterpartyKey);
        for (const origin of ledger.origins) {
          if (new RegisteredBalanceDecimal(origin.availableForWriteOffYuan).lte(0)) continue;
          eligibleOrigins.push({
            originKind: origin.originKind,
            outboundLoanId: origin.loanId,
            outboundLoanDisbursementId:
              origin.originKind === "approved_disbursement" ? origin.originId : null,
            originId: origin.originId,
            code: origin.code,
            counterpartyKey: ledger.counterpartyKey,
            borrowerKind: meta?.borrowerKind ?? null,
            borrowerName: origin.borrowerName ?? meta?.borrowerName ?? "",
            projectId: origin.projectId,
            projectName: origin.projectName,
            occurredOn: origin.occurredOn,
            fundingChannel: origin.fundingChannel,
            fundingChannelLabel:
              OUTBOUND_LOAN_CHANNEL_LABELS[origin.fundingChannel] ?? origin.fundingChannel,
            sourceCompanyEntityId: origin.sourceCompanyEntityId,
            sourceCompanyEntityName: origin.sourceCompanyEntityName,
            principalYuan: origin.principalYuan,
            confirmedWriteOffYuan: origin.confirmedWriteOffYuan,
            pendingWriteOffYuan: origin.pendingWriteOffYuan,
            remainingPrincipalYuan: origin.remainingPrincipalYuan,
            availableForWriteOffYuan: origin.availableForWriteOffYuan,
            borrowerNetRemainingPrincipalYuan: ledger.summary.netRemainingPrincipalYuan
          });
        }
      }

      eligibleOrigins.sort((a, b) =>
        a.occurredOn !== b.occurredOn
          ? a.occurredOn.localeCompare(b.occurredOn)
          : (a.code ?? "").localeCompare(b.code ?? "")
      );

      return {
        eligibleOrigins
      };
    });
  }

  async uploadEvidenceFile(
    actorId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的坏账核销佐证附件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");

    await runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => OUTBOUND_LOAN_WRITE_OFF_INITIATE_ROLES.includes(role))) {
        throw new ForbiddenException("仅财务主管、出纳或综合部主管可上传坏账核销佐证材料");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async list(actorId: string, query: ListOutboundLoanWriteOffsQueryDto) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      const isGlobalLedgerReader = roles.some((role) =>
        OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role)
      );
      const managedProjectIds = isGlobalLedgerReader
        ? []
        : await this.managedProjectIds(tx, actorId);

      const keyword = query.keyword?.trim();
      const where: Prisma.OutboundLoanWriteOffWhereInput = {
        ...(query.status ? { status: query.status } : {}),
        ...(query.outboundLoanId?.trim() ? { outboundLoanId: query.outboundLoanId.trim() } : {}),
        ...(query.counterpartyKey?.trim()
          ? { counterpartyKey: query.counterpartyKey.trim() }
          : {}),
        ...(query.projectId?.trim() ? { projectId: query.projectId.trim() } : {}),
        ...(keyword
          ? {
              OR: [
                { code: { contains: keyword, mode: "insensitive" } },
                { borrowerNameSnapshot: { contains: keyword, mode: "insensitive" } },
                { reason: { contains: keyword, mode: "insensitive" } }
              ]
            }
          : {})
      };

      if (!isGlobalLedgerReader) {
        const delegatedWriteOffIds = await this.delegatedWriteOffIds(tx, actorId);
        const scopeOr: Prisma.OutboundLoanWriteOffWhereInput[] = [
          { requestedByUserId: actorId }
        ];
        if (managedProjectIds.length) {
          scopeOr.push({ projectId: { in: managedProjectIds } });
        }
        if (delegatedWriteOffIds.length) {
          scopeOr.push({ id: { in: delegatedWriteOffIds } });
        }
        where.AND = [...(Array.isArray(where.AND) ? where.AND : []), { OR: scopeOr }];
      }

      const rawRows = await tx.outboundLoanWriteOff.findMany({
        where: withDraftOwnerOnlyWhere(
          where as Record<string, unknown>,
          actorId,
          { ownerFields: ["requestedByUserId"] }
        ) as Prisma.OutboundLoanWriteOffWhereInput,
        include: WRITE_OFF_DETAIL_INCLUDE,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 200
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.requestedByUserId]
      });

      const items = await Promise.all(
        rows.map((row) => this.formatWriteOffView(tx, row, actorId, roles))
      );
      return { items };
    });
  }

  async detail(actorId: string, writeOffId: string) {
    const id = requiredTrimmedText(writeOffId, "请提供有效的坏账核销单据编号");
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      const row = await tx.outboundLoanWriteOff.findUnique({
        where: { id },
        include: WRITE_OFF_DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("坏账核销单据不存在");

      await this.assertCanReadWriteOff(tx, actorId, roles, row);
      return this.formatWriteOffView(tx, row, actorId, roles);
    });
  }

  async create(actorId: string, input: CreateOutboundLoanWriteOffDto) {
    const outboundLoanId = requiredTrimmedText(input.outboundLoanId, "请选择原对外出借单据");
    const originKind = input.originKind;
    const outboundLoanDisbursementId =
      originKind === "approved_disbursement"
        ? requiredTrimmedText(
            input.outboundLoanDisbursementId,
            "审批放款型出借核销必须指定具体放款记录"
          )
        : null;
    if (originKind === "backfill_loan" && optionalTrimmedText(input.outboundLoanDisbursementId)) {
      throw new BadRequestException("历史补录型出借核销不可同时指定放款记录编号");
    }

    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "坏账核销金额");
    const reason = requiredTrimmedText(input.reason, "请填写坏账核销原因");
    const note = optionalTrimmedText(input.note);
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少坏账核销幂等凭据");

    const payloadFingerprint = sha256Hex({
      outboundLoanId,
      originKind,
      outboundLoanDisbursementId,
      amountYuan,
      reason,
      note,
      evidenceFileId
    });

    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => OUTBOUND_LOAN_WRITE_OFF_INITIATE_ROLES.includes(role))) {
            throw new ForbiddenException("仅财务主管、出纳或综合部主管可发起坏账核销申请");
          }

          const replay = await tx.outboundLoanWriteOff.findUnique({
            where: { idempotencyKey },
            include: WRITE_OFF_DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.requestedByUserId !== actorId ||
              replay.payloadFingerprint !== payloadFingerprint
            ) {
              throw new ConflictException("同一坏账核销幂等凭据不能用于不同的申请内容");
            }
            return this.formatWriteOffView(tx, replay, actorId, roles);
          }
          if (onlyReplay) {
            throw new ConflictException("坏账核销提交状态已变化，请刷新核对");
          }

          const loanHeader = await tx.outboundLoan.findUnique({
            where: { id: outboundLoanId },
            select: { id: true, entryMode: true, counterpartyKey: true }
          });
          if (!loanHeader) {
            throw new NotFoundException("原对外出借单据不存在");
          }

          // Fixed lock order: #1 counterparty -> #2 OutboundLoan -> OutboundLoanDisbursement
          await acquireContributorLock(tx, loanHeader.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${outboundLoanId} FOR UPDATE`
          );
          if (outboundLoanDisbursementId) {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."OutboundLoanDisbursement" WHERE id = ${outboundLoanDisbursementId} FOR UPDATE`
            );
          }

          const loan = await tx.outboundLoan.findUniqueOrThrow({
            where: { id: outboundLoanId },
            include: {
              project: { select: { id: true, name: true } }
            }
          });

          let fundingChannel: OutboundLoanFundingChannel;
          let sourceCompanyEntityId: string | null = null;
          let originId: string;

          if (originKind === "approved_disbursement") {
            if (loan.entryMode !== "approval") {
              throw new BadRequestException("所选单据不是审批放款型对外出借");
            }
            const disb = await tx.outboundLoanDisbursement.findUnique({
              where: { id: outboundLoanDisbursementId! }
            });
            if (!disb || disb.outboundLoanId !== loan.id) {
              throw new NotFoundException("对应的对外出借放款记录不存在");
            }
            if (disb.status !== "confirmed" || disb.reversedAt !== null) {
              throw new ConflictException("仅已生效且未冲销的放款记录可发起坏账核销");
            }
            fundingChannel = disb.fundingChannel as OutboundLoanFundingChannel;
            sourceCompanyEntityId = disb.companyEntityId;
            originId = disb.id;
          } else {
            if (loan.entryMode !== "backfill") {
              throw new BadRequestException("所选单据不是历史/线下补录型对外出借");
            }
            if (loan.status !== "confirmed" || loan.reversedAt !== null) {
              throw new ConflictException("仅已生效且未冲销的补录已出借记录可发起坏账核销");
            }
            if (!loan.fundingChannel) {
              throw new ConflictException("该补录出借记录缺少原始资金渠道信息，不可核销");
            }
            fundingChannel = loan.fundingChannel as OutboundLoanFundingChannel;
            sourceCompanyEntityId = loan.companyEntityId;
            originId = loan.id;
          }

          if (loan.projectId && writeOffAmountYuanToCents(amountYuan) <= 0n) {
            throw new BadRequestException("挂项目坏账核销金额至少为 0.01 元");
          }

          const snapshot = await loadSingleOutboundLoanRollingSnapshot(tx, loan.counterpartyKey);
          const originAlloc = snapshot.ledger.origins.find(
            (o) => o.originKind === originKind && o.originId === originId
          );
          if (!originAlloc) {
            throw new ConflictException("该笔出借来源当前不在有效待收回台账中，不可发起坏账核销");
          }
          if (new RegisteredBalanceDecimal(amountYuan).gt(originAlloc.availableForWriteOffYuan)) {
            throw new ConflictException(
              `拟核销金额（${amountYuan} 元）超过该笔出借来源当前可核销本金上限（${originAlloc.availableForWriteOffYuan} 元）`
            );
          }
          if (
            new RegisteredBalanceDecimal(amountYuan).gt(
              snapshot.ledger.summary.totalAvailableForWriteOffYuan
            )
          ) {
            throw new ConflictException(
              `拟核销金额（${amountYuan} 元）超过该借款人当前剩余可核销本金总额（${snapshot.ledger.summary.totalAvailableForWriteOffYuan} 元）`
            );
          }

          // Mirror DB trigger counterparty recoverable cap explicitly
          const counterpartyCapRemaining = new RegisteredBalanceDecimal(
            snapshot.ledger.summary.totalPrincipalYuan
          )
            .minus(snapshot.ledger.summary.totalConfirmedRepaymentYuan)
            .minus(snapshot.ledger.summary.totalConfirmedContractOffsetYuan)
            .minus(snapshot.ledger.summary.totalConfirmedBilateralOffsetYuan)
            .minus(snapshot.ledger.summary.totalConfirmedWriteOffYuan)
            .minus(snapshot.ledger.summary.totalPendingWriteOffYuan);
          if (new RegisteredBalanceDecimal(amountYuan).gt(counterpartyCapRemaining)) {
            throw new ConflictException(
              `拟核销金额（${amountYuan} 元）超过该借款人当前可收回剩余本金上限（${counterpartyCapRemaining.toFixed(4)} 元）`
            );
          }

          if (evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "坏账核销佐证材料"
            });
          }

          const writeOffId = randomUUID();
          const approvalInstanceId = randomUUID();
          const code = await nextDailySequentialCode(
            tx.outboundLoanWriteOff,
            `DWJHX-${chinaDateOnly().replace(/-/g, "")}-`
          );
          const frozenNodes = outboundLoanApprovalDuties(loan.projectId);

          await tx.approvalInstance.create({
            data: {
              id: approvalInstanceId,
              businessType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE,
              businessId: writeOffId,
              flowType: OUTBOUND_LOAN_WRITE_OFF_APPROVAL_FLOW_TYPE,
              status: "in_progress",
              applicantUserId: actorId,
              currentNodeIndex: 0,
              frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue
            }
          });

          await tx.approvalActionLog.create({
            data: {
              approvalInstanceId,
              actorUserId: actorId,
              action: "submit",
              comment: reason
            }
          });

          const projectNameSnapshot = loan.projectId
            ? (loan.project?.name ?? loan.projectNameSnapshot ?? null)
            : null;

          const created = await tx.outboundLoanWriteOff.create({
            data: {
              id: writeOffId,
              code,
              outboundLoanId: loan.id,
              originKind,
              outboundLoanDisbursementId,
              counterpartyKey: loan.counterpartyKey,
              borrowerKind: loan.borrowerKind,
              borrowerNameSnapshot: loan.borrowerNameSnapshot,
              projectId: loan.projectId,
              projectNameSnapshot,
              fundingChannel,
              sourceCompanyEntityId: fundingChannel === "company" ? sourceCompanyEntityId : null,
              amountYuan,
              reason,
              note,
              evidenceFileId,
              status: "approval_pending",
              approvalInstanceId,
              requestedByUserId: actorId,
              idempotencyKey,
              payloadFingerprint
            },
            include: WRITE_OFF_DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "outbound_loan_write_off.create",
            businessType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE,
            businessId: created.id,
            metadata: {
              code: created.code,
              outboundLoanId: created.outboundLoanId,
              originKind: created.originKind,
              outboundLoanDisbursementId: created.outboundLoanDisbursementId,
              counterpartyKey: created.counterpartyKey,
              projectId: created.projectId,
              fundingChannel: created.fundingChannel,
              sourceCompanyEntityId: created.sourceCompanyEntityId,
              amountYuan,
              approvalInstanceId
            }
          });

          return this.formatWriteOffView(tx, created, actorId, roles);
        },
        { label: "outbound_loan_write_off.create", rethrowRawOnExhausted: true }
      );

    try {
      return await run(false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return run(true);
      }
      translateWriteOffConstraintError(error);
    }
  }

  async actApproval(actorId: string, writeOffId: string, input: ActOutboundLoanWriteOffDto) {
    const id = requiredTrimmedText(writeOffId, "请提供有效的坏账核销单据编号");
    const reason =
      input.action === "withdraw"
        ? (input.reason?.trim() || "申请人主动撤回")
        : requiredTrimmedText(input.reason ?? "", "请填写审批意见");

    try {
      return await withSerializableRetry(
        this.prisma,
        async (tx) => {
          const header = await tx.outboundLoanWriteOff.findUnique({
            where: { id },
            select: {
              id: true,
              counterpartyKey: true,
              outboundLoanId: true,
              outboundLoanDisbursementId: true
            }
          });
          if (!header) throw new NotFoundException("坏账核销单据不存在");

          // Fixed lock order: #1 counterparty -> #2 OutboundLoan -> Disb -> OutboundLoanWriteOff
          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${header.outboundLoanId} FOR UPDATE`
          );
          if (header.outboundLoanDisbursementId) {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."OutboundLoanDisbursement" WHERE id = ${header.outboundLoanDisbursementId} FOR UPDATE`
            );
          }
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoanWriteOff" WHERE id = ${id} FOR UPDATE`
          );

          const row = await tx.outboundLoanWriteOff.findUniqueOrThrow({
            where: { id },
            include: WRITE_OFF_DETAIL_INCLUDE
          });
          if (
            row.outboundLoanId !== header.outboundLoanId ||
            row.outboundLoanDisbursementId !== header.outboundLoanDisbursementId ||
            row.counterpartyKey !== header.counterpartyKey
          ) {
            throw new ConflictException("坏账核销单据来源已发生变化，请刷新页面后重试");
          }
          if (row.status !== "approval_pending") {
            throw new ConflictException("当前坏账核销审批轮已结束，请刷新核对");
          }

          if (row.approvalInstanceId && typeof tx.$queryRaw === "function") {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."ApprovalInstance" WHERE id = ${row.approvalInstanceId} FOR UPDATE`
            );
          }
          const round = await tx.approvalInstance.findUniqueOrThrow({
            where: { id: row.approvalInstanceId }
          });
          if (
            input.expectedApprovalInstanceId !== undefined &&
            input.expectedApprovalInstanceId !== round.id
          ) {
            throw new ConflictException("当前坏账核销审批轮次已变化，请刷新页面后重试");
          }
          if (
            input.expectedApprovalUpdatedAt !== undefined &&
            round.updatedAt instanceof Date &&
            round.updatedAt.toISOString() !== input.expectedApprovalUpdatedAt
          ) {
            throw new ConflictException("当前坏账核销审批进度已变化，请刷新页面后重试");
          }
          if (
            !["in_progress", "approval_pending"].includes(round.status) ||
            round.businessId !== row.id ||
            round.businessType !== OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE ||
            (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))
          ) {
            throw new ConflictException("当前坏账核销审批实例已结束或配置异常");
          }

          const parallel = isParallelApprovalRound(round.frozenNodes);
          const nodes = structuredClone(round.frozenNodes) as Array<
            FrozenApprovalNode & { approvedRoleKeys?: RoleKey[] }
          >;
          const now = new Date();
          let nextStatus: OutboundLoanWriteOffRecordStatus =
            row.status as OutboundLoanWriteOffRecordStatus;
          let nextRoundStatus = round.status;
          let nextNodeIndex = round.currentNodeIndex;
          let approvedAt: Date | null = null;
          let approvedByUserId: string | null = null;
          let rejectedAt: Date | null = null;
          let withdrawnAt: Date | null = null;
          let operatingFactId: string | null = null;
          let operatingImpactEntryId: string | null = null;
          let resolvedNodeIndex: number | null = null;

          if (input.action === "withdraw") {
            if (row.requestedByUserId !== actorId) {
              throw new ForbiddenException("仅原申请人可撤回审批中的坏账核销申请");
            }
            await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, round);
            nextStatus = "draft";
            nextRoundStatus = "withdrawn";
            withdrawnAt = now;
            await tx.approvalActionLog.create({
              data: {
                approvalInstanceId: round.id,
                actorUserId: actorId,
                action: "withdraw",
                comment: reason
              }
            });
          } else {
            const isReturnToPrevious =
              input.action === "return_to_previous" || input.action === "reject_previous";
            const activeIndexes = activeApprovalNodeIndexes(nodes, round.currentNodeIndex);
            let targetIndex = input.nodeIndex;
            if (targetIndex === undefined) {
              const matchedIndexes: number[] = [];
              for (const idx of activeIndexes) {
                const candidate = await resolveOutboundLoanWriteOffReviewIdentity(
                  tx,
                  actorId,
                  row.projectId,
                  round.id,
                  idx,
                  nodes[idx]!
                );
                if (candidate) matchedIndexes.push(idx);
              }
              if (matchedIndexes.length === 1) {
                targetIndex = matchedIndexes[0];
              } else if (matchedIndexes.length === 0) {
                throw new ForbiddenException("当前账号无权办理此坏账核销审批职责");
              } else {
                throw new BadRequestException("当前账号同时具备多项待审职责，请指定审批节点序号");
              }
            }

            if (!activeIndexes.includes(targetIndex)) {
              throw new ConflictException("该审批职责已办理或不属于当前活跃审批节点");
            }
            if (isReturnToPrevious) {
              if (parallel) {
                throw new BadRequestException("并联审批只能退回原申请人修改");
              }
              if (targetIndex === 0) {
                throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
              }
            }
            resolvedNodeIndex = targetIndex;
            const node = nodes[targetIndex]!;
            const review = await resolveOutboundLoanWriteOffReviewIdentity(
              tx,
              actorId,
              row.projectId,
              round.id,
              targetIndex,
              node
            );
            if (!review) {
              throw new ForbiddenException("当前账号无权办理此坏账核销审批职责");
            }

            const selfReview = await confirmApprovalSelfReview({
              applicantUserId: row.requestedByUserId,
              actorUserId: actorId,
              actorRoleKeys: review.roles,
              approvedRoleKey: review.identity.approvedRoleKey,
              representedUserId: review.identity.representedUserId,
              viaAssignment: review.identity.viaAssignment,
              selfReviewReason: reason,
              confirmationPassword: input.confirmationPassword,
              confirmPassword: (password) => this.auth.confirmPassword(actorId, password, tx)
            });

            const signature =
              input.action === "approve"
                ? await snapshotApprovalSignature(tx, actorId, { required: true })
                : null;

            const actionName = isReturnToPrevious ? "return_to_previous" : input.action;
            await tx.approvalActionLog.create({
              data: await withApprovalIdentity(
                tx,
                {
                  approvalInstanceId: round.id,
                  actorUserId: actorId,
                  action: actionName,
                  comment: reason,
                  representedUserId: review.identity.representedUserId,
                  approvedRoleKey: review.identity.approvedRoleKey,
                  ...(signature
                    ? {
                        signatureFileIdSnapshot: signature.fileId,
                        signatureSha256Snapshot: signature.sha256,
                        signatureVersionIdSnapshot: signature.versionId
                      }
                    : {}),
                  metadata: {
                    nodeIndex: targetIndex,
                    ...(isReturnToPrevious ? { returnToNodeIndex: targetIndex - 1 } : {}),
                    ...selfReview.metadata
                  }
                },
                signature
              )
            });

            if (isReturnToPrevious) {
              const prevIdx = targetIndex - 1;
              nodes[prevIdx] = { ...nodes[prevIdx]!, approvedRoleKeys: [] };
              nodes[targetIndex] = { ...nodes[targetIndex]!, approvedRoleKeys: [] };
              nextNodeIndex = prevIdx;
            } else if (input.action === "reject") {
              nextStatus = "rejected";
              nextRoundStatus = "rejected";
              rejectedAt = now;
            } else {
              node.approvedRoleKeys = [review.identity.approvedRoleKey];
              const isComplete = parallel
                ? !activeApprovalNodeIndexes(nodes, round.currentNodeIndex).length
                : targetIndex + 1 >= nodes.length;
              if (!isComplete) {
                if (!parallel) nextNodeIndex = targetIndex + 1;
              } else {
                if (!parallel) nextNodeIndex = nodes.length;
                // Final approval: re-verify dual caps under RegisteredPrincipalContributorLock
                const originId =
                  row.originKind === "approved_disbursement"
                    ? row.outboundLoanDisbursementId!
                    : row.outboundLoanId;
                const snapshot = await loadSingleOutboundLoanRollingSnapshot(
                  tx,
                  row.counterpartyKey,
                  { excludeWriteOffId: row.id }
                );
                const originAlloc = snapshot.ledger.origins.find(
                  (o) =>
                    o.originKind === (row.originKind as OutboundLoanOriginKind) &&
                    o.originId === originId
                );
                if (!originAlloc) {
                  throw new ConflictException("原出借来源已失效，无法完成坏账核销生效");
                }
                const amountYuanStr = row.amountYuan.toFixed(4);
                if (
                  new RegisteredBalanceDecimal(amountYuanStr).gt(
                    originAlloc.availableForWriteOffYuan
                  )
                ) {
                  throw new ConflictException(
                    `核销金额（${amountYuanStr} 元）已超过该笔出借来源当前可核销本金上限（${originAlloc.availableForWriteOffYuan} 元），请驳回后按最新余额重新发起`
                  );
                }
                const counterpartyCapRemaining = new RegisteredBalanceDecimal(
                  snapshot.ledger.summary.totalPrincipalYuan
                )
                  .minus(snapshot.ledger.summary.totalConfirmedRepaymentYuan)
                  .minus(snapshot.ledger.summary.totalConfirmedContractOffsetYuan)
                  .minus(snapshot.ledger.summary.totalConfirmedBilateralOffsetYuan)
                  .minus(snapshot.ledger.summary.totalConfirmedWriteOffYuan)
                  .minus(snapshot.ledger.summary.totalPendingWriteOffYuan);
                if (new RegisteredBalanceDecimal(amountYuanStr).gt(counterpartyCapRemaining)) {
                  throw new ConflictException(
                    `核销金额（${amountYuanStr} 元）已超过该借款人当前可收回剩余本金上限（${counterpartyCapRemaining.toFixed(4)} 元），请驳回后重新核对`
                  );
                }

                // Book operating cost ONLY when projectId IS NOT NULL; never touch fund account balances
                if (row.projectId !== null) {
                  const operatingResult =
                    await appendOutboundLoanWriteOffOperatingFactInTransaction(
                      tx,
                      row,
                      actorId,
                      now
                    );
                  operatingFactId = operatingResult.operatingFactId;
                  operatingImpactEntryId = operatingResult.operatingImpactEntryId;
                }

                nextStatus = "approved";
                nextRoundStatus = "approved";
                approvedAt = now;
                approvedByUserId = actorId;
              }
            }
          }

          await tx.approvalInstance.update({
            where: { id: round.id },
            data: {
              status: nextRoundStatus,
              currentNodeIndex: nextNodeIndex,
              frozenNodes: nodes as unknown as Prisma.InputJsonValue
            }
          });

          if (nextStatus !== row.status) {
            await tx.outboundLoanWriteOff.update({
              where: { id: row.id },
              data: {
                status: nextStatus,
                ...(approvedAt ? { approvedAt, approvedByUserId } : {}),
                ...(rejectedAt ? { rejectedAt } : {}),
                ...(withdrawnAt ? { withdrawnAt } : {}),
                ...(operatingFactId ? { operatingFactId, operatingImpactEntryId } : {})
              }
            });
          }

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: `outbound_loan_write_off.approval.${input.action}`,
            businessType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE,
            businessId: row.id,
            metadata: {
              code: row.code,
              action: input.action,
              nodeIndex: resolvedNodeIndex,
              nextStatus,
              approvalInstanceId: round.id,
              operatingFactId,
              operatingImpactEntryId
            }
          });

          const roles = await this.activeRoles(tx, actorId);
          const updated = await tx.outboundLoanWriteOff.findUniqueOrThrow({
            where: { id: row.id },
            include: WRITE_OFF_DETAIL_INCLUDE
          });
          return this.formatWriteOffView(tx, updated, actorId, roles);
        },
        { label: "outbound_loan_write_off.act_approval", rethrowRawOnExhausted: true }
      );
    } catch (error) {
      translateWriteOffConstraintError(error);
    }
  }

  async updateDraft(
    actorId: string,
    writeOffId: string,
    input: UpdateOutboundLoanWriteOffDraftDto
  ) {
    const id = requiredTrimmedText(writeOffId, "请提供有效的坏账核销单据编号");
    try {
      return await withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => OUTBOUND_LOAN_WRITE_OFF_INITIATE_ROLES.includes(role))) {
            throw new ForbiddenException("仅财务主管、出纳或综合部主管可编辑坏账核销草稿");
          }

          const header = await tx.outboundLoanWriteOff.findUnique({
            where: { id },
            select: {
              id: true,
              counterpartyKey: true,
              outboundLoanId: true,
              originKind: true,
              outboundLoanDisbursementId: true,
              updatedAt: true
            }
          });
          if (!header) throw new NotFoundException("坏账核销单据不存在");

          const preTargetLoanId =
            input.outboundLoanId !== undefined
              ? requiredTrimmedText(input.outboundLoanId, "请选择原对外出借单据")
              : header.outboundLoanId;
          const preTargetOriginKind: OutboundLoanOriginKind =
            input.originKind ?? (header.originKind as OutboundLoanOriginKind);
          const preTargetDisbId =
            preTargetOriginKind === "approved_disbursement"
              ? requiredTrimmedText(
                  input.outboundLoanDisbursementId !== undefined
                    ? input.outboundLoanDisbursementId
                    : header.outboundLoanDisbursementId,
                  "审批放款型出借核销必须指定具体放款记录"
                )
              : null;
          if (
            preTargetOriginKind === "backfill_loan" &&
            input.outboundLoanDisbursementId !== undefined &&
            optionalTrimmedText(input.outboundLoanDisbursementId)
          ) {
            throw new BadRequestException("历史补录型出借核销不可同时指定放款记录编号");
          }

          const targetLoanHeader = await tx.outboundLoan.findUnique({
            where: { id: preTargetLoanId },
            select: { id: true, entryMode: true, counterpartyKey: true }
          });
          if (!targetLoanHeader) throw new NotFoundException("原对外出借单据不存在");

          await acquireContributorLocksInOrder(tx, [
            header.counterpartyKey,
            targetLoanHeader.counterpartyKey
          ]);
          const loanIdsToLock = [...new Set([header.outboundLoanId, preTargetLoanId])].sort();
          for (const lid of loanIdsToLock) {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${lid} FOR UPDATE`
            );
          }
          const disbIdsToLock = [
            ...new Set([header.outboundLoanDisbursementId, preTargetDisbId].filter((v): v is string => Boolean(v)))
          ].sort();
          for (const did of disbIdsToLock) {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."OutboundLoanDisbursement" WHERE id = ${did} FOR UPDATE`
            );
          }
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoanWriteOff" WHERE id = ${id} FOR UPDATE`
          );

          const row = await tx.outboundLoanWriteOff.findUniqueOrThrow({
            where: { id },
            include: WRITE_OFF_DETAIL_INCLUDE
          });
          if (
            row.outboundLoanId !== header.outboundLoanId ||
            row.originKind !== header.originKind ||
            row.outboundLoanDisbursementId !== header.outboundLoanDisbursementId ||
            row.counterpartyKey !== header.counterpartyKey ||
            (row.updatedAt instanceof Date &&
              header.updatedAt instanceof Date &&
              row.updatedAt.getTime() !== header.updatedAt.getTime())
          ) {
            throw new ConflictException("坏账核销草稿已被并发修改，请刷新页面后重试");
          }
          if (
            input.expectedUpdatedAt !== undefined &&
            row.updatedAt instanceof Date &&
            row.updatedAt.toISOString() !== input.expectedUpdatedAt
          ) {
            throw new ConflictException("坏账核销草稿版本已变化，请刷新页面后重试");
          }
          if (row.requestedByUserId !== actorId) {
            throw new ForbiddenException("仅原发起人可编辑坏账核销草稿");
          }
          if (row.status !== "draft") {
            throw new ConflictException("仅草稿状态的坏账核销申请支持编辑");
          }
          const targetLoanId =
            input.outboundLoanId !== undefined ? preTargetLoanId : row.outboundLoanId;
          const targetOriginKind: OutboundLoanOriginKind =
            input.originKind ?? (row.originKind as OutboundLoanOriginKind);
          const targetDisbId =
            targetOriginKind === "approved_disbursement"
              ? (input.outboundLoanDisbursementId !== undefined
                  ? preTargetDisbId
                  : row.outboundLoanDisbursementId)
              : null;

          const amountYuan =
            input.amountYuan !== undefined
              ? normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "坏账核销金额")
              : row.amountYuan.toFixed(4);
          const reason =
            input.reason !== undefined
              ? requiredTrimmedText(input.reason, "请填写坏账核销原因")
              : row.reason;
          const note =
            input.note !== undefined ? optionalTrimmedText(input.note) : row.note;
          const evidenceFileId =
            input.evidenceFileId !== undefined
              ? optionalTrimmedText(input.evidenceFileId)
              : row.evidenceFileId;

          const loan = await tx.outboundLoan.findUniqueOrThrow({
            where: { id: targetLoanId },
            include: { project: { select: { id: true, name: true } } }
          });

          let fundingChannel: OutboundLoanFundingChannel;
          let sourceCompanyEntityId: string | null = null;
          if (targetOriginKind === "approved_disbursement") {
            if (loan.entryMode !== "approval") {
              throw new BadRequestException("所选单据不是审批放款型对外出借");
            }
            const disb = await tx.outboundLoanDisbursement.findUnique({
              where: { id: targetDisbId! }
            });
            if (!disb || disb.outboundLoanId !== loan.id) {
              throw new NotFoundException("对应的对外出借放款记录不存在");
            }
            if (disb.status !== "confirmed" || disb.reversedAt !== null) {
              throw new ConflictException("仅已生效且未冲销的放款记录可发起坏账核销");
            }
            fundingChannel = disb.fundingChannel as OutboundLoanFundingChannel;
            sourceCompanyEntityId = disb.companyEntityId;
          } else {
            if (loan.entryMode !== "backfill") {
              throw new BadRequestException("所选单据不是历史/线下补录型对外出借");
            }
            if (loan.status !== "confirmed" || loan.reversedAt !== null) {
              throw new ConflictException("仅已生效且未冲销的补录已出借记录可发起坏账核销");
            }
            if (!loan.fundingChannel) {
              throw new ConflictException("该补录出借记录缺少原始资金渠道信息，不可核销");
            }
            fundingChannel = loan.fundingChannel as OutboundLoanFundingChannel;
            sourceCompanyEntityId = loan.companyEntityId;
          }

          if (loan.projectId && writeOffAmountYuanToCents(amountYuan) <= 0n) {
            throw new BadRequestException("挂项目坏账核销金额至少为 0.01 元");
          }

          if (evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "坏账核销佐证材料",
              keepExistingFileId: row.evidenceFileId,
              excludeSelf: { table: "OutboundLoanWriteOff", id: row.id }
            });
          }

          const projectNameSnapshot = loan.projectId
            ? (loan.project?.name ?? loan.projectNameSnapshot ?? null)
            : null;
          const payloadFingerprint = sha256Hex({
            draftOf: row.id,
            outboundLoanId: loan.id,
            originKind: targetOriginKind,
            outboundLoanDisbursementId: targetDisbId,
            amountYuan,
            reason,
            note,
            evidenceFileId
          });

          const updated = await tx.outboundLoanWriteOff.update({
            where: { id: row.id },
            data: {
              outboundLoanId: loan.id,
              originKind: targetOriginKind,
              outboundLoanDisbursementId: targetDisbId,
              counterpartyKey: loan.counterpartyKey,
              borrowerKind: loan.borrowerKind,
              borrowerNameSnapshot: loan.borrowerNameSnapshot,
              projectId: loan.projectId,
              projectNameSnapshot,
              fundingChannel,
              sourceCompanyEntityId: fundingChannel === "company" ? sourceCompanyEntityId : null,
              amountYuan,
              reason,
              note,
              evidenceFileId,
              payloadFingerprint
            },
            include: WRITE_OFF_DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "outbound_loan_write_off.draft.save",
            businessType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE,
            businessId: row.id,
            metadata: {
              code: row.code,
              outboundLoanId: loan.id,
              originKind: targetOriginKind,
              outboundLoanDisbursementId: targetDisbId,
              amountYuan
            }
          });

          return this.formatWriteOffView(tx, updated, actorId, roles);
        },
        { label: "outbound_loan_write_off.update_draft", rethrowRawOnExhausted: true }
      );
    } catch (error) {
      translateWriteOffConstraintError(error);
    }
  }

  async resubmit(
    actorId: string,
    writeOffId: string,
    input: ResubmitOutboundLoanWriteOffDto = {}
  ) {
    const id = requiredTrimmedText(writeOffId, "请提供有效的坏账核销单据编号");
    try {
      return await withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => OUTBOUND_LOAN_WRITE_OFF_INITIATE_ROLES.includes(role))) {
            throw new ForbiddenException("仅财务主管、出纳或综合部主管可重新提交坏账核销申请");
          }

          const header = await tx.outboundLoanWriteOff.findUnique({
            where: { id },
            select: {
              id: true,
              counterpartyKey: true,
              outboundLoanId: true,
              originKind: true,
              outboundLoanDisbursementId: true,
              updatedAt: true
            }
          });
          if (!header) throw new NotFoundException("坏账核销单据不存在");

          const preTargetLoanId =
            input.outboundLoanId !== undefined
              ? requiredTrimmedText(input.outboundLoanId, "请选择原对外出借单据")
              : header.outboundLoanId;
          const preTargetOriginKind: OutboundLoanOriginKind =
            input.originKind ?? (header.originKind as OutboundLoanOriginKind);
          const preTargetDisbId =
            preTargetOriginKind === "approved_disbursement"
              ? requiredTrimmedText(
                  input.outboundLoanDisbursementId !== undefined
                    ? input.outboundLoanDisbursementId
                    : header.outboundLoanDisbursementId,
                  "审批放款型出借核销必须指定具体放款记录"
                )
              : null;
          if (
            preTargetOriginKind === "backfill_loan" &&
            input.outboundLoanDisbursementId !== undefined &&
            optionalTrimmedText(input.outboundLoanDisbursementId)
          ) {
            throw new BadRequestException("历史补录型出借核销不可同时指定放款记录编号");
          }

          const targetLoanHeader = await tx.outboundLoan.findUnique({
            where: { id: preTargetLoanId },
            select: { id: true, entryMode: true, counterpartyKey: true }
          });
          if (!targetLoanHeader) throw new NotFoundException("原对外出借单据不存在");

          await acquireContributorLocksInOrder(tx, [
            header.counterpartyKey,
            targetLoanHeader.counterpartyKey
          ]);
          const loanIdsToLock = [...new Set([header.outboundLoanId, preTargetLoanId])].sort();
          for (const lid of loanIdsToLock) {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${lid} FOR UPDATE`
            );
          }
          const disbIdsToLock = [
            ...new Set([header.outboundLoanDisbursementId, preTargetDisbId].filter((v): v is string => Boolean(v)))
          ].sort();
          for (const did of disbIdsToLock) {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."OutboundLoanDisbursement" WHERE id = ${did} FOR UPDATE`
            );
          }
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoanWriteOff" WHERE id = ${id} FOR UPDATE`
          );

          const row = await tx.outboundLoanWriteOff.findUniqueOrThrow({
            where: { id },
            include: WRITE_OFF_DETAIL_INCLUDE
          });
          if (
            row.outboundLoanId !== header.outboundLoanId ||
            row.originKind !== header.originKind ||
            row.outboundLoanDisbursementId !== header.outboundLoanDisbursementId ||
            row.counterpartyKey !== header.counterpartyKey ||
            (row.updatedAt instanceof Date &&
              header.updatedAt instanceof Date &&
              row.updatedAt.getTime() !== header.updatedAt.getTime())
          ) {
            throw new ConflictException("坏账核销草稿已被并发修改，请刷新页面后重试");
          }
          if (
            input.expectedUpdatedAt !== undefined &&
            row.updatedAt instanceof Date &&
            row.updatedAt.toISOString() !== input.expectedUpdatedAt
          ) {
            throw new ConflictException("坏账核销草稿版本已变化，请刷新页面后重试");
          }
          if (row.requestedByUserId !== actorId) {
            throw new ForbiddenException("仅原发起人可重新提交坏账核销草稿");
          }
          if (row.status !== "draft") {
            throw new ConflictException("仅草稿状态的坏账核销申请支持重新提交审批");
          }
          const targetLoanId =
            input.outboundLoanId !== undefined ? preTargetLoanId : row.outboundLoanId;
          const targetOriginKind: OutboundLoanOriginKind =
            input.originKind ?? (row.originKind as OutboundLoanOriginKind);
          const targetDisbId =
            targetOriginKind === "approved_disbursement"
              ? (input.outboundLoanDisbursementId !== undefined
                  ? preTargetDisbId
                  : row.outboundLoanDisbursementId)
              : null;

          const amountYuan =
            input.amountYuan !== undefined
              ? normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "坏账核销金额")
              : row.amountYuan.toFixed(4);
          const reason =
            input.reason !== undefined
              ? requiredTrimmedText(input.reason, "请填写坏账核销原因")
              : row.reason;
          const note =
            input.note !== undefined ? optionalTrimmedText(input.note) : row.note;
          const evidenceFileId =
            input.evidenceFileId !== undefined
              ? optionalTrimmedText(input.evidenceFileId)
              : row.evidenceFileId;

          const loan = await tx.outboundLoan.findUniqueOrThrow({
            where: { id: targetLoanId },
            include: { project: { select: { id: true, name: true } } }
          });

          let fundingChannel: OutboundLoanFundingChannel;
          let sourceCompanyEntityId: string | null = null;
          let originId: string;
          if (targetOriginKind === "approved_disbursement") {
            if (loan.entryMode !== "approval") {
              throw new BadRequestException("所选单据不是审批放款型对外出借");
            }
            const disb = await tx.outboundLoanDisbursement.findUnique({
              where: { id: targetDisbId! }
            });
            if (!disb || disb.outboundLoanId !== loan.id) {
              throw new NotFoundException("对应的对外出借放款记录不存在");
            }
            if (disb.status !== "confirmed" || disb.reversedAt !== null) {
              throw new ConflictException("仅已生效且未冲销的放款记录可发起坏账核销");
            }
            fundingChannel = disb.fundingChannel as OutboundLoanFundingChannel;
            sourceCompanyEntityId = disb.companyEntityId;
            originId = disb.id;
          } else {
            if (loan.entryMode !== "backfill") {
              throw new BadRequestException("所选单据不是历史/线下补录型对外出借");
            }
            if (loan.status !== "confirmed" || loan.reversedAt !== null) {
              throw new ConflictException("仅已生效且未冲销的补录已出借记录可发起坏账核销");
            }
            if (!loan.fundingChannel) {
              throw new ConflictException("该补录出借记录缺少原始资金渠道信息，不可核销");
            }
            fundingChannel = loan.fundingChannel as OutboundLoanFundingChannel;
            sourceCompanyEntityId = loan.companyEntityId;
            originId = loan.id;
          }

          if (loan.projectId && writeOffAmountYuanToCents(amountYuan) <= 0n) {
            throw new BadRequestException("挂项目坏账核销金额至少为 0.01 元");
          }

          const snapshot = await loadSingleOutboundLoanRollingSnapshot(tx, loan.counterpartyKey, {
            excludeWriteOffId: row.id
          });
          const originAlloc = snapshot.ledger.origins.find(
            (o) => o.originKind === targetOriginKind && o.originId === originId
          );
          if (!originAlloc) {
            throw new ConflictException("该笔出借来源当前不在有效待收回台账中，不可发起坏账核销");
          }
          if (new RegisteredBalanceDecimal(amountYuan).gt(originAlloc.availableForWriteOffYuan)) {
            throw new ConflictException(
              `拟核销金额（${amountYuan} 元）超过该笔出借来源当前可核销本金上限（${originAlloc.availableForWriteOffYuan} 元）`
            );
          }
          if (
            new RegisteredBalanceDecimal(amountYuan).gt(
              snapshot.ledger.summary.totalAvailableForWriteOffYuan
            )
          ) {
            throw new ConflictException(
              `拟核销金额（${amountYuan} 元）超过该借款人当前剩余可核销本金总额（${snapshot.ledger.summary.totalAvailableForWriteOffYuan} 元）`
            );
          }
          const counterpartyCapRemaining = new RegisteredBalanceDecimal(
            snapshot.ledger.summary.totalPrincipalYuan
          )
            .minus(snapshot.ledger.summary.totalConfirmedRepaymentYuan)
            .minus(snapshot.ledger.summary.totalConfirmedContractOffsetYuan)
            .minus(snapshot.ledger.summary.totalConfirmedBilateralOffsetYuan)
            .minus(snapshot.ledger.summary.totalConfirmedWriteOffYuan)
            .minus(snapshot.ledger.summary.totalPendingWriteOffYuan);
          if (new RegisteredBalanceDecimal(amountYuan).gt(counterpartyCapRemaining)) {
            throw new ConflictException(
              `拟核销金额（${amountYuan} 元）超过该借款人当前可收回剩余本金上限（${counterpartyCapRemaining.toFixed(4)} 元）`
            );
          }

          if (evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "坏账核销佐证材料",
              keepExistingFileId: row.evidenceFileId,
              excludeSelf: { table: "OutboundLoanWriteOff", id: row.id }
            });
          }

          const newApprovalInstanceId = randomUUID();
          const frozenNodes = outboundLoanApprovalDuties(loan.projectId);
          await tx.approvalInstance.create({
            data: {
              id: newApprovalInstanceId,
              businessType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE,
              businessId: row.id,
              flowType: OUTBOUND_LOAN_WRITE_OFF_APPROVAL_FLOW_TYPE,
              status: "in_progress",
              applicantUserId: actorId,
              currentNodeIndex: 0,
              frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue
            }
          });
          await tx.approvalActionLog.create({
            data: {
              approvalInstanceId: newApprovalInstanceId,
              actorUserId: actorId,
              action: "resubmit",
              comment: reason
            }
          });

          const projectNameSnapshot = loan.projectId
            ? (loan.project?.name ?? loan.projectNameSnapshot ?? null)
            : null;
          const payloadFingerprint = sha256Hex({
            resubmitOf: row.id,
            approvalInstanceId: newApprovalInstanceId,
            outboundLoanId: loan.id,
            originKind: targetOriginKind,
            outboundLoanDisbursementId: targetDisbId,
            amountYuan,
            reason,
            note,
            evidenceFileId
          });

          const updated = await tx.outboundLoanWriteOff.update({
            where: { id: row.id },
            data: {
              outboundLoanId: loan.id,
              originKind: targetOriginKind,
              outboundLoanDisbursementId: targetDisbId,
              counterpartyKey: loan.counterpartyKey,
              borrowerKind: loan.borrowerKind,
              borrowerNameSnapshot: loan.borrowerNameSnapshot,
              projectId: loan.projectId,
              projectNameSnapshot,
              fundingChannel,
              sourceCompanyEntityId: fundingChannel === "company" ? sourceCompanyEntityId : null,
              amountYuan,
              reason,
              note,
              evidenceFileId,
              status: "approval_pending",
              approvalInstanceId: newApprovalInstanceId,
              withdrawnAt: null,
              payloadFingerprint
            },
            include: WRITE_OFF_DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "outbound_loan_write_off.resubmit",
            businessType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE,
            businessId: row.id,
            metadata: {
              code: row.code,
              outboundLoanId: loan.id,
              originKind: targetOriginKind,
              outboundLoanDisbursementId: targetDisbId,
              amountYuan,
              approvalInstanceId: newApprovalInstanceId
            }
          });

          return this.formatWriteOffView(tx, updated, actorId, roles);
        },
        { label: "outbound_loan_write_off.resubmit", rethrowRawOnExhausted: true }
      );
    } catch (error) {
      translateWriteOffConstraintError(error);
    }
  }

  async abandon(
    actorId: string,
    writeOffId: string,
    input: AbandonOutboundLoanWriteOffDto = {}
  ) {
    const id = requiredTrimmedText(writeOffId, "请提供有效的坏账核销单据编号");
    const reason = optionalTrimmedText(input?.reason) ?? "申请人主动放弃草稿";
    try {
      return await withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          const header = await tx.outboundLoanWriteOff.findUnique({
            where: { id },
            select: {
              id: true,
              counterpartyKey: true,
              outboundLoanId: true,
              outboundLoanDisbursementId: true,
              updatedAt: true
            }
          });
          if (!header) throw new NotFoundException("坏账核销单据不存在");

          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${header.outboundLoanId} FOR UPDATE`
          );
          if (header.outboundLoanDisbursementId) {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM public."OutboundLoanDisbursement" WHERE id = ${header.outboundLoanDisbursementId} FOR UPDATE`
            );
          }
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoanWriteOff" WHERE id = ${id} FOR UPDATE`
          );

          const row = await tx.outboundLoanWriteOff.findUniqueOrThrow({
            where: { id },
            include: WRITE_OFF_DETAIL_INCLUDE
          });
          if (
            row.outboundLoanId !== header.outboundLoanId ||
            row.outboundLoanDisbursementId !== header.outboundLoanDisbursementId ||
            row.counterpartyKey !== header.counterpartyKey ||
            (row.updatedAt instanceof Date &&
              header.updatedAt instanceof Date &&
              row.updatedAt.getTime() !== header.updatedAt.getTime())
          ) {
            throw new ConflictException("坏账核销草稿已被并发修改，请刷新页面后重试");
          }
          if (
            input.expectedUpdatedAt !== undefined &&
            row.updatedAt instanceof Date &&
            row.updatedAt.toISOString() !== input.expectedUpdatedAt
          ) {
            throw new ConflictException("坏账核销草稿版本已变化，请刷新页面后重试");
          }
          if (row.requestedByUserId !== actorId) {
            throw new ForbiddenException("仅原发起人可放弃坏账核销草稿");
          }
          if (row.status !== "draft") {
            throw new ConflictException("仅草稿状态的坏账核销申请支持放弃");
          }

          const updated = await tx.outboundLoanWriteOff.update({
            where: { id: row.id },
            data: {
              status: "abandoned"
            },
            include: WRITE_OFF_DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "outbound_loan_write_off.draft.abandon",
            businessType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE,
            businessId: row.id,
            metadata: {
              code: row.code,
              reason
            }
          });

          return this.formatWriteOffView(tx, updated, actorId, roles);
        },
        { label: "outbound_loan_write_off.abandon", rethrowRawOnExhausted: true }
      );
    } catch (error) {
      translateWriteOffConstraintError(error);
    }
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

  private async managedProjectIds(tx: Tx, actorId: string): Promise<string[]> {
    const projectManagerPosition = await tx.position.findFirst({
      where: { key: "project_manager" },
      select: { id: true }
    });
    const [positions, members] = await Promise.all([
      projectManagerPosition
        ? tx.userPosition.findMany({
            where: {
              userId: actorId,
              projectId: { not: null },
              positionId: projectManagerPosition.id
            },
            select: { projectId: true }
          })
        : Promise.resolve([]),
      typeof tx.projectMember?.findMany === "function"
        ? tx.projectMember.findMany({
            where: { userId: actorId, positionKey: "project_manager" },
            select: { projectId: true }
          })
        : Promise.resolve([])
    ]);
    return [
      ...new Set([
        ...positions.flatMap((p) => (p.projectId ? [p.projectId] : [])),
        ...members.map((m) => m.projectId)
      ])
    ];
  }

  private async delegatedWriteOffIds(tx: Tx, actorId: string): Promise<string[]> {
    if (typeof tx.approvalDelegation?.findMany !== "function") return [];
    const now = new Date();
    const rows = await tx.approvalDelegation.findMany({
      where: {
        toUserId: actorId,
        enabled: true,
        startsAt: { lte: now },
        endsAt: { gt: now },
        actionKey: OUTBOUND_LOAN_WRITE_OFF_REVIEW_ACTION,
        resourceType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE
      },
      select: { resourceId: true }
    });
    const roundIds = [
      ...new Set(
        rows
          .map((r) => r.resourceId?.split(":")[0])
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    if (!roundIds.length) return [];
    const instances = await tx.approvalInstance.findMany({
      where: {
        id: { in: roundIds },
        businessType: OUTBOUND_LOAN_WRITE_OFF_BUSINESS_TYPE
      },
      select: { businessId: true }
    });
    return instances.map((i) => i.businessId);
  }

  private async assertCanReadWriteOff(
    tx: Tx,
    actorId: string,
    roles: readonly RoleKey[],
    row: WriteOffWithDetail
  ): Promise<void> {
    if (
      !canReadDraftRecord({
        status: row.status,
        actorUserId: actorId,
        ownerUserIds: [row.requestedByUserId]
      })
    ) {
      throw new ForbiddenException("当前账号无权查看他人坏账核销草稿");
    }
    if (roles.some((role) => OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role))) return;
    if (row.requestedByUserId === actorId) return;
    if (row.projectId) {
      const managed = await this.managedProjectIds(tx, actorId);
      if (managed.includes(row.projectId)) return;
    }
    const round = row.approvalInstanceId
      ? await tx.approvalInstance.findUnique({
          where: { id: row.approvalInstanceId },
          select: { id: true, frozenNodes: true, currentNodeIndex: true }
        })
      : null;
    if (round && Array.isArray(round.frozenNodes)) {
      const nodes = round.frozenNodes as FrozenApprovalNode[];
      for (let idx = 0; idx < nodes.length; idx++) {
        const match = await resolveOutboundLoanWriteOffReviewIdentity(
          tx,
          actorId,
          row.projectId,
          round.id,
          idx,
          { ...nodes[idx]!, approvedRoleKeys: [] }
        );
        if (match) return;
      }
    }
    throw new ForbiddenException("当前账号无权查看该坏账核销单据");
  }

  private async formatWriteOffView(
    tx: Tx,
    row: WriteOffWithDetail,
    actorId: string,
    roles: readonly RoleKey[]
  ) {
    const approvalDuties: Array<{
      nodeIndex: number;
      roleKeys: RoleKey[];
      requiresSelfPassword: boolean;
    }> = [];
    let approvalLogs: Array<{
      id: string;
      action: string;
      comment: string | null;
      approvedRoleKey: string | null;
      actorUserId: string;
      createdAt: Date;
    }> = [];

    const round = row.approvalInstanceId
      ? await tx.approvalInstance.findUnique({
          where: { id: row.approvalInstanceId },
          select: {
            id: true,
            status: true,
            currentNodeIndex: true,
            frozenNodes: true
          }
        })
      : null;

    if (round) {
      if (typeof tx.approvalActionLog?.findMany === "function") {
        approvalLogs = await tx.approvalActionLog.findMany({
          where: { approvalInstanceId: round.id },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            action: true,
            comment: true,
            approvedRoleKey: true,
            actorUserId: true,
            createdAt: true
          }
        });
      }
      if (
        row.status === "approval_pending" &&
        (isParallelApprovalRound(round.frozenNodes) || isSerialApprovalRound(round.frozenNodes))
      ) {
        const nodes = round.frozenNodes as FrozenApprovalNode[];
        for (const idx of activeApprovalNodeIndexes(nodes, round.currentNodeIndex)) {
          const review = await resolveOutboundLoanWriteOffReviewIdentity(
            tx,
            actorId,
            row.projectId,
            round.id,
            idx,
            nodes[idx]!
          );
          if (
            review &&
            (row.requestedByUserId !== actorId ||
              (!review.identity.viaAssignment && review.identity.representedUserId === actorId))
          ) {
            approvalDuties.push({
              nodeIndex: idx,
              roleKeys: [review.identity.approvedRoleKey],
              requiresSelfPassword: row.requestedByUserId === actorId
            });
          }
        }
      }
    }

    const status = row.status as OutboundLoanWriteOffRecordStatus;
    const fundingChannel = row.fundingChannel as OutboundLoanFundingChannel;
    const isGlobalLedgerReader = roles.some((role) =>
      OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role)
    );
    const canInitiateRole = roles.some((role) =>
      OUTBOUND_LOAN_WRITE_OFF_INITIATE_ROLES.includes(role)
    );
    const isDraftOrAbandoned = status === "draft" || status === "abandoned";

    let canDownloadEvidenceFile = false;
    if (row.evidenceFile) {
      if (isDraftOrAbandoned) {
        canDownloadEvidenceFile = row.requestedByUserId === actorId;
      } else if (row.requestedByUserId === actorId || isGlobalLedgerReader || approvalDuties.length > 0) {
        canDownloadEvidenceFile = true;
      } else {
        if (row.projectId && (await this.managedProjectIds(tx, actorId)).includes(row.projectId)) {
          canDownloadEvidenceFile = true;
        }
        if (!canDownloadEvidenceFile && round) {
          if (typeof tx.approvalActionLog?.findFirst === "function") {
            const participated = await tx.approvalActionLog.findFirst({
              where: {
                approvalInstanceId: round.id,
                OR: [{ actorUserId: actorId }, { representedUserId: actorId }],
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
            });
            if (participated) canDownloadEvidenceFile = true;
          }
          if (
            !canDownloadEvidenceFile &&
            ["in_progress", "approval_pending"].includes(round.status) &&
            Array.isArray(round.frozenNodes)
          ) {
            const nodes = round.frozenNodes as FrozenApprovalNode[];
            const startIdx = isParallelApprovalRound(nodes) ? 0 : Math.max(0, round.currentNodeIndex);
            for (let idx = startIdx; idx < nodes.length; idx += 1) {
              const node = nodes[idx];
              if (!node || node.skipped === true) continue;
              const match = await resolveOutboundLoanWriteOffReviewIdentity(
                tx,
                actorId,
                row.projectId,
                round.id,
                idx,
                { ...node, approvedRoleKeys: [] }
              );
              if (match) {
                canDownloadEvidenceFile = true;
                break;
              }
            }
          }
        }
      }
    }

    return {
      id: row.id,
      code: row.code,
      status,
      statusLabel: OUTBOUND_LOAN_WRITE_OFF_STATUS_LABELS[status] ?? status,
      outboundLoanId: row.outboundLoanId,
      outboundLoanCode: row.outboundLoan.code,
      originKind: row.originKind,
      outboundLoanDisbursementId: row.outboundLoanDisbursementId,
      outboundLoanDisbursementCode: row.outboundLoanDisbursement?.code ?? null,
      counterpartyKey: row.counterpartyKey,
      borrowerKind: row.borrowerKind,
      borrowerName: row.borrowerNameSnapshot,
      projectId: row.projectId,
      projectName: row.project?.name ?? row.projectNameSnapshot ?? null,
      lossAttributionScope: row.projectId
        ? row.fundingChannel === "company" && row.sourceCompanyEntityId
          ? "project_and_company_subledger"
          : "project_consolidated_only"
        : "company_daily_bad_debt_loss",
      fundingChannel,
      fundingChannelLabel: OUTBOUND_LOAN_CHANNEL_LABELS[fundingChannel] ?? fundingChannel,
      sourceCompanyEntityId: row.sourceCompanyEntityId,
      sourceCompanyEntityName: row.sourceCompanyEntity?.name ?? null,
      amountYuan: row.amountYuan.toFixed(4),
      reason: row.reason,
      note: row.note,
      evidenceFileId: row.evidenceFileId,
      evidenceFile: row.evidenceFile ? { ...row.evidenceFile, canDownload: canDownloadEvidenceFile } : null,
      approvalInstanceId: isDraftOrAbandoned ? null : row.approvalInstanceId,
      operatingFactId: row.operatingFactId,
      operatingImpactEntryId: row.operatingImpactEntryId,
      requestedByUserId: row.requestedByUserId,
      requestedBy: row.requestedBy,
      approvedByUserId: row.approvedByUserId,
      approvedBy: row.approvedBy,
      approvedAt: row.approvedAt,
      rejectedAt: row.rejectedAt,
      withdrawnAt: row.withdrawnAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      approvalDuties,
      approvalLogs: isDraftOrAbandoned ? [] : approvalLogs,
      canApprove: approvalDuties.length > 0,
      canWithdraw:
        status === "approval_pending" &&
        row.requestedByUserId === actorId &&
        Boolean(round && ["in_progress", "approval_pending"].includes(round.status)) &&
        canWithdrawBeforeFirstApprovalFromLoaded(round, approvalLogs),
      canEditDraft: status === "draft" && row.requestedByUserId === actorId && canInitiateRole,
      canResubmit: status === "draft" && row.requestedByUserId === actorId && canInitiateRole,
      canAbandon: status === "draft" && row.requestedByUserId === actorId,
      canViewBorrowerLedger: isGlobalLedgerReader
    };
  }
}
